import assert from 'node:assert';
import test from 'node:test';

import { ABR_SOURCES, getAbrSource, matchSourcePath, sourcePath } from './abr_sources.js';

await test('ABR_SOURCES は 10 行で、地番系だけが任意', () => {
  assert.equal(ABR_SOURCES.length, 10);
  assert.deepEqual(
    ABR_SOURCES.filter((s) => !s.required).map((s) => s.key),
    ['parcel', 'parcel_pos'],
  );
  assert.equal(getAbrSource('town').unit, 'pref');
});

await test('sourcePath は単位ごとにテンプレートを埋める', () => {
  assert.equal(sourcePath('city'), 'mt_city/mt_city_all.csv.zip');
  assert.equal(sourcePath('town', { prefCode: '13' }), 'mt_town/pref/mt_town_pref13.csv.zip');
  assert.equal(sourcePath('parcel_pos', { lgCode: '131016' }), 'mt_parcel_pos/city/mt_parcel_pos_city131016.csv.zip');
});

await test('sourcePath は単位に必要なコードがないとエラーにする', () => {
  assert.throws(() => sourcePath('town'));
  assert.throws(() => sourcePath('parcel', { prefCode: '13' }));
});

await test('matchSourcePath は sourcePath の逆になる', () => {
  for (const s of ABR_SOURCES) {
    const area = s.unit === 'pref' ? { prefCode: '01' } : s.unit === 'city' ? { lgCode: '011002' } : {};
    assert.deepEqual(matchSourcePath(sourcePath(s.key, area)), { key: s.key, ...area });
  }
});

await test('matchSourcePath は定義にないパスと mt_town_fullset に undefined を返す', () => {
  assert.equal(matchSourcePath('mt_town_fullset/pref/mt_town_fullset_pref13.csv.zip'), undefined);
  assert.equal(matchSourcePath('mt_town/city/mt_town_city131016.csv.zip'), undefined);
});
