import assert from 'node:assert';
import test from 'node:test';
import {
  DownloadProgress,
  displayWidth,
  estimateRemainingMs,
  formatBytes,
  formatDuration,
  formatProgressLine,
  truncateToWidth,
  type ProgressOutput,
} from './progress.js';

await test('formatBytes は KB・MB・GB で表す', () => {
  assert.equal(formatBytes(0), '0 KB');
  assert.equal(formatBytes(1536), '2 KB');
  assert.equal(formatBytes(5.25 * 1024 * 1024), '5.3 MB');
  assert.equal(formatBytes(412 * 1024 * 1024), '412 MB');
  assert.equal(formatBytes(1.5 * 1024 ** 3), '1.50 GB');
});

await test('formatDuration は m:ss、1 時間を超えると h:mm:ss で表す', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(130_000), '2:10');
  assert.equal(formatDuration(3_725_000), '1:02:05');
});

await test('estimateRemainingMs は終わった件数の平均から残りを見積もり、見積もれないときは undefined', () => {
  assert.equal(estimateRemainingMs(0, 10, 5000), undefined);
  assert.equal(estimateRemainingMs(10, 10, 5000), undefined);
  assert.equal(estimateRemainingMs(5, 20, 10_000), 30_000);
});

await test('displayWidth は全角文字を 2 として数える', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('残り約'), 6);
});

await test('formatProgressLine は件数・割合・バイト数・速度・経過・残りを並べる', () => {
  const line = formatProgressLine({ done: 45, total: 150, bytes: 412 * 1024 * 1024, elapsedMs: 130_000 });
  assert.equal(line, '45/150 件 (30%)  412 MB  3.2 MB/s  経過 2:10  残り約 5:03');
});

await test('formatProgressLine は 1 件も終わっていなければ残りを出さない', () => {
  const line = formatProgressLine({ done: 0, total: 10, bytes: 0, elapsedMs: 500 });
  assert.equal(line, '0/10 件 (0%)  0 KB  経過 0:01');
});

const CLEAR = '\r\x1b[2K';

function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

function lineOutput(): { out: ProgressOutput; lines: string[] } {
  const lines: string[] = [];
  return { out: { tty: false, writeLine: (s) => lines.push(s), warnLine: (s) => lines.push(`warn: ${s}`) }, lines };
}

await test('TTY でなければ、10% を超えるごとか一定時間ごとに 1 行ずつ出す', () => {
  const clock = fakeClock();
  const { out, lines } = lineOutput();
  const p = new DownloadProgress(20, out, { now: clock.now, lineIntervalMs: 10_000 });
  p.fileStarted('a.zip');
  p.fileDone('a.zip'); // 5%: まだ出さない
  assert.equal(lines.length, 0);
  p.fileStarted('b.zip');
  p.fileDone('b.zip'); // 10%
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^2\/20 件 \(10%\)/);
  clock.advance(10_000);
  p.addBytes(1024); // 割合は変わらないが、10 秒たった
  assert.equal(lines.length, 2);
  p.warn('警告です');
  assert.equal(lines[2], 'warn: 警告です');
  assert.equal(p.finish(), '2 件 1 KB 0:10');
});

await test('TTY では 1 行を書き換え、警告の前に行を消して描き直す', () => {
  const clock = fakeClock();
  const writes: string[] = [];
  const warnings: string[] = [];
  const out: ProgressOutput = { tty: true, write: (s) => writes.push(s), columns: () => 120, warnLine: (s) => warnings.push(s) };
  const p = new DownloadProgress(4, out, { now: clock.now, drawIntervalMs: 200 });
  p.fileStarted('mt_parcel/city/mt_parcel_city131016.csv.zip');
  assert.equal(writes.length, 1);
  assert.ok(writes[0].startsWith(CLEAR));
  assert.match(writes[0].slice(CLEAR.length), /^\[-+\] 0\/4 件/);
  assert.match(writes[0], /mt_parcel_city131016\.csv\.zip$/);
  p.addBytes(10); // 200ms たっていないので描かない
  assert.equal(writes.length, 1);
  p.warn('警告です');
  // 進捗行を消し、警告は別の出し先(標準エラー出力)に出してから描き直す
  assert.equal(writes[1], CLEAR);
  assert.deepEqual(warnings, ['警告です']);
  assert.ok(writes[2].startsWith(`${CLEAR}[`));
  p.fileDone('mt_parcel/city/mt_parcel_city131016.csv.zip'); // 件数が変わったら、間隔に関係なく描く
  assert.match(writes.at(-1)!, /\[#{5}-{15}\] 1\/4 件 \(25%\)/);
  p.finish();
  assert.equal(writes.at(-1), CLEAR);
});

await test('TTY の行は端末の幅に収まるよう、ファイル名を省く', () => {
  const writes: string[] = [];
  const out: ProgressOutput = { tty: true, write: (s) => writes.push(s), columns: () => 60, warnLine: () => {} };
  const p = new DownloadProgress(4, out, { now: () => 0 });
  p.fileStarted('mt_parcel/city/mt_parcel_city131016.csv.zip');
  const drawn = writes[0].replace(CLEAR, '');
  assert.ok(displayWidth(drawn) < 60, drawn);
  assert.doesNotMatch(drawn, /mt_parcel_city131016/);
});

await test('truncateToWidth は表示幅で切り詰める', () => {
  assert.equal(truncateToWidth('abc', 5), 'abc');
  assert.equal(truncateToWidth('12/34 件 (1%)', 7), '12/34 ');
  assert.equal(truncateToWidth('残り約', 5), '残り');
});

// 本体だけで端末の幅を超えると、折り返して描き直すたびに行が積み上がる
for (const columns of [76, 70, 50, 30, 12]) {
  await test(`TTY の行は本体も含めて ${columns} 桁の端末に収まる`, () => {
    const clock = fakeClock();
    const writes: string[] = [];
    const out: ProgressOutput = { tty: true, write: (s) => writes.push(s), columns: () => columns, warnLine: () => {} };
    const p = new DownloadProgress(3928, out, { now: clock.now });
    p.fileStarted('mt_parcel/city/mt_parcel_city131016.csv.zip');
    for (let i = 0; i < 52; i++) p.fileDone('x');
    clock.advance(21_000);
    p.addBytes(108 * 1024 * 1024);
    const drawn = writes.at(-1)!.replace(CLEAR, '');
    assert.ok(displayWidth(drawn) < columns, `${displayWidth(drawn)}: ${drawn}`);
    // 件数と残りは、知りたいことの本体なので残す(幅が足りる限り)
    if (columns >= 50) {
      assert.match(drawn, /52\/3928 件/);
      assert.match(drawn, /残り約 /);
    }
  });
}
