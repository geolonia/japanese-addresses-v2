import os from 'node:os';
import { Piscina } from 'piscina';

const BYTES_PER_WORKER = 1.5 * 1024 ** 3;

// ワーカー数の既定値。CPU 数 - 1 を、メモリ 1.5GB あたり 1 ワーカーで抑える(最小 1)。
// 全国の 04 は 9 ワーカーで約 7.5GB(1 ワーカーあたり約 0.8GB)を使ったため、余裕を見た値
export function defaultWorkerCount(cpus: number, totalMemBytes: number): number {
  return Math.max(1, Math.min(cpus - 1, Math.floor(totalMemBytes / BYTES_PER_WORKER)));
}

// 起動するスレッド数。タスクより多くは起こさない(1 都道府県だけの変換で 9 スレッドを起こさない)
export function poolSize(workers: number, taskCount: number): number {
  return Math.max(1, Math.min(workers, taskCount));
}

// ワーカー数(同時実行数の上限)を決める。既定は defaultWorkerCount。指定された値はメモリでは抑えない。
// 不正値をそのまま使うと runWithConcurrency の `executing.size >= concurrency` が常に false になり、
// 上限が消えて全タスクが一斉に走る。0 や負値は逆に毎回待機して直列化する。
// parseInt は末尾の不正文字を切り捨てるため ('1000workers' → 1000、'1.5' → 1)、
// 全体が正の整数であることを正規表現で確かめてから Number で変換する。
// 桁数が多すぎる入力は Number が Infinity を返し (`'9'.repeat(400)` など)、
// `Infinity > 0` は真なので上限消滅と同じ結果になる。isSafeInteger で弾く。
export function resolveWorkerCount(raw: string | undefined): number {
  const fallback = defaultWorkerCount(os.availableParallelism(), os.totalmem());
  const trimmed = raw?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// items を最大 concurrency 個まで並行して worker に流す。
// worker が reject したら、実行中の worker を待ってから最初の例外を投げ直す。
// ここで待たずに抜けると、呼び出し元の process.exit(1) が書き込み中の .txt を切り捨て、
// ヘッダーだけが揃った壊れたファイルが残る。その状態で 10_refresh_csv_ranges を通すと
// 実体の無い領域を指す csv_ranges ができる。
// 失敗以降の item を起動しない (= 中断する) 方針は変えない。全国分が欠けたまま
// 完走するほうが気付きにくいため。
export async function runWithConcurrency<T>(
  items: Iterable<T>,
  concurrency: number,
  worker: (item: T) => Promise<void>,
  onSettled?: () => void,
): Promise<void> {
  const executing = new Set<Promise<void>>();
  // 最初の失敗は executing とは別に覚えておく。成功した worker で Promise.race が解けてから
  // 続きが動くまでの間に別の worker が失敗すると、その worker は finally で executing から外れ、
  // 以降の race にも Promise.all にも入らないため、executing だけを見ていると失敗を見落とす。
  let failure: { error: unknown } | undefined = undefined;
  try {
    for (const item of items) {
      if (failure) { break; }
      const p: Promise<void> = worker(item)
        .catch((error: unknown) => {
          failure ??= { error };
        })
        .finally(() => {
          executing.delete(p);
          onSettled?.();
        });
      executing.add(p);
      if (executing.size >= concurrency) {
        await Promise.race(executing);
      }
    }
  } finally {
    // p は reject しない(失敗は failure に入る)ので、items の反復が例外を投げたときも含め、
    // ここで実行中の残りを全部待てる
    await Promise.all(executing);
  }
  // failure は catch のコールバックの中で書き換わるが、TS はそれを追えず undefined に狭めるため型を明示する
  const firstFailure = failure as { error: unknown } | undefined;
  if (firstFailure) {
    throw firstFailure.error;
  }
}

export type WorkerPoolOptions<T, R> = {
  /** 省略時は resolveWorkerCount(process.env.ABR_WORKERS) */
  workers?: number;
  /** タスクが成功するたびに、その結果とタスクで呼ぶ */
  onSettled?: (result: R, task: T) => void;
};

// tasks を worker_threads のプールで実行し、結果を tasks と同じ順で返す。
// workerUrl のモジュールの default export が 1 タスクを受け取って結果を返す。
// プールは呼び出しのたびに作って最後に壊す。ワーカーは作った時点の process.env を持つため
// (テストは CACHE_DIR や SETTINGS_JSON を実行中に書き換える)、モジュールの読み込み時には作らない。
// 1 つでも失敗したら、以降のタスクは起動せず、実行中のタスクを待ってから最初の例外を投げる。
export async function runInWorkerPool<T, R>(
  workerUrl: URL,
  tasks: readonly T[],
  opts: WorkerPoolOptions<T, R> = {},
): Promise<R[]> {
  const workers = poolSize(opts.workers ?? resolveWorkerCount(process.env.ABR_WORKERS), tasks.length);
  const pool = new Piscina<T, R>({
    filename: workerUrl.href,
    minThreads: workers,
    maxThreads: workers,
  });
  const results: R[] = new Array<R>(tasks.length);
  try {
    await runWithConcurrency(
      tasks.map((task, index) => ({ task, index })),
      workers,
      async ({ task, index }) => {
        const result = await pool.run(task);
        results[index] = result;
        opts.onSettled?.(result, task);
      },
    );
  } finally {
    await pool.destroy();
  }
  return results;
}

// 大きいタスクから配るための並べ替え。同じ大きさなら元の順のまま。tasks は変えない。
// 最大のタスクを最後に始めると、それだけが残って全体の時間が延びるため。
export function orderTasksBySize<T>(tasks: readonly T[], sizeOf: (task: T) => number): T[] {
  return tasks
    .map((task, index) => ({ task, index, size: sizeOf(task) }))
    .sort((a, b) => (b.size - a.size) || (a.index - b.index))
    .map(({ task }) => task);
}
