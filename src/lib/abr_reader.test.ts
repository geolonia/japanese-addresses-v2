import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { extractCSVRecords, hasSourceFile, parseCSVForKey, recordsFromCSVBuffer, splitCSVLines, streamCSVForKey } from './abr_reader.js';
import { writeManifest } from './manifest.js';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';

const FIXTURE = path.join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'abr_reader', 'sample.csv.zip');

await test('zip の CSV を、1 行目を見出しにしたオブジェクトとして読む', async () => {
  const records = await Array.fromAsync(extractCSVRecords<Record<string, string>>(fs.readFileSync(FIXTURE)));
  assert.deepEqual(records, [
    { lg_code: '131016', name: '千代田区' },
    // quote: false なので、引用符はそのまま値に残る
    { lg_code: '131059', name: '"文京区"' },
  ]);
});

// --- CSV の読み方(csv-parse の quote: false で読んでいたときの振る舞いを固定する) ---

// 例外も assert.rejects で受けられるよう Promise にして返す
function readCSV(csv: string, columns?: readonly string[]) {
  return Promise.resolve().then(() => Array.from(recordsFromCSVBuffer<Record<string, string>>(Buffer.from(csv, 'utf8'), columns)));
}

await test.describe('recordsFromCSVBuffer', async () => {
  await test('改行が \\r\\n でも \\n でも \\r でも同じレコードになる', async () => {
    const expected = [{ a: '1', b: '2' }, { a: '3', b: '4' }];
    assert.deepStrictEqual(await readCSV('a,b\r\n1,2\r\n3,4\r\n'), expected);
    assert.deepStrictEqual(await readCSV('a,b\n1,2\n3,4\n'), expected);
    assert.deepStrictEqual(await readCSV('a,b\r1,2\r3,4\r'), expected);
  });

  await test('最後の行に改行がなくても読める', async () => {
    assert.deepStrictEqual(await readCSV('a,b\r\n1,2\r\n3,4'), [{ a: '1', b: '2' }, { a: '3', b: '4' }]);
  });

  await test('引用符は値にそのまま残り、前後の空白も残る', async () => {
    assert.deepStrictEqual(await readCSV('a,b\n"1","x"y\n 2 ,\n'), [{ a: '"1"', b: '"x"y' }, { a: ' 2 ', b: '' }]);
  });

  await test('先頭の BOM は 1 列目の見出しに残る', async () => {
    assert.deepStrictEqual(await readCSV('\uFEFFa,b\n1,2\n'), [{ '\uFEFFa': '1', b: '2' }]);
  });

  await test('見出しだけ、または空の CSV は 0 件', async () => {
    assert.deepStrictEqual(await readCSV('a,b\r\n'), []);
    assert.deepStrictEqual(await readCSV(''), []);
  });

  await test('列数が見出しと違う行があると例外を投げる', async () => {
    await assert.rejects(readCSV('a,b\n1,2,3\n'));
  });

  await test('途中や末尾の空行は列数違いとして例外を投げる', async () => {
    await assert.rejects(readCSV('a,b\n1,2\n\n3,4\n'));
    await assert.rejects(readCSV('a,b\n1,2\n\n'));
  });

  await test('改行は最初の行の改行に揃える(混在すると列数違いになる)', async () => {
    await assert.rejects(readCSV('a,b\r\n1,2\n3,4\r\n'));
  });

  await test('columns を渡すと、その列だけを見出しの順で持つ', async () => {
    const records = await readCSV('lg_code,name,rep_lon\n131016,千代田区,139.7\n', ['rep_lon', 'lg_code']);
    assert.deepStrictEqual(records, [{ lg_code: '131016', rep_lon: '139.7' }]);
    assert.deepStrictEqual(Object.keys(records[0]), ['lg_code', 'rep_lon']);
  });

  await test('columns の列が見出しに無いと例外を投げる(列名が変わったときに座標が黙って消えないように)', async () => {
    await assert.rejects(readCSV('lg_code,rep_lon\n131016,139.7\n', ['lg_code', 'rep_srid']), /rep_srid/);
    await assert.rejects(readCSV('lg_code,rep_lon\n', ['lg_code', 'rep_srid']), /rep_srid/);
  });
});

await test.describe('splitCSVLines', async () => {
  await test('行ごとにデコードし、バッファ全体を 1 つの文字列にしない', (t) => {
    const lines = Array.from({ length: 1000 }, (_, i) => `${i},千代田区${i}`);
    const buf = Buffer.from(lines.join('\r\n') + '\r\n', 'utf8');
    const longest = Math.max(...lines.map((l) => Buffer.byteLength(l)));
    const toString = t.mock.method(Buffer.prototype as { toString(...args: unknown[]): string }, 'toString');
    const result = Array.from(splitCSVLines(buf));
    const maxDecoded = Math.max(0, ...toString.mock.calls.map((c) => {
      const [, start = 0, end = buf.length] = c.arguments as [string?, number?, number?];
      return end - start;
    }));
    toString.mock.restore();
    assert.deepStrictEqual(result, lines);
    assert(maxDecoded <= longest + 2, `1 回のデコードが ${maxDecoded} バイト(最長の行は ${longest} バイト)`);
  });
});

// --- キャッシュ経由の読み込み ---

const originalSettingsJson = process.env.SETTINGS_JSON;
const originalCacheDir = process.env.CACHE_DIR;

function restoreEnv() {
  if (originalSettingsJson === undefined) { delete process.env.SETTINGS_JSON; } else { process.env.SETTINGS_JSON = originalSettingsJson; }
  if (originalCacheDir === undefined) { delete process.env.CACHE_DIR; } else { process.env.CACHE_DIR = originalCacheDir; }
}

// 一時キャッシュに、parcel (131016 のみ) の zip とマニフェストを置く
async function setupCache(lgCodes: string[], withFile = true) {
  const dir = createTempCacheDir('abr_reader');
  process.env.SETTINGS_JSON = JSON.stringify({ lgCodes });
  const relPath = 'mt_parcel/city/mt_parcel_city131016.csv.zip';
  if (withFile) {
    const dest = path.join(dir, 'files', relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(FIXTURE, dest);
  }
  await writeManifest({
    feed_fetched_at: '2026-12-19T00:00:00.000Z',
    lg_codes: lgCodes,
    files: [{ key: 'parcel', path: relPath, title: 't', last_modified: '2026-12-19T00:00:00.000Z', lg_code: '131016' }],
  });
}

await test('マニフェストの zip を読み、lgCodes で行を絞る', async (t) => {
  t.after(restoreEnv);
  await setupCache(['^131016']);
  const records = await Array.fromAsync(streamCSVForKey('parcel', { lgCode: '131016' }));
  assert.deepEqual(records, [{ lg_code: '131016', name: '千代田区' }]);
  assert.deepEqual(await parseCSVForKey('parcel', { lgCode: '131016' }), records);
});

await test('マニフェストにないキーはエラーになる', async (t) => {
  t.after(restoreEnv);
  await setupCache(['^13']);
  await assert.rejects(parseCSVForKey('parcel', { lgCode: '131059' }), /「parcel 131059」がマニフェストにありません。npm run run:00_download_latest を実行し直してください/);
  await assert.rejects(parseCSVForKey('town', { prefCode: '13' }), /「town 13」がマニフェストにありません/);
  await assert.rejects(parseCSVForKey('city'), /「city」がマニフェストにありません/);
});

await test('マニフェストにあるのにファイルがないとエラーになる', async (t) => {
  t.after(restoreEnv);
  await setupCache(['^13'], false);
  await assert.rejects(
    parseCSVForKey('parcel', { lgCode: '131016' }),
    /キャッシュに .*mt_parcel_city131016\.csv\.zip がありません。npm run run:00_download_latest を実行し直してください/,
  );
  await assert.rejects(
    parseCSVForKey('parcel', { lgCode: '131016' }),
    (err: Error) => (err.cause as NodeJS.ErrnoException)?.code === 'ENOENT',
  );
});

await test('hasSourceFile は地番がマニフェストにあれば true、なければ false', async (t) => {
  t.after(restoreEnv);
  await setupCache(['^13']);
  assert.equal(await hasSourceFile('parcel', { lgCode: '131016' }), true);
  assert.equal(await hasSourceFile('parcel', { lgCode: '131059' }), false);
});
