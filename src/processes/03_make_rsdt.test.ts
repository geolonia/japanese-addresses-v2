import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main, { processRsdtPref, streamRsdtRows } from './03_make_rsdt.js';
import { parseCSVForKey } from '../lib/abr_reader.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

await test.describe('with filter for 131059 (東京都文京区)', async () => {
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
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['131059'] });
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
    const machiAzaRows = (await parseCSVForKey<MachiAzaData>('town_all')).filter((ma) => ma.pref === '東京都');
    await processRsdtPref({ prefCode: '13', outDir: './out/api_tokyo_bunkyo_pref', machiAzaRows });

    const expected = await expectedFile();
    const actual = await fs.readFile('./out/api_tokyo_bunkyo_pref/ja/東京都/文京区-住居表示.txt');
    assert(actual.equals(expected));
  });
});
