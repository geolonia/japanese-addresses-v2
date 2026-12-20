import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main from './01_make_prefecture_city.js';
import { PrefectureApi } from '../data.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';
import path from 'node:path';
import { computeSourceVersion } from '../lib/source_version.js';
import type { Manifest } from '../lib/manifest.js';
import type { Meta, SourcesApi } from '../data.js';

const readJson = async (file: string) => JSON.parse(await fs.readFile(file, 'utf-8')) as { meta: Meta };

await test.describe('with Hokkaido filter', async () => {
  let fixtureManifest: Manifest;

  test.before(async () => {
    const cacheDir = setupFixtureCache('processes_01_make_prefecture_city');
    fixtureManifest = JSON.parse(await fs.readFile(path.join(cacheDir, 'manifest.json'), 'utf-8')) as Manifest;
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['^01'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it generates the API', async () => {
    await fs.rm('./out/api_hokkaido', { recursive: true, force: true });
    await main(['', '', './out/api_hokkaido']);
    assert.ok(true);

    const ja = JSON.parse(await fs.readFile('./out/api_hokkaido/ja.json', 'utf-8')) as PrefectureApi;
    const jaData = ja.data;
    assert.equal(jaData.length, 1);
    const hokkaido = jaData[0];
    assert.equal(hokkaido.pref, '北海道');
    const cities = hokkaido.cities;
    assert.equal(cities.length, 194);
    assert.equal(cities[0].city, '札幌市');
  });

  await test('code はチェックデジット付き 6 桁の文字列で、先頭の 0 を保つ', async () => {
    const ja = JSON.parse(await fs.readFile('./out/api_hokkaido/ja.json', 'utf-8')) as PrefectureApi;
    const hokkaido = ja.data[0];
    assert.strictEqual(hokkaido.code, '010006');
    assert.equal(hokkaido.cities[0].ward, '中央区');
    assert.strictEqual(hokkaido.cities[0].code, '011011');
    assert.ok(hokkaido.cities.every((c) => /^\d{6}$/.test(c.code)));
  });

  await test('ja.json、都道府県 JSON、sources.json の meta が同じになる', async () => {
    const ja = await readJson('./out/api_hokkaido/ja.json') as unknown as PrefectureApi;
    assert.deepEqual((await readJson('./out/api_hokkaido/ja/北海道.json')).meta, ja.meta);
    assert.deepEqual((await readJson('./out/api_hokkaido/sources.json')).meta, ja.meta);
    assert.equal(ja.meta.built, new Date(ja.meta.updated * 1000).toISOString());
    assert.deepEqual(ja.meta.source, computeSourceVersion(fixtureManifest.files));
  });

  await test('sources.json の data がマニフェストの files と一致する', async () => {
    const sources = await readJson('./out/api_hokkaido/sources.json') as unknown as SourcesApi;
    const expected = [...fixtureManifest.files]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map(({ path, title, last_modified }) => ({ path, title, last_modified }));
    assert.deepEqual(sources.data, expected);
    assert.deepEqual(Object.keys(sources.data[0]), ['path', 'title', 'last_modified']);
  });
});
