import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import { Piscina } from 'piscina';

import { availableMemoryBytes, defaultWorkerCount, orderTasksBySize, poolSize, resolveWorkerCount, runInWorkerPool, runWithConcurrency } from './worker_pool.js';
import type { EchoResult, EchoTask } from './worker_pool_echo.test_worker.js';
import type { MessagesTask } from './worker_pool_messages.test_worker.js';

const DEFAULT = defaultWorkerCount(os.availableParallelism(), availableMemoryBytes());
const ECHO = new URL('./worker_pool_echo.test_worker.ts', import.meta.url);

// ABR_WORKERS はワーカー数(同時実行数の上限)になる。不正値がそのまま使われると
// 上限チェックが機能しなくなるため、既定値に落とすことを保証する。
await test.describe('resolveWorkerCount', async () => {
  let warnings: string[] = [];
  test.beforeEach(() => {
    warnings = [];
    mock.method(console, 'warn', (message: string) => { warnings.push(message); });
  });
  test.afterEach(() => { mock.restoreAll(); });

  await test('it warns once for an invalid value, and not for unset, empty, or valid values', () => {
    for (const raw of [undefined, '', ' ', '8']) { resolveWorkerCount(raw); }
    assert.deepStrictEqual(warnings, []);
    resolveWorkerCount('abc');
    resolveWorkerCount('0');
    assert.strictEqual(warnings.length, 2);
    assert.match(warnings[0], /ABR_WORKERS .*abc/);
    assert.match(warnings[1], new RegExp(`既定値の ${DEFAULT} を`));
  });

  await test('it uses a valid positive integer as-is', () => {
    assert.equal(resolveWorkerCount('1'), 1);
    assert.equal(resolveWorkerCount('8'), 8);
  });

  await test('it tolerates surrounding whitespace', () => {
    assert.equal(resolveWorkerCount(' 8 '), 8);
  });

  await test('it falls back to the default for unset, empty, or non-numeric values', () => {
    assert.equal(resolveWorkerCount(undefined), DEFAULT);
    // 空文字列は ?? では拾われないため、/^\d+$/ に一致せず既定値へ落ちる経路。
    assert.equal(resolveWorkerCount(''), DEFAULT);
    assert.equal(resolveWorkerCount('abc'), DEFAULT);
  });

  await test('it falls back to the default for zero and negative values', () => {
    assert.equal(resolveWorkerCount('0'), DEFAULT);
    assert.equal(resolveWorkerCount('-2'), DEFAULT);
  });

  // parseInt は末尾の不正文字を切り捨てるため、これらを弾かないと
  // '1000workers' で同時実行数 1000 が通ってしまう。
  await test('it rejects values that are only partially numeric', () => {
    assert.equal(resolveWorkerCount('1000workers'), DEFAULT);
    assert.equal(resolveWorkerCount('1.5'), DEFAULT);
    assert.equal(resolveWorkerCount('0x10'), DEFAULT);
    assert.equal(resolveWorkerCount('4 8'), DEFAULT);
  });

  // 桁数が多すぎる入力は Number が Infinity を返す。`Infinity > 0` は真なので
  // 弾かないと `executing.size >= CONCURRENCY` が常に false になり上限が消える。
  await test('it rejects values too large to be a safe integer', () => {
    assert.equal(resolveWorkerCount('9'.repeat(400)), DEFAULT);
    // 2^53 (Number.MAX_SAFE_INTEGER + 1)
    assert.equal(resolveWorkerCount('9007199254740992'), DEFAULT);
    // 2^53 - 1 は安全な整数なので、そのまま通る境界値
    assert.equal(resolveWorkerCount('9007199254740991'), 9007199254740991);
  });
});

// 1市区町村の失敗でプロセスが落ちる方針は維持するが、落ちる前に実行中の
// 市区町村を書き切らせる必要がある。待たずに抜けると呼び出し元の process.exit(1) が
// 書き込み中の -地番.txt を切り捨て、ヘッダーだけが揃った壊れたファイルが残る。
await test.describe('runWithConcurrency', async () => {
  await test('it never exceeds the concurrency limit', async () => {
    let inFlight = 0;
    let peak = 0;
    await runWithConcurrency(
      Array.from({ length: 12 }, (_, i) => i),
      4,
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
      },
    );
    assert.equal(peak, 4);
  });

  await test('it calls onSettled once per item', async () => {
    let settled = 0;
    await runWithConcurrency(
      Array.from({ length: 12 }, (_, i) => i),
      4,
      async () => {},
      () => { settled += 1; },
    );
    assert.equal(settled, 12);
  });

  await test('it lets in-flight workers finish before rethrowing', async () => {
    const started: number[] = [];
    const finished: number[] = [];
    await assert.rejects(
      runWithConcurrency(
        Array.from({ length: 12 }, (_, i) => i),
        4,
        async (i) => {
          started.push(i);
          if (i === 5) {
            throw new Error('city 5 failed');
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
          finished.push(i);
        },
      ),
      /city 5 failed/,
    );
    // 起動した worker のうち、失敗した 5 以外はすべて完了していること。
    // 実行中を待たない実装では、5 と同時に走っていたものが未完了のまま残る。
    assert.deepStrictEqual(
      finished.slice().sort((a, b) => a - b),
      started.filter((i) => i !== 5),
    );
    // 失敗以降の市区町村は起動しない (中断する方針は変えていない)
    assert.ok(started.length < 12, `started=${started.length}`);
  });

  // onSettled は .finally で呼ぶため、失敗した worker の分も1回呼ばれる。
  // 進捗バーの母数が実際の起動数と合っている必要がある。
  await test('it counts the failed worker in onSettled', async () => {
    const started: number[] = [];
    let settled = 0;
    await assert.rejects(
      runWithConcurrency(
        Array.from({ length: 12 }, (_, i) => i),
        4,
        async (i) => {
          started.push(i);
          if (i === 5) {
            throw new Error('city 5 failed');
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        },
        () => { settled += 1; },
      ),
      /city 5 failed/,
    );
    assert.equal(settled, started.length);
  });

  // 実行中の worker が追加で失敗しても、投げ直すのは最初の例外にする。
  // allSettled が後続の reject を吸うため unhandled rejection にもならない。
  await test('it rethrows the first failure when another worker also fails', async () => {
    await assert.rejects(
      runWithConcurrency([0, 1, 2, 3], 4, async (i) => {
        if (i === 0) {
          throw new Error('first failure');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (i === 1) {
          throw new Error('second failure');
        }
      }),
      /first failure/,
    );
  });

  // 成功した worker で Promise.race が解けてから続きが動くまでの間に別の worker が失敗すると、
  // その worker は finally で executing から外れ、以降の race にも Promise.all にも入らない。
  // 失敗を executing とは別に覚えておかないと、例外を投げずに完了してしまう。
  await test('it rethrows a failure that settles right after another worker wins the race', async () => {
    const started: number[] = [];
    await assert.rejects(
      runWithConcurrency([0, 1, 2], 2, async (i) => {
        started.push(i);
        if (i === 0) {
          await Promise.resolve();
          throw new Error('missed failure');
        }
      }),
      /missed failure/,
    );
    // 失敗の後は新しい item を起動しない
    assert.deepStrictEqual(started, [0, 1]);
  });
});


await test.describe('runInWorkerPool', async () => {
  await test('it runs the tasks in worker threads and returns the results in task order', async () => {
    const tasks: EchoTask[] = [{ value: 1, delayMs: 30 }, { value: 2 }, { value: 3, delayMs: 10 }];
    const results = await runInWorkerPool<EchoTask, EchoResult>(ECHO, tasks, { workers: 2 });
    assert.deepStrictEqual(results.map((r) => r.value), [1, 2, 3]);
  });

  // テストは CACHE_DIR を実行中に書き換える。ワーカーは作った時点の env を持つので、
  // プールを呼び出しのたびに作らないと古い値が残る
  await test('it passes the current process.env to the workers', async () => {
    const original = process.env.CACHE_DIR;
    try {
      process.env.CACHE_DIR = '/tmp/worker-pool-env-a';
      const a = await runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1 }], { workers: 1 });
      process.env.CACHE_DIR = '/tmp/worker-pool-env-b';
      const b = await runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1 }], { workers: 1 });
      assert.strictEqual(a[0].cacheDir, '/tmp/worker-pool-env-a');
      assert.strictEqual(b[0].cacheDir, '/tmp/worker-pool-env-b');
    } finally {
      if (original === undefined) { delete process.env.CACHE_DIR; } else { process.env.CACHE_DIR = original; }
    }
  });

  // ワーカーの中では import.meta.dirname が undefined になる。CACHE_DIR を指定しない
  // 普段の実行(npm run run:02_make_machi_aza など)で、既定のキャッシュの場所を引けること
  await test('workers resolve the default cache directory without CACHE_DIR', async () => {
    const original = process.env.CACHE_DIR;
    try {
      delete process.env.CACHE_DIR;
      const [result] = await runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1 }], { workers: 1 });
      assert.strictEqual(result.resolvedCacheDir, path.join(import.meta.dirname, '..', '..', 'cache'));
    } finally {
      if (original !== undefined) { process.env.CACHE_DIR = original; }
    }
  });

  // 失敗したら、実行中の別のタスクが書き終わるのを待ってから最初の例外を投げる
  await test('it waits for in-flight tasks before rejecting with the first error', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-pool-'));
    const file = path.join(dir, 'slow.txt');
    try {
      await assert.rejects(
        runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1, delayMs: 200, file }, { value: 2, delayMs: 10, fail: true }], { workers: 2 }),
        /task 2 failed/,
      );
      assert.strictEqual(await fs.readFile(file, 'utf8'), '1');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await test('it calls onSettled with each result', async () => {
    const seen: number[] = [];
    await runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1 }, { value: 2 }], { workers: 2, onSettled: (r) => { seen.push(r.value); } });
    assert.deepStrictEqual(seen.sort(), [1, 2]);
  });

  // 本体側で、終わったタスクの重みや名前を引けるように、渡したタスクそのものも渡す
  await test('it passes the task itself to onSettled along with its result', async () => {
    const tasks: EchoTask[] = [{ value: 1 }, { value: 2 }, { value: 3 }];
    const pairs: [number, EchoTask][] = [];
    await runInWorkerPool<EchoTask, EchoResult>(ECHO, tasks, { workers: 2, onSettled: (r, t) => { pairs.push([r.value, t]); } });
    assert.strictEqual(pairs.length, 3);
    for (const [value, task] of pairs) {
      assert.strictEqual(task, tasks[value - 1]);
    }
  });
});

await test.describe('runInWorkerPool when a worker breaks', async () => {
  // 手の空いたワーカーは piscina の中で同期的に待っていて、テスト用のワーカーからはこの例外を起こせないので、
  // piscina の 'error' イベントを直接起こす。リスナーがないと emit がその場で例外を投げる
  await test('it reports an error thrown outside a task, after in-flight tasks finish', async (t) => {
    let started = 0;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 下で this を渡して呼ぶ
    const run = Piscina.prototype.run;
    t.mock.method(Piscina.prototype, 'run', function (this: Piscina, ...args: Parameters<typeof run>) {
      started++;
      setTimeout(() => this.emit('error', new Error('failed outside a task')), 50);
      return run.apply(this, args);
    });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-pool-'));
    const file = path.join(dir, 'slow.txt');
    try {
      await assert.rejects(
        runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1, delayMs: 300, file }, { value: 2 }], { workers: 1 }),
        /failed outside a task/,
      );
      assert.strictEqual(await fs.readFile(file, 'utf8'), '1');
      assert.strictEqual(started, 1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await test('it stops only the worker that exceeds the heap limit, and says so', async () => {
    await assert.rejects(
      runInWorkerPool<EchoTask, EchoResult>(ECHO, [{ value: 1, fillHeap: true }], { workers: 1, maxHeapMb: 64 }),
      /ヒープが上限の 64MB を超えました/,
    );
  });
});

await test.describe('runInWorkerPool with onMessage', async () => {
  const MESSAGES = new URL('./worker_pool_messages.test_worker.ts', import.meta.url);

  // ポートのメッセージと結果は別の経路で届くので、end を待たないと onSettled の後に届くことがある
  await test('it delivers every message of a task before calling onSettled for it', async () => {
    const tasks: MessagesTask[] = Array.from({ length: 6 }, (_, id) => ({ id, count: 50 }));
    const received = new Map<number, number>();
    const settledWith: number[] = [];
    const results = await runInWorkerPool<MessagesTask, number, string>(MESSAGES, tasks, {
      workers: 3,
      onMessage: (message, task) => {
        assert.ok(message.startsWith(`${task.id}-`));
        received.set(task.id, (received.get(task.id) ?? 0) + 1);
      },
      onSettled: (result, task) => {
        assert.strictEqual(result, task.id);
        settledWith.push(received.get(task.id) ?? 0);
      },
    });
    assert.deepStrictEqual(results, [0, 1, 2, 3, 4, 5]);
    assert.deepStrictEqual(settledWith, [50, 50, 50, 50, 50, 50]);
  });

  // 失敗したときは end を待たない(スレッドごと落ちると end が来ない)ので、届いたメッセージの数は問わない
  await test('it rejects with the worker error', async () => {
    await assert.rejects(
      runInWorkerPool<MessagesTask, number, string>(MESSAGES, [{ id: 7, count: 2, fail: true }], {
        workers: 1,
        onMessage: () => {},
      }),
      /task 7 failed/,
    );
  });
});

await test.describe('orderTasksBySize', async () => {
  await test('it orders tasks by size, largest first, keeping the original order for equal sizes', () => {
    const tasks = ['a', 'b', 'c', 'd', 'e'];
    const sizes: Record<string, number> = { a: 1, b: 5, c: 3, d: 5, e: 0 };
    assert.deepStrictEqual(orderTasksBySize(tasks, (t) => sizes[t]), ['b', 'd', 'c', 'a', 'e']);
    assert.deepStrictEqual(tasks, ['a', 'b', 'c', 'd', 'e']);
  });
});

const GiB = 1024 ** 3;

await test.describe('defaultWorkerCount', async () => {
  await test('it uses CPU count - 1 when there is enough memory', () => {
    assert.strictEqual(defaultWorkerCount(10, 16 * GiB), 9);
  });

  // 全国の 04 は 9 ワーカーで約 7.5GB(1 ワーカーあたり約 0.8GB)。メモリ 1.5GB あたり 1 ワーカーに抑える
  await test('it caps the count by memory, 1 worker per 1.5GB', () => {
    assert.strictEqual(defaultWorkerCount(16, 16 * GiB), 10);
    assert.strictEqual(defaultWorkerCount(64, 8 * GiB), 5);
  });

  await test('it never goes below 1', () => {
    assert.strictEqual(defaultWorkerCount(1, 16 * GiB), 1);
    assert.strictEqual(defaultWorkerCount(4, 1 * GiB), 1);
  });
});

await test.describe('availableMemoryBytes', async () => {
  await test('it uses the container limit when it is smaller than the physical memory', () => {
    assert.strictEqual(availableMemoryBytes(64 * GiB, 8 * GiB), 8 * GiB);
  });

  await test('it ignores a missing limit, whether reported as 0 or as a huge number', () => {
    assert.strictEqual(availableMemoryBytes(16 * GiB, 0), 16 * GiB);
    assert.strictEqual(availableMemoryBytes(16 * GiB, 2 ** 63), 16 * GiB);
  });
});

await test.describe('poolSize', async () => {
  // 1 都道府県だけ変換するときに、使わないスレッドを起こさない
  await test('it does not start more threads than tasks', () => {
    assert.strictEqual(poolSize(9, 1), 1);
    assert.strictEqual(poolSize(9, 47), 9);
    assert.strictEqual(poolSize(9007199254740991, 3), 3);
  });

  await test('it is at least 1 even with no tasks', () => {
    assert.strictEqual(poolSize(9, 0), 1);
  });
});
