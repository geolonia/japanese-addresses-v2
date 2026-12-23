import test, { afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';
import { findManifestFile, loadManifest, manifestPath, prefCodesInManifest, settingsLgCodes, writeManifest, type Manifest } from './manifest.js';
import { parseSettings } from './settings.js';

const originalSettingsJson = process.env.SETTINGS_JSON;
afterEach(() => {
  if (originalSettingsJson === undefined) {
    delete process.env.SETTINGS_JSON;
  } else {
    process.env.SETTINGS_JSON = originalSettingsJson;
  }
});

function sampleManifest(lgCodes: string[] = []): Manifest {
  return {
    feed_fetched_at: '2026-12-19T00:00:00.000Z',
    lg_codes: lgCodes,
    files: [
      { key: 'town', path: 'mt_town/pref/mt_town_pref13.csv.zip', title: 't13', last_modified: '2026-12-01T00:00:00.000Z', pref_code: '13' },
      { key: 'city', path: 'mt_city/mt_city_all.csv.zip', title: 'city', last_modified: '2026-12-02T00:00:00.000Z' },
      { key: 'parcel', path: 'mt_parcel/city/mt_parcel_city131016.csv.zip', title: 'p', last_modified: '2026-12-03T00:00:00.000Z', pref_code: '13', lg_code: '131016' },
    ],
  };
}

await test('writeManifest は files をパスの昇順で書き、loadManifest で読み戻せる', async () => {
  createTempCacheDir('manifest');
  process.env.SETTINGS_JSON = '{"lgCodes":["^13"]}';
  const m = sampleManifest(['^13']);
  await writeManifest(m);

  const raw = fs.readFileSync(manifestPath(), 'utf-8');
  assert.ok(raw.endsWith('}\n'));
  assert.ok(!raw.includes('null'));
  const loaded = await loadManifest();
  assert.deepStrictEqual(loaded.files.map((f) => f.path), [
    'mt_city/mt_city_all.csv.zip',
    'mt_parcel/city/mt_parcel_city131016.csv.zip',
    'mt_town/pref/mt_town_pref13.csv.zip',
  ]);
  assert.deepStrictEqual(loaded.lg_codes, ['^13']);
  // 引数の配列は並べ替えない
  assert.strictEqual(m.files[0].key, 'town');
  // 一時ファイルが残らない
  assert.deepStrictEqual(fs.readdirSync(path.dirname(manifestPath())).filter((f) => f.endsWith('.tmp')), []);
});

await test('ファイルが変わらない限り読み直さず、書き換えられたら読み直す', async (t) => {
  createTempCacheDir('manifest');
  process.env.SETTINGS_JSON = '{"lgCodes":[]}';
  await writeManifest(sampleManifest());
  const parse = t.mock.method(JSON, 'parse');
  const first = await loadManifest();
  const calls = parse.mock.callCount();
  assert.strictEqual(await loadManifest(), first);
  assert.strictEqual(parse.mock.callCount(), calls);

  await writeManifest({ ...sampleManifest(), files: [] });
  assert.deepStrictEqual((await loadManifest()).files, []);
});

await test('使い回しているときも、lg_codes を今の設定と比べる', async () => {
  createTempCacheDir('manifest');
  process.env.SETTINGS_JSON = '{"lgCodes":["^13"]}';
  await writeManifest(sampleManifest(['^13']));
  await loadManifest();
  process.env.SETTINGS_JSON = '{"lgCodes":["^14"]}';
  await assert.rejects(loadManifest(), /同じ設定で実行し直して/);
});

await test('マニフェストがないと、00 を案内するエラーになる', async () => {
  createTempCacheDir('manifest');
  await assert.rejects(loadManifest(), /00_download_latest/);
});

await test('マニフェストがないときのエラーは、元の ENOENT を cause に持つ', async () => {
  createTempCacheDir('manifest');
  await assert.rejects(loadManifest(), (err: Error) => (err.cause as NodeJS.ErrnoException)?.code === 'ENOENT');
});

await test('lg_codes が今の設定と違うとエラーになる', async () => {
  createTempCacheDir('manifest');
  await writeManifest(sampleManifest(['^13']));
  process.env.SETTINGS_JSON = '{"lgCodes":[]}';
  await assert.rejects(loadManifest(), /同じ設定で実行し直して/);
});

await test('lg_codes は順序も含めて比べる', async () => {
  createTempCacheDir('manifest');
  await writeManifest(sampleManifest(['^13', '^01']));
  process.env.SETTINGS_JSON = '{"lgCodes":["^01","^13"]}';
  await assert.rejects(loadManifest(), /同じ設定で実行し直して/);
  process.env.SETTINGS_JSON = '{"lgCodes":["^13","^01"]}';
  await loadManifest();
});

await test('settingsLgCodes は正規表現のソースを返す', () => {
  assert.deepStrictEqual(settingsLgCodes(parseSettings({ lgCodes: ['^13', '452092|131059'] })), ['^13', '452092|131059']);
});

await test('findManifestFile は key と pref_code / lg_code で探す', () => {
  const m = sampleManifest();
  assert.strictEqual(findManifestFile(m, 'city')?.title, 'city');
  assert.strictEqual(findManifestFile(m, 'town', { prefCode: '13' })?.title, 't13');
  assert.strictEqual(findManifestFile(m, 'town', { prefCode: '14' }), undefined);
  assert.strictEqual(findManifestFile(m, 'town'), undefined);
  assert.strictEqual(findManifestFile(m, 'parcel', { prefCode: '13', lgCode: '131016' })?.title, 'p');
  assert.strictEqual(findManifestFile(m, 'parcel', { prefCode: '13', lgCode: '131024' }), undefined);
  assert.strictEqual(findManifestFile(m, 'city', { prefCode: '13' }), undefined);
});

await test('prefCodesInManifest は町字マスターのある都道府県コードを昇順で返す', () => {
  const m = sampleManifest();
  m.files.push(
    { key: 'town', path: 'mt_town/pref/mt_town_pref01.csv.zip', title: 't01', last_modified: '2026-12-01T00:00:00.000Z', pref_code: '01' },
    { key: 'rsdt', path: 'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref45.csv.zip', title: 'r45', last_modified: '2026-12-01T00:00:00.000Z', pref_code: '45' },
  );
  assert.deepStrictEqual(prefCodesInManifest(m), ['01', '13']);
});
