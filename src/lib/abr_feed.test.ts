import assert from 'node:assert';
import fs from 'node:fs';
import test from 'node:test';

import { FEED_URL, parseFeed } from './abr_feed.js';

const loadFixture = (): unknown => JSON.parse(fs.readFileSync('test/fixtures/abr_feed/feed.json', 'utf-8'));

await test('FEED_URL は DCAT-US 1.1 のフィード', () => {
  assert.equal(FEED_URL, 'https://dataset.address-br.digital.go.jp/api/feed/dcat-us/1.1.json');
});

await test('最終更新日をパスごとに取り出す', () => {
  const map = parseFeed(loadFixture());
  assert.deepEqual(map.get('mt_town/pref/mt_town_pref13.csv.zip'), {
    path: 'mt_town/pref/mt_town_pref13.csv.zip',
    url: 'https://data.address-br.digital.go.jp/mt_town/pref/mt_town_pref13.csv.zip',
    title: '東京都 町字マスター',
    lastModified: '2026-12-17T08:38:01.000Z',
  });
});

await test('同じパスが 2 つのホストにあるときは data.address-br.digital.go.jp を採る', () => {
  // フィクスチャでは旧 S3 の項目が先に載っている
  const entry = parseFeed(loadFixture()).get('mt_town/city/mt_town_city131016.csv.zip')!;
  assert.match(entry.url, /^https:\/\/data\.address-br\.digital\.go\.jp\//);
  assert.equal(entry.lastModified, '2026-03-10T13:49:27.000Z');
});

await test('最終更新日がない項目は lastModified が undefined になる(ここではエラーにしない)', () => {
  const entry = parseFeed(loadFixture()).get('mt_town/city/mt_town_city112011.csv.zip')!;
  assert.ok(entry);
  assert.equal(entry.lastModified, undefined);
});

await test('.csv.zip がない項目は表に入らない', () => {
  const map = parseFeed(loadFixture());
  assert.equal(map.size, 4);
  assert.deepEqual(
    [...map.keys()].sort(),
    [
      'mt_city/mt_city_all.csv.zip',
      'mt_town/city/mt_town_city112011.csv.zip',
      'mt_town/city/mt_town_city131016.csv.zip',
      'mt_town/pref/mt_town_pref13.csv.zip',
    ],
  );
});

await test('dataset が配列でなければエラーにする', () => {
  assert.throws(() => parseFeed({}));
  assert.throws(() => parseFeed(null));
});

await test('identifier が重複していたら、件数と例を示してエラーにする(配信側のページングの崩れで、別の dataset が重複に置き換わることがある)', () => {
  const feed = loadFixture() as { dataset: { identifier: string }[] };
  feed.dataset[1] = { ...feed.dataset[0] };
  assert.throws(
    () => parseFeed(feed),
    (err: Error) => /identifier が重複/.test(err.message) && err.message.includes(feed.dataset[0].identifier),
  );
});
