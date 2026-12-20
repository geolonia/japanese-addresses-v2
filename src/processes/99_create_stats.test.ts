import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';

import mainPrefCity from './01_make_prefecture_city.js';
import mainMachiAza from './02_make_machi_aza.js';
import mainRsdt from './03_make_rsdt.js';
import mainChiban from './04_make_chiban.js';
import mainRanges from './10_refresh_csv_ranges.js';
import main, { countRowsInRange, countRsdtRowsInRange } from './99_create_stats.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

await test.describe('countRowsInRange', async () => {
  const section = [
    '住居表示,白山一丁目',
    'blk_num,rsdt_num,rsdt_num2,lng,lat',
    '1,1,,139.75,35.71',
    '1,2,,,',
    '2,1,1,139.76,35.72',
    '',
  ].join('\n');
  const before = 'xxxx\n';
  const after = '住居表示,白山二丁目\nblk_num,rsdt_num,rsdt_num2,lng,lat\n9,9,,139.0,35.0\n';
  const buf = Buffer.from(before + section + after, 'utf8');
  const start = Buffer.byteLength(before);
  const length = Buffer.byteLength(section);

  await test('it counts the data rows and the rows with lng and lat in the range', () => {
    assert.deepStrictEqual(countRowsInRange(buf, start, length), [3, 2]);
  });

  await test('it counts nothing for a section with only the two header lines', () => {
    const only = Buffer.from('地番,葵町\nprc_num1,prc_num2,prc_num3,lng,lat\n', 'utf8');
    assert.deepStrictEqual(countRowsInRange(only, 0, only.length), [0, 0]);
  });
});

await test.describe('countRsdtRowsInRange', async () => {
  // rsdt_num(2 列目)が空の行は街区行
  const section = Buffer.from([
    '住居表示,白山一丁目',
    'blk_num,rsdt_num,rsdt_num2,lng,lat',
    '1,,,139.7,35.7',
    '1,1,,139.7,35.7',
    '1,2,,,',
    '2,,,,',
    '',
  ].join('\n'), 'utf8');

  await test('it counts the residence rows and the block rows separately', () => {
    assert.deepStrictEqual(countRsdtRowsInRange(section, 0, section.length), { rsdt: 2, rsdtWithPos: 1, blk: 2, blkWithPos: 1 });
  });

  await test('it counts only the rows in the range', () => {
    const prefix = Buffer.from('X'.repeat(10), 'utf8');
    const buf = Buffer.concat([prefix, section, Buffer.from('3,,,139.7,35.7\n', 'utf8')]);
    assert.deepStrictEqual(countRsdtRowsInRange(buf, prefix.length, section.length), { rsdt: 2, rsdtWithPos: 1, blk: 2, blkWithPos: 1 });
  });
});

await test.describe('with filter for 302015 (和歌山県和歌山市)', async () => {
  const OUT = './out/api_wakayama_wakayama_stats';

  test.before(() => {
    setupFixtureCache('processes_10_refresh_csv_ranges');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['302015'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  // 期待値は、行数を csv-parse で数えていた実装で同じ fixture から出した値。
  // machiAzaCount だけは、fixture の作り直しで町字マスターが新しい版になり、5 町字増えた(737 → 742)
  // blkCount は街区マスターの和歌山市の行数、blkWithPosCount はそのうち位置参照のある街区の数
  await test('it writes the same stats.json as before', async () => {
    await fs.rm(OUT, { recursive: true, force: true });
    for (const step of [mainPrefCity, mainMachiAza, mainRsdt, mainChiban, mainRanges, main]) {
      await step(['', '', OUT]);
    }
    const stats = await fs.readFile(`${OUT}/stats.json`, 'utf8');
    // 2 ワーカーでも同じ stats.json になる
    process.env.ABR_WORKERS = '2';
    try {
      await main(['', '', OUT]);
    } finally {
      delete process.env.ABR_WORKERS;
    }
    assert.strictEqual(await fs.readFile(`${OUT}/stats.json`, 'utf8'), stats);
    assert.strictEqual(stats, JSON.stringify({
      prefCount: 1,
      lgCount: 1,
      machiAzaCount: 742,
      machiAzaWithRsdtCount: 116,
      machiAzaWithChibanCount: 668,
      machiAzaWithChibanAndRsdtCount: 116,
      rsdtCount: 34016,
      rsdtWithPosCount: 34016,
      blkCount: 959,
      blkWithPosCount: 958,
      chibanCount: 367519,
      chibanWithPosCount: 117836,
    }, null, 2));
  });
});
