import assert from 'node:assert';
import test from 'node:test';
import { sourcePath } from './abr_sources.js';
import { findMissingCityZips, type CityMasterRow } from './expected_city_zips.js';
import { parseSettings } from './settings.js';

const row = (lg_code: string, pref: string, city: string, ward = ''): CityMasterRow => ({ lg_code, pref, county: '', city, ward });
const ROWS = [
  row('131016', '東京都', '千代田区'),
  row('131024', '東京都', '中央区'),
  row('131181', '東京都', '荒川区'), // 位置参照拡張が無いと分かっている
  row('133621', '東京都', '利島村'), // 地番マスターが無いと分かっている
  row('221007', '静岡県', '静岡市'), // 政令指定都市の市の行
  row('221015', '静岡県', '静岡市', '葵区'),
];
const paths = (parcel: string[], pos: string[]) => new Set([
  ...parcel.map((lgCode) => sourcePath('parcel', { lgCode })),
  ...pos.map((lgCode) => sourcePath('parcel_pos', { lgCode })),
]);

await test('分かっている欠けと政令指定都市の市の行しか無ければ、何も返さない', () => {
  const feed = paths(['131016', '131024', '131181', '221015'], ['131016', '131024', '221015']);
  assert.deepStrictEqual(findMissingCityZips(feed, ROWS, parseSettings({})), []);
});

await test('期待される zip がフィードに無ければ、種類ごとに市区町村を返す', () => {
  const feed = paths(['131016', '131181'], ['131024', '221015']);
  assert.deepStrictEqual(findMissingCityZips(feed, ROWS, parseSettings({})), [
    { key: 'parcel', cities: ['131024 東京都中央区', '221015 静岡県静岡市葵区'] },
    { key: 'parcel_pos', cities: ['131016 東京都千代田区'] },
  ]);
});

await test('lgCodes の対象だけを調べる。市の行だけを指定しても、区のある市だと分かる', () => {
  assert.deepStrictEqual(findMissingCityZips(paths([], []), ROWS, parseSettings({ lgCodes: ['221007'] })), []);
  assert.deepStrictEqual(findMissingCityZips(paths([], []), ROWS, parseSettings({ lgCodes: ['131024'] })), [
    { key: 'parcel', cities: ['131024 東京都中央区'] },
    { key: 'parcel_pos', cities: ['131024 東京都中央区'] },
  ]);
});
