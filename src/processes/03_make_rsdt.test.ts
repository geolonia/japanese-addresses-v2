import assert from 'node:assert';
import test from 'node:test';

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import main, { processRsdtPref, streamBlkRows, streamRsdtRows, toSingleRsdt } from './03_make_rsdt.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

// -住居表示.txt のヘッダーより後のデータ行(町字の見出しと列の見出しを除く)
function dataLines(txt: Buffer): string[] {
  const body = txt.subarray(txt.indexOf('=END=\n') + '=END=\n'.length).toString('utf8').trimStart();
  return body.split('\n').filter((l) => l !== '' && !l.startsWith('住居表示,') && !l.startsWith('blk_num,'));
}

// 住居行(rsdt_num = 2 列目が空でない行)の数と sha256。街区行を足す前の 03 で、同じフィクスチャから出した値
function rsdtLinesDigest(txt: Buffer): { count: number; sha256: string } {
  const lines = dataLines(txt).filter((l) => l.split(',')[1] !== '');
  return { count: lines.length, sha256: createHash('sha256').update(lines.map((l) => `${l}\n`).join(''), 'utf8').digest('hex') };
}

// 町字の区画の行(町字の見出しと列の見出しを含む)
async function sectionLines(file: string, name: string): Promise<string[]> {
  const headers = await getRangesFromCSV(file);
  assert(typeof headers !== 'undefined');
  const header = headers.find((h) => h.name === name);
  assert(header, `${name} の区画がありません`);
  const txt = await fs.readFile(file);
  return txt.subarray(header.offset, header.offset + header.length).toString('utf8').split('\n').filter((l) => l !== '');
}

await test.describe('toSingleRsdt', async () => {
  const base = { lg_code: '016071', machiaza_id: '0025000', blk_id: '000' };

  await test('街区行は住居番号を省略し、街区符号だけを持つ', () => {
    assert.deepStrictEqual(toSingleRsdt({ kind: 'blk', row: { ...base, blk_id: '003', blk_num: '3' } }), { blk_num: '3', point: undefined });
  });

  // 道路方式の町字(例: 北海道浦河町栄丘西通)は、街区符号の無い街区が 1 つだけある(全国で 5 件)。
  // 照合に使えない行になるので書かない
  await test('街区符号の無い街区は書かない(undefined)', () => {
    assert.equal(toSingleRsdt({ kind: 'blk', row: { ...base, blk_num: '' } }), undefined);
  });

  await test('街区符号の無い住居は、今と同じく書く', () => {
    assert.deepStrictEqual(
      toSingleRsdt({ kind: 'rsdt', row: { ...base, rsdt_id: '001', rsdt2_id: '', blk_num: '', rsdt_num: '12', rsdt_num2: '' } }),
      { blk_num: undefined, rsdt_num: '12', rsdt_num2: undefined, point: undefined },
    );
  });
});

// 131024(中央区)は、住居が無く街区だけある町字(浜離宮庭園)を含めるために入れている。
// マニフェストの lgCodes と設定は一致している必要があるので、両方を同じ設定で読む
await test.describe('with filter for 131059 (東京都文京区) and 131024 (東京都中央区)', async () => {
  // 比較の期待値は 1 ワーカーの main の出力。ほかのテストの出力に頼らず、単独でも動くように
  // 最初に呼んだテストで 1 回だけ作る
  const EXPECTED_DIR = './out/api_tokyo_bunkyo_w1';
  let expectedReady: Promise<void> | undefined = undefined;
  function expectedFile(): Promise<Buffer> {
    expectedReady ??= (async () => {
      await fs.rm(EXPECTED_DIR, { recursive: true, force: true });
      process.env.ABR_WORKERS = '1';
      try {
        await main(['', '', EXPECTED_DIR]);
      } finally {
        delete process.env.ABR_WORKERS;
      }
    })();
    return expectedReady.then(() => fs.readFile(`${EXPECTED_DIR}/ja/東京都/文京区-住居表示.txt`));
  }

  test.before(() => {
    setupFixtureCache('processes_03_make_rsdt');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['131059', '131024'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it generates the API', async () => {
    await fs.rm('./out/api_tokyo_bunkyo', { recursive: true, force: true });
    await main(['', '', './out/api_tokyo_bunkyo']);

    const headers = await getRangesFromCSV('./out/api_tokyo_bunkyo/ja/東京都/文京区-住居表示.txt');
    assert(typeof headers !== 'undefined');
    assert.equal(headers[0].name, '白山一丁目');
  });

  await test('住居行は街区行を足す前と同じ内容・同じ順番のまま', async () => {
    const bunkyo = await fs.readFile('./out/api_tokyo_bunkyo/ja/東京都/文京区-住居表示.txt');
    assert.deepEqual(rsdtLinesDigest(bunkyo), {
      count: 30156,
      sha256: 'd7c7351a5f00f4907856443a38b9eb03690e38f670b0bbbb4ca4fef5f64372d7',
    });
    const chuo = await fs.readFile('./out/api_tokyo_bunkyo/ja/東京都/中央区-住居表示.txt');
    assert.deepEqual(rsdtLinesDigest(chuo), {
      count: 23919,
      sha256: 'f38f43aceb6517c5a2b5c71be993f30ce6f476d15f0901a335dcec5f124206bd',
    });
  });

  await test('各街区の街区行のあとに、同じ街区符号の住居行が続く', async () => {
    const lines = (await sectionLines('./out/api_tokyo_bunkyo/ja/東京都/文京区-住居表示.txt', '白山一丁目')).slice(2);
    const [blk, next] = [lines[0].split(','), lines[1].split(',')];
    assert.match(lines[0], /^\d+,,,\d+\.\d+,\d+\.\d+$/);
    assert.notEqual(next[1], '');
    assert.equal(next[0], blk[0]);
    // 街区行は 1 つの街区符号につき 1 行
    const blkNums = lines.filter((l) => l.split(',')[1] === '').map((l) => l.split(',')[0]);
    assert.equal(new Set(blkNums).size, blkNums.length);
  });

  await test('住居が無く街区だけある町字にも区画ができ、街区行だけが入る', async () => {
    const lines = await sectionLines('./out/api_tokyo_bunkyo/ja/東京都/中央区-住居表示.txt', '浜離宮庭園');
    assert.equal(lines.length, 3);
    assert.deepEqual(lines.slice(0, 2), ['住居表示,浜離宮庭園', 'blk_num,rsdt_num,rsdt_num2,lng,lat']);
    assert.match(lines[2], /^1,,,139\.\d+,35\.\d+$/);
  });

  await test('streamBlkRows yields rows with only the columns 03 uses', async () => {
    const rows = streamBlkRows('13');
    const first = (await rows.next()).value as Record<string, string>;
    await rows.return?.(undefined);
    assert.deepStrictEqual(Object.keys(first).sort(), [
      'blk_id', 'blk_num', 'lg_code', 'machiaza_id', 'rep_lat', 'rep_lon', 'rep_srid',
    ]);
  });

  // 出力に使う列と結合キーだけを読む
  await test('streamRsdtRows yields rows with only the columns 03 uses', async () => {
    const rows = streamRsdtRows('13');
    const first = (await rows.next()).value as Record<string, string>;
    await rows.return?.(undefined);
    assert.deepStrictEqual(Object.keys(first).sort(), [
      'blk_id', 'blk_num', 'lg_code', 'machiaza_id', 'rep_lat', 'rep_lon', 'rep_srid', 'rsdt2_id', 'rsdt_id', 'rsdt_num', 'rsdt_num2',
    ]);
  });

  await test('main writes the same file with 2 workers', async () => {
    await fs.rm('./out/api_tokyo_bunkyo_w2', { recursive: true, force: true });
    process.env.ABR_WORKERS = '2';
    try {
      await main(['', '', './out/api_tokyo_bunkyo_w2']);
    } finally {
      delete process.env.ABR_WORKERS;
    }
    const expected = await expectedFile();
    const actual = await fs.readFile('./out/api_tokyo_bunkyo_w2/ja/東京都/文京区-住居表示.txt');
    assert(actual.equals(expected));
  });

  await test('processRsdtPref writes the same file as main for one prefecture', async () => {
    await fs.rm('./out/api_tokyo_bunkyo_pref', { recursive: true, force: true });
    await processRsdtPref({ prefCode: '13', outDir: './out/api_tokyo_bunkyo_pref' });

    const expected = await expectedFile();
    const actual = await fs.readFile('./out/api_tokyo_bunkyo_pref/ja/東京都/文京区-住居表示.txt');
    assert(actual.equals(expected));
  });
});
