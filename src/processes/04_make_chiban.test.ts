import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main, { groupMachiAzaByLgCode, indexMachiAzaByCode, streamChibanRows } from './04_make_chiban.js';
import type { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

// ABR の町字マスターには、同じ (lg_code, machiaza_id) で rsdt_addr_flg の食い違う行がある。
// 以前は全国の町字マスター(mt_town_all)から Map を作って後勝ちにしていたので、市区町村ごとに分けても同じ行が残ること
await test.describe('machi-aza rows per city', async () => {
  const row = (lg_code: string, machiaza_id: string, rsdt_addr_flg: string) =>
    ({ lg_code, machiaza_id, rsdt_addr_flg }) as MachiAzaData;
  const rows = [
    row('131016', '0001001', '1'),
    row('131024', '0001001', '0'),
    row('131016', '0002001', '0'),
    row('131016', '0001001', '0'),
  ];

  await test('groupMachiAzaByLgCode keeps the original row order within each city', () => {
    const groups = groupMachiAzaByLgCode(rows);
    assert.deepStrictEqual([...groups.keys()], ['131016', '131024']);
    assert.deepStrictEqual(groups.get('131016'), [rows[0], rows[2], rows[3]]);
    assert.deepStrictEqual(groups.get('131024'), [rows[1]]);
  });

  await test('indexMachiAzaByCode uses the last row for a duplicated key, as with the whole country', () => {
    const perCity = indexMachiAzaByCode(groupMachiAzaByLgCode(rows).get('131016')!);
    const whole = indexMachiAzaByCode(rows);
    assert.strictEqual(perCity.get('131016|0001001'), rows[3]);
    assert.strictEqual(perCity.get('131016|0001001'), whole.get('131016|0001001'));
  });
});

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
