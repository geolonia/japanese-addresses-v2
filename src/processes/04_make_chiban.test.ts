import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main, { groupMachiAzaByLgCode, indexMachiAzaByCode, processChibanCity, streamChibanRows } from './04_make_chiban.js';
import type { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { parseCSVForKey } from '../lib/abr_reader.js';
import { loadManifest, writeManifest } from '../lib/manifest.js';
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

  await test('it warns nothing when every row has a machi-aza', async () => {
    const machiAzaRows = await parseCSVForKey<MachiAzaData>('town', { prefCode: '46' });
    const log = await processChibanCity({ lgCode: '465054', outDir: './out/api_kagoshima_yakushima_count', machiAzaRows });
    assert.deepStrictEqual(log.warnings, []);
    assert.strictEqual(log.lines.length, 1);
  });

  // 町字を引けない行は出力されない。黙って消えないように、行数を警告に出す
  await test('it warns about rows whose machi-aza is not in the town master', async () => {
    const rows = await parseCSVForKey<MachiAzaData>('town', { prefCode: '46' });
    const dropped = (await streamChibanRows('465054', true).next()).value as { machiaza_id: string };
    const machiAzaRows = rows.filter((ma) => ma.machiaza_id !== dropped.machiaza_id);
    const log = await processChibanCity({ lgCode: '465054', outDir: './out/api_kagoshima_yakushima_count', machiAzaRows });
    assert.strictEqual(log.warnings.length, 1);
    assert.match(log.warnings[0], new RegExp(`行のうち [1-9]\\d* 行は、町字マスターに無い町字のため出力していません \\(町字ID 1 件。例: ${dropped.machiaza_id}\\)`));
  });

  await test('it warns about rows of another city', async () => {
    const cacheDir = process.env.CACHE_DIR;
    const settings = process.env.SETTINGS_JSON;
    const rows = await parseCSVForKey<MachiAzaData>('town', { prefCode: '46' });
    try {
      // 465054 の地番の zip を、別の市区町村(465011)のものとしてマニフェストに載せる
      setupFixtureCache('processes_04_make_chiban');
      const manifest = await loadManifest();
      process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: [] });
      const files = manifest.files.map((f) => (f.lg_code ? { ...f, lg_code: '465011' } : f));
      await writeManifest({ ...manifest, lg_codes: [], files });
      const machiAzaRows = rows.map((ma) => ({ ...ma, lg_code: '465011' }));
      const log = await processChibanCity({ lgCode: '465011', outDir: './out/api_kagoshima_yakushima_count', machiAzaRows });
      assert.strictEqual(log.warnings.length, 2);
      assert.match(log.warnings[0], /の (\d+) 行のうち \1 行は、別の市区町村の行のため出力していません/);
      // すべての行を飛ばすと .txt を書かない。前のビルドの .txt が残りうることも知らせる
      assert.match(log.warnings[1], /出力できる行が無いため、-地番\.txt を書きません/);
      assert.deepStrictEqual(log.lines, []);
    } finally {
      if (cacheDir === undefined) { delete process.env.CACHE_DIR; } else { process.env.CACHE_DIR = cacheDir; }
      if (settings === undefined) { delete process.env.SETTINGS_JSON; } else { process.env.SETTINGS_JSON = settings; }
    }
  });
});
