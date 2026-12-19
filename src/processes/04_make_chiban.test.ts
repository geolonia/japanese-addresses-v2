import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main, { streamChibanRows } from './04_make_chiban.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

await test.describe('with filter for 465054 (鹿児島県熊毛郡屋久島町)', async () => {
  test.before(() => {
    setupFixtureCache('processes_04_make_chiban');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['465054'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it generates the API', async () => {
    await fs.rm('./out/api_kagoshima_yakushima', { recursive: true, force: true });
    await main(['', '', './out/api_kagoshima_yakushima']);

    const headers = await getRangesFromCSV('./out/api_kagoshima_yakushima/ja/鹿児島県/熊毛郡屋久島町-地番.txt');
    assert(typeof headers !== 'undefined');
    assert.equal(headers[0].name, '安房');
  });

  // 出力に使う列と結合キーだけを読む(全列を持つ行の合成が 04 の CPU 時間の大半だったため)
  await test('streamChibanRows yields rows with only the columns 04 uses', async () => {
    const rows = streamChibanRows('465054', true);
    const first = (await rows.next()).value as Record<string, string>;
    await rows.return?.(undefined);
    assert.deepStrictEqual(Object.keys(first).sort(), [
      'lg_code', 'machiaza_id', 'prc_id', 'prc_num1', 'prc_num2', 'prc_num3', 'rep_lat', 'rep_lon', 'rep_srid',
    ]);
  });
});
