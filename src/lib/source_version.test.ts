import test from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import type { ManifestFile } from './manifest.js';
import { buildTime, computeSourceVersion, selectCitySourceFiles } from './source_version.js';

const A = { path: 'mt_town/pref/mt_town_pref13.csv.zip', last_modified: '2026-12-17T08:38:01.000Z' };
const B = { path: 'mt_town_pos/pref/mt_town_pos_pref13.csv.zip', last_modified: '2025-10-27T09:30:04.000Z' };

await test('last_modified は最大値、digest は手順どおりの sha256', () => {
  const expected = createHash('sha256')
    .update(
      'mt_town/pref/mt_town_pref13.csv.zip\t1797496681\n' +
        'mt_town_pos/pref/mt_town_pos_pref13.csv.zip\t1761557404\n',
      'utf8',
    )
    .digest('hex');
  const v = computeSourceVersion([B, A]);
  assert.deepEqual(v, { last_modified: '2026-12-17T08:38:01.000Z', digest: expected });
  assert.deepEqual(Object.keys(v), ['last_modified', 'digest']);
});

await test('入力の順序を変えても同じ値になる', () => {
  assert.deepEqual(computeSourceVersion([A, B]), computeSourceVersion([B, A]));
});

await test('古い日付の zip を 1 件足すと、last_modified は変わらず digest は変わる', () => {
  const one = computeSourceVersion([A]);
  const two = computeSourceVersion([A, B]);
  assert.equal(one.last_modified, two.last_modified);
  assert.notEqual(one.digest, two.digest);
});

await test('.000Z の有無が違っても digest は同じになる', () => {
  assert.equal(
    computeSourceVersion([{ ...A, last_modified: '2026-12-17T08:38:01Z' }]).digest,
    computeSourceVersion([A]).digest,
  );
});

await test('空の入力と、日時を読めない入力はエラーになる', () => {
  assert.throws(() => computeSourceVersion([]));
  assert.throws(() => computeSourceVersion([{ path: 'x', last_modified: 'not a date' }]));
});

const f = (key: ManifestFile['key'], path: string, extra: Partial<ManifestFile> = {}): ManifestFile => ({
  key,
  path,
  title: path,
  last_modified: '2026-12-17T08:38:01.000Z',
  ...extra,
});
const manifest: ManifestFile[] = [
  f('city', 'city.zip'),
  f('town', 'mt_town/pref/mt_town_pref13.csv.zip', { pref_code: '13' }),
  f('town_pos', 'mt_town_pos/pref/mt_town_pos_pref13.csv.zip', { pref_code: '13' }),
  f('rsdt', 'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref13.csv.zip', { pref_code: '13' }),
  f('rsdt_pos', 'mt_rsdtdsp_rsdt_pos/pref/mt_rsdtdsp_rsdt_pos_pref13.csv.zip', { pref_code: '13' }),
  f('blk', 'mt_rsdtdsp_blk/pref/mt_rsdtdsp_blk_pref13.csv.zip', { pref_code: '13' }),
  f('blk_pos', 'mt_rsdtdsp_blk_pos/pref/mt_rsdtdsp_blk_pos_pref13.csv.zip', { pref_code: '13' }),
  f('town', 'mt_town/pref/mt_town_pref14.csv.zip', { pref_code: '14' }),
  f('parcel', 'mt_parcel/city/mt_parcel_city131016.csv.zip', { lg_code: '131016' }),
  f('parcel_pos', 'mt_parcel_pos/city/mt_parcel_pos_city131016.csv.zip', { lg_code: '131016' }),
  f('parcel', 'mt_parcel/city/mt_parcel_city131024.csv.zip', { lg_code: '131024' }),
];
const keys = (xs: ManifestFile[]) => xs.map((x) => x.key);

await test('selectCitySourceFiles は全国単位と他地域を選ばず、出力に応じて rsdt と parcel を加える', () => {
  assert.deepEqual(keys(selectCitySourceFiles(manifest, '131016', { hasRsdt: false, hasChiban: false })), [
    'town',
    'town_pos',
  ]);
  assert.deepEqual(
    keys(selectCitySourceFiles(manifest, '131016', { hasRsdt: true, hasChiban: true })).sort(),
    ['blk', 'blk_pos', 'parcel', 'parcel_pos', 'rsdt', 'rsdt_pos', 'town', 'town_pos'],
  );
});

await test('selectCitySourceFiles は住居表示の出力があれば街区の zip も選び、パスの昇順で返す', () => {
  assert.deepEqual(selectCitySourceFiles(manifest, '131016', { hasRsdt: true, hasChiban: false }).map((x) => x.path), [
    'mt_rsdtdsp_blk/pref/mt_rsdtdsp_blk_pref13.csv.zip',
    'mt_rsdtdsp_blk_pos/pref/mt_rsdtdsp_blk_pos_pref13.csv.zip',
    'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref13.csv.zip',
    'mt_rsdtdsp_rsdt_pos/pref/mt_rsdtdsp_rsdt_pos_pref13.csv.zip',
    'mt_town/pref/mt_town_pref13.csv.zip',
    'mt_town_pos/pref/mt_town_pos_pref13.csv.zip',
  ]);
  assert.throws(
    () => selectCitySourceFiles(manifest.filter((x) => x.key !== 'blk'), '131016', { hasRsdt: true, hasChiban: false }),
    /131016 の blk がマニフェストにありません/,
  );
});

await test('parcel_pos がなくてもエラーにならない。town がないとエラーになる', () => {
  const noPos = manifest.filter((x) => x.key !== 'parcel_pos');
  assert.deepEqual(keys(selectCitySourceFiles(noPos, '131016', { hasRsdt: false, hasChiban: true })), [
    'parcel',
    'town',
    'town_pos',
  ]);
  assert.throws(
    () => selectCitySourceFiles(manifest, '141003', { hasRsdt: false, hasChiban: false }),
    /141003 の town_pos がマニフェストにありません/,
  );
  assert.throws(
    () => selectCitySourceFiles(manifest, '131032', { hasRsdt: false, hasChiban: true }),
    /131032 の parcel がマニフェストにありません/,
  );
});

await test('buildTime は秒に切り捨て、built は同じ時刻の ISO 8601', () => {
  assert.deepEqual(buildTime(1797656461999), { updated: 1797656461, built: '2026-12-19T05:01:01.000Z' });
});
