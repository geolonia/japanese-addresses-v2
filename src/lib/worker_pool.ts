import os from 'node:os';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { Piscina } from 'piscina';

const BYTES_PER_WORKER = 1.5 * 1024 ** 3;

// ワーカー数の既定値。CPU 数 - 1 を、メモリ 1.5GB あたり 1 ワーカーで抑える(最小 1)。
// 全国の 04 は 9 ワーカーで約 7.5GB(1 ワーカーあたり約 0.8GB)を使ったため、余裕を見た値
export function defaultWorkerCount(cpus: number, totalMemBytes: number): number {
  return Math.max(1, Math.min(cpus - 1, Math.floor(totalMemBytes / BYTES_PER_WORKER)));
}

// 使えるメモリの量。コンテナ(cgroup)のメモリ上限が物理メモリより小さければ、そちらを使う。
// constrainedMemory() は、上限が無いか分からないときに 0 や、物理メモリよりずっと大きい値を返す
export function availableMemoryBytes(
  totalMemBytes: number = os.totalmem(),
  constrainedBytes: number | undefined = process.constrainedMemory(),
): number {
  return constrainedBytes ? Math.min(totalMemBytes, constrainedBytes) : totalMemBytes;
}

// ワーカー 1 つのヒープ(old generation)の上限。超えたワーカーは、多くの場合、プロセス全体を落とさずに
// ERR_WORKER_OUT_OF_MEMORY で失敗する(大きな Map の拡張など、一度に大きく確保して超えたときは、
// V8 の FATAL ERROR でプロセスごと落ちることがある)。Buffer(zip や展開した CSV)はヒープの外なので数えない。
// Node を --max-old-space-size 付きで起動すると、そのフラグがワーカーにも効いてこの上限は無視されるため、
// package.json の run:03・run:04 では付けない。
// 全国で最も大きかったのは 03 のワーカーで、GC の後に残る量が約 1.4GB だった(04 のワーカーは約 0.3GB)。
// 元データの増加で全国のビルドが止まらないよう、その 2 倍強にする
export const WORKER_MAX_HEAP_MB = 3072;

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
// 不正値は既定値に落とし、警告を 1 行出す(未指定と空文字列では出さない)。
export function resolveWorkerCount(raw: string | undefined): number {
  const fallback = defaultWorkerCount(os.availableParallelism(), availableMemoryBytes());
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '') {
    return fallback;
  }
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (Number.isSafeInteger(parsed) && parsed > 0) {
    return parsed;
  }
  console.warn(`ABR_WORKERS は 1 以上の整数で指定してください (指定された値: ${raw})。既定値の ${fallback} を使います`);
  return fallback;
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

export type WorkerPoolOptions<T, R, M = never> = {
  /** 省略時は resolveWorkerCount(process.env.ABR_WORKERS) */
  workers?: number;
  /** ワーカー 1 つのヒープの上限(MB)。省略時は WORKER_MAX_HEAP_MB */
  maxHeapMb?: number;
  /** タスクが成功するたびに、その結果とタスクで呼ぶ。そのタスクの onMessage をすべて呼んだ後に呼ぶ */
  onSettled?: (result: R, task: T) => void;
  /**
   * 渡すと、ワーカーがタスクの途中で送ったメッセージを受け取る。
   * ワーカーのモジュールは default export を withPort で包むこと
   */
  onMessage?: (message: M, task: T) => void;
};

// ワーカーとの間のポートで送るもの。end はそのタスクの最後のメッセージ
type PortMessage<M> = { message: M } | { end: true };

/** withPort で包んだワーカーが受け取るタスク */
export type TaskWithPort<T> = T & { port?: MessagePort };

/**
 * ワーカーの default export を包み、タスクの途中で本体の onMessage にメッセージを送れるようにする。
 * ポートのメッセージとタスクの結果は別の経路で届き、順番が保証されないため、
 * 最後に end を送り、本体はそれを受け取ってからタスクを終えたことにする。
 * ポートなしで呼ばれた(onMessage を渡さなかった)ときは、send は何もしない。
 */
export function withPort<T, R, M>(
  fn: (task: T, send: (message: M) => void) => Promise<R>,
): (task: TaskWithPort<T>) => Promise<R> {
  return async (task) => {
    const { port, ...rest } = task;
    const send = (message: M) => { port?.postMessage({ message } satisfies PortMessage<M>); };
    try {
      return await fn(rest as T, send);
    } finally {
      port?.postMessage({ end: true } satisfies PortMessage<M>);
      port?.close();
    }
  };
}

// タスク 1 つ分のポートを作る。ended は end を受け取ると解ける
function openTaskPort<T, M>(task: T, onMessage: (message: M, task: T) => void) {
  const { port1, port2 } = new MessageChannel();
  const ended = new Promise<void>((resolve) => {
    port1.on('message', (data: PortMessage<M>) => {
      if ('end' in data) {
        resolve();
      } else {
        onMessage(data.message, task);
      }
    });
  });
  return { workerPort: port2, ended, close: () => port1.close() };
}

// tasks を worker_threads のプールで実行し、結果を tasks と同じ順で返す。
// workerUrl のモジュールの default export が 1 タスクを受け取って結果を返す。
// プールは呼び出しのたびに作って最後に壊す。ワーカーは作った時点の process.env を持つため
// (テストは CACHE_DIR や SETTINGS_JSON を実行中に書き換える)、モジュールの読み込み時には作らない。
// 1 つでも失敗したら、以降のタスクは起動せず、実行中のタスクを待ってから最初の例外を投げる。
// ワーカーがタスクの外で例外を出したとき(piscina の 'error' イベント)も同じ扱いにする。
// リスナーがないと、その場でプロセスが落ち、ほかのワーカーが書いている途中のファイルを待てない。
export async function runInWorkerPool<T, R, M = never>(
  workerUrl: URL,
  tasks: readonly T[],
  opts: WorkerPoolOptions<T, R, M> = {},
): Promise<R[]> {
  const workers = poolSize(opts.workers ?? resolveWorkerCount(process.env.ABR_WORKERS), tasks.length);
  const maxHeapMb = opts.maxHeapMb ?? WORKER_MAX_HEAP_MB;
  const pool = new Piscina<TaskWithPort<T>, R>({
    filename: workerUrl.href,
    minThreads: workers,
    maxThreads: workers,
    resourceLimits: { maxOldGenerationSizeMb: maxHeapMb },
  });
  let outsideFailure: { error: unknown } | undefined = undefined;
  pool.on('error', (error: unknown) => { outsideFailure ??= { error }; });
  const throwOutsideFailure = () => {
    if (outsideFailure) { throw outsideFailure.error; }
  };
  const results: R[] = new Array<R>(tasks.length);
  try {
    await runWithConcurrency(
      tasks.map((task, index) => ({ task, index })),
      workers,
      async ({ task, index }) => {
        throwOutsideFailure();
        let result: R;
        if (opts.onMessage) {
          const port = openTaskPort(task, opts.onMessage);
          try {
            result = await pool.run({ ...task, port: port.workerPort }, { transferList: [port.workerPort] });
            // 失敗したときは待たない。スレッドごと落ちると end が来ないため
            await port.ended;
          } finally {
            port.close();
          }
        } else {
          result = await pool.run(task as TaskWithPort<T>);
        }
        results[index] = result;
        opts.onSettled?.(result, task);
      },
    );
    throwOutsideFailure();
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ERR_WORKER_OUT_OF_MEMORY') {
      throw new Error(
        `ワーカーのヒープが上限の ${maxHeapMb}MB を超えました。元データが大きくなっていないかを確かめ、必要なら src/lib/worker_pool.ts の WORKER_MAX_HEAP_MB を上げてください`,
        { cause: err },
      );
    }
    throw err;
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
