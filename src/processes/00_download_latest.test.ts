import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { MockAgent } from 'undici';
import main, { feedRetry, selectRequiredFiles } from './00_download_latest.js';
import { cachedFilePath, getCacheDir } from '../lib/abr_cache.js';
import { ABR_SOURCES, sourcePath } from '../lib/abr_sources.js';
import type { FeedEntry } from '../lib/abr_feed.js';
import type { Manifest } from '../lib/manifest.js';
import { parseSettings } from '../lib/settings.js';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';
import { withMockAgent } from '../test_helpers/mock_agent.js';

const FIXTURES = path.join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'processes_00_download_latest');
const CITY_ALL_ZIP = fs.readFileSync(path.join(FIXTURES, 'city_all.zip'));
// 中身を読まない zip は、すべて同じ小さな zip で代用する
const DUMMY_ZIP = fs.readFileSync(path.join(FIXTURES, 'dummy.zip'));
const CITY_ALL = 'mt_city/mt_city_all.csv.zip';
const ZIP_HOST = 'https://data.address-br.digital.go.jp';

type RawFeed = {
  dataset: { title: string; description: string; distribution: { accessURL: string }[] }[];
};

const loadFeed = (): RawFeed => JSON.parse(fs.readFileSync(path.join(FIXTURES, 'feed.json'), 'utf8')) as RawFeed;

const findDataset = (feed: RawFeed, relPath: string) => {
  const ds = feed.dataset.find((d) => d.distribution.some((x) => x.accessURL === `${ZIP_HOST}/${relPath}`));
  if (!ds) throw new Error(`fixture にない: ${relPath}`);
  return ds;
};

const lastModifiedOf = (feed: RawFeed, relPath: string): string => {
  const m = /最終更新日: (\S+)/.exec(findDataset(feed, relPath).description);
  if (!m) throw new Error(`最終更新日がない: ${relPath}`);
  return new Date(m[1]).toISOString();
};

const zipBody = (relPath: string) => (relPath === CITY_ALL ? CITY_ALL_ZIP : DUMMY_ZIP);

function mockFeed(agent: MockAgent, feed: RawFeed) {
  agent.get('https://dataset.address-br.digital.go.jp')
    .intercept({ path: '/api/feed/dcat-us/1.1.json' })
    .reply(200, JSON.stringify(feed));
}

// 取り直しを待たずに試せるよう、テストでは間隔を 0 にする
feedRetry.delayMs = 0;

// ページングの崩れたフィード: 件数はそのままで、1 件が別の dataset の重複に置き換わる
function brokenFeed(feed: RawFeed, replaced: string): RawFeed {
  const broken = structuredClone(feed);
  const i = broken.dataset.indexOf(findDataset(broken, replaced));
  broken.dataset[i] = structuredClone(broken.dataset[0]);
  return broken;
}

function mockZips(agent: MockAgent, feed: RawFeed, relPaths: string[]) {
  for (const relPath of relPaths) {
    agent.get(ZIP_HOST)
      .intercept({ path: `/${relPath}` })
      .reply(200, zipBody(relPath), { headers: { 'last-modified': new Date(lastModifiedOf(feed, relPath)).toUTCString() } });
  }
}

// キャッシュに、ファイル日時をフィードの最終更新日に合わせた zip を置く
function placeCache(relPath: string, iso: string, body: Buffer | string = zipBody(relPath)) {
  const p = cachedFilePath(relPath);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  const t = new Date(iso);
  fs.utimesSync(p, t, t);
}

const mtimeSeconds = (relPath: string) => Math.floor(fs.statSync(cachedFilePath(relPath)).mtimeMs / 1000);

const readManifest = (): Manifest => JSON.parse(fs.readFileSync(path.join(getCacheDir(), 'manifest.json'), 'utf8')) as Manifest;
const manifestExists = () => fs.existsSync(path.join(getCacheDir(), 'manifest.json'));

// SETTINGS_JSON を設定し、console.log / console.warn を止めて main を実行する。表示した行を返す
async function runMain(lgCodes: string[]): Promise<string[]> {
  const logs: string[] = [];
  const originalEnv = process.env.SETTINGS_JSON;
  const originalLog = console.log;
  const originalWarn = console.warn;
  process.env.SETTINGS_JSON = JSON.stringify({ lgCodes });
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    await main([]);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    if (originalEnv === undefined) {
      delete process.env.SETTINGS_JSON;
    } else {
      process.env.SETTINGS_JSON = originalEnv;
    }
  }
  return logs;
}

const NATIONAL = [
  CITY_ALL,
  'mt_city_pos/mt_city_pos_all.csv.zip',
  'mt_pref/mt_pref_all.csv.zip',
  'mt_pref_pos/mt_pref_pos_all.csv.zip',
];
const prefPaths = (pp: string) => [
  `mt_town/pref/mt_town_pref${pp}.csv.zip`,
  `mt_town_pos/pref/mt_town_pos_pref${pp}.csv.zip`,
  `mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref${pp}.csv.zip`,
  `mt_rsdtdsp_rsdt_pos/pref/mt_rsdtdsp_rsdt_pos_pref${pp}.csv.zip`,
  `mt_rsdtdsp_blk/pref/mt_rsdtdsp_blk_pref${pp}.csv.zip`,
  `mt_rsdtdsp_blk_pos/pref/mt_rsdtdsp_blk_pos_pref${pp}.csv.zip`,
];
const PATHS_131016 = [
  ...NATIONAL,
  ...prefPaths('13'),
  'mt_parcel/city/mt_parcel_city131016.csv.zip',
  'mt_parcel_pos/city/mt_parcel_pos_city131016.csv.zip',
];
const PATHS_452092_131059 = [
  ...NATIONAL,
  ...prefPaths('13'),
  ...prefPaths('45'),
  'mt_parcel/city/mt_parcel_city131059.csv.zip',
  'mt_parcel/city/mt_parcel_city452092.csv.zip',
  'mt_parcel_pos/city/mt_parcel_pos_city452092.csv.zip',
];

await test('キャッシュが空なら全件をダウンロードし、ファイル日時が Last-Modified になる', async () => {
  createTempCacheDir('dl00_empty');
  const feed = loadFeed();
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, PATHS_131016);
    const logs = await runMain(['131016']);
    agent.assertNoPendingInterceptors();
    assert.ok(logs.some((l) => /新規: 12 件 \/ 取り直し: 0 件 \/ 最新: 0 件/.test(l)), logs.join('\n'));
    // 段階の区切りと、TTY でないときの進捗行
    assert.ok(logs.includes('フィードを取得しています'), logs.join('\n'));
    assert.ok(logs.some((l) => /^市区町村マスター\(全国\)を取得しました \(1 件 /.test(l)), logs.join('\n'));
    assert.ok(logs.includes('対象 12 件: 新規 12 / 取り直し 0 / 最新 0 → 11 件をダウンロードします'), logs.join('\n'));
    assert.ok(logs.some((l) => /^11\/11 件 \(100%\)/.test(l)), logs.join('\n'));
    assert.ok(logs.some((l) => /^ダウンロードが終わりました \(11 件 /.test(l)), logs.join('\n'));
  });
  const manifest = readManifest();
  assert.equal(manifest.files.length, PATHS_131016.length);
  for (const f of manifest.files) {
    const expected = lastModifiedOf(feed, f.path);
    assert.equal(f.last_modified, expected, f.path);
    assert.equal(mtimeSeconds(f.path), Date.parse(expected) / 1000, f.path);
  }
  // フィードの生データを保存する
  const saved = JSON.parse(fs.readFileSync(path.join(getCacheDir(), 'feed', 'dcat-us-1.1.json'), 'utf8')) as RawFeed;
  assert.deepEqual(saved, feed);
});

await test('ファイル日時が最終更新日と一致する zip には通信しない', async () => {
  createTempCacheDir('dl00_fresh');
  const feed = loadFeed();
  for (const p of PATHS_131016) placeCache(p, lastModifiedOf(feed, p));
  await withMockAgent(async (agent) => {
    // zip の intercept は置かない(disableNetConnect なので、通信すればエラーになる)
    mockFeed(agent, feed);
    const logs = await runMain(['131016']);
    agent.assertNoPendingInterceptors();
    assert.ok(logs.some((l) => /新規: 0 件 \/ 取り直し: 0 件 \/ 最新: 12 件/.test(l)), logs.join('\n'));
    assert.ok(logs.includes('市区町村マスター(全国)は最新です'), logs.join('\n'));
    assert.ok(logs.includes('対象 12 件: 新規 0 / 取り直し 0 / 最新 12 → 0 件をダウンロードします'), logs.join('\n'));
    assert.ok(!logs.some((l) => /ダウンロードが終わりました/.test(l)), logs.join('\n'));
  });
  const manifest = readManifest();
  assert.deepEqual(manifest.files.map((f) => f.path), [...PATHS_131016].sort());
  for (const f of manifest.files) assert.equal(f.last_modified, lastModifiedOf(feed, f.path));
});

await test('ファイル日時が古い zip は取り直す', async () => {
  createTempCacheDir('dl00_stale');
  const feed = loadFeed();
  const stale = 'mt_town/pref/mt_town_pref13.csv.zip';
  for (const p of PATHS_131016) placeCache(p, lastModifiedOf(feed, p));
  placeCache(stale, '2026-01-01T00:00:00.000Z', 'old');
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, [stale]);
    const logs = await runMain(['131016']);
    agent.assertNoPendingInterceptors();
    assert.ok(logs.some((l) => /新規: 0 件 \/ 取り直し: 1 件 \/ 最新: 11 件/.test(l)), logs.join('\n'));
  });
  assert.deepEqual(fs.readFileSync(cachedFilePath(stale)), DUMMY_ZIP);
  assert.equal(mtimeSeconds(stale), Date.parse(lastModifiedOf(feed, stale)) / 1000);
});

await test('必須の zip がフィードにないとエラーになる', async () => {
  createTempCacheDir('dl00_missing');
  const feed = loadFeed();
  const missing = 'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref13.csv.zip';
  const ds = findDataset(feed, missing);
  feed.dataset = feed.dataset.filter((d) => d !== ds);
  placeCache(CITY_ALL, lastModifiedOf(feed, CITY_ALL));
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    await assert.rejects(runMain(['131016']), (err: Error) => err.message.includes(missing));
    agent.assertNoPendingInterceptors();
  });
  assert.equal(manifestExists(), false);
});

await test('必要な zip の最終更新日が {{description}} だとエラーになる', async () => {
  for (const target of [
    'mt_town_pos/pref/mt_town_pos_pref13.csv.zip',
    'mt_parcel/city/mt_parcel_city131016.csv.zip',
  ]) {
    createTempCacheDir('dl00_nodate');
    const feed = loadFeed();
    placeCache(CITY_ALL, lastModifiedOf(feed, CITY_ALL));
    findDataset(feed, target).description = '{{description}}';
    await withMockAgent(async (agent) => {
      mockFeed(agent, feed);
      await assert.rejects(runMain(['131016']), (err: Error) => err.message.includes(target));
      agent.assertNoPendingInterceptors();
    });
    assert.equal(manifestExists(), false);
  }
});

await test('地番の位置参照拡張がない市区町村は、エラーにならずマニフェストに載らない', async () => {
  createTempCacheDir('dl00_nopos');
  const feed = loadFeed();
  const paths = [...NATIONAL, ...prefPaths('13'), 'mt_parcel/city/mt_parcel_city131059.csv.zip'];
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, paths);
    const logs = await runMain(['131059']);
    // 文京区は、位置参照拡張が無いと分かっている市区町村ではないので、警告する
    assert.deepEqual(logs.filter((l) => /フィードに無い市区町村/.test(l)), [
      '「地番マスター位置参照拡張」がフィードに無い市区町村が 1 件あります: 131059 東京都文京区。フィードが欠けている可能性があります',
    ]);
    agent.assertNoPendingInterceptors();
  });
  const manifest = readManifest();
  assert.deepEqual(
    manifest.files.filter((f) => f.lg_code).map((f) => [f.key, f.lg_code]),
    [['parcel', '131059']],
  );
});

await test('lgCodes ["131016"] では、13 の都道府県単位と 131016 の市区町村単位だけを取る', async () => {
  createTempCacheDir('dl00_131016');
  const feed = loadFeed();
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, PATHS_131016);
    await runMain(['131016']);
    agent.assertNoPendingInterceptors();
  });
  const manifest = readManifest();
  assert.deepEqual(manifest.files.map((f) => [f.key, f.path, f.pref_code, f.lg_code]), [
    ['city', 'mt_city/mt_city_all.csv.zip', undefined, undefined],
    ['city_pos', 'mt_city_pos/mt_city_pos_all.csv.zip', undefined, undefined],
    ['parcel', 'mt_parcel/city/mt_parcel_city131016.csv.zip', undefined, '131016'],
    ['parcel_pos', 'mt_parcel_pos/city/mt_parcel_pos_city131016.csv.zip', undefined, '131016'],
    ['pref', 'mt_pref/mt_pref_all.csv.zip', undefined, undefined],
    ['pref_pos', 'mt_pref_pos/mt_pref_pos_all.csv.zip', undefined, undefined],
    ['blk', 'mt_rsdtdsp_blk/pref/mt_rsdtdsp_blk_pref13.csv.zip', '13', undefined],
    ['blk_pos', 'mt_rsdtdsp_blk_pos/pref/mt_rsdtdsp_blk_pos_pref13.csv.zip', '13', undefined],
    ['rsdt', 'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref13.csv.zip', '13', undefined],
    ['rsdt_pos', 'mt_rsdtdsp_rsdt_pos/pref/mt_rsdtdsp_rsdt_pos_pref13.csv.zip', '13', undefined],
    ['town', 'mt_town/pref/mt_town_pref13.csv.zip', '13', undefined],
    ['town_pos', 'mt_town_pos/pref/mt_town_pos_pref13.csv.zip', '13', undefined],
  ]);
  assert.deepEqual(manifest.lg_codes, ['131016']);
  assert.equal(manifest.files.find((f) => f.key === 'town')?.title, '東京都 町字マスター');
});

await test('lgCodes ["452092|131059"] では、45 と 13 の両方の都道府県単位を取る', async () => {
  createTempCacheDir('dl00_multi');
  const feed = loadFeed();
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, PATHS_452092_131059);
    await runMain(['452092|131059']);
    agent.assertNoPendingInterceptors();
  });
  const manifest = readManifest();
  assert.deepEqual(manifest.files.map((f) => f.path), [...PATHS_452092_131059].sort());
  assert.deepEqual(manifest.lg_codes, ['452092|131059']);
});

await test('lgCodes ["^4520"] では、市区町村マスターの行から 45 の都道府県単位を取る', async () => {
  // `${PP}000` の判定では 45 は選ばれない。市区町村マスターに 452092 の行があるので選ばれる
  createTempCacheDir('dl00_city');
  const feed = loadFeed();
  const paths = [
    ...NATIONAL,
    ...prefPaths('45'),
    'mt_parcel/city/mt_parcel_city452092.csv.zip',
    'mt_parcel_pos/city/mt_parcel_pos_city452092.csv.zip',
  ];
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, paths);
    await runMain(['^4520']);
    agent.assertNoPendingInterceptors();
  });
  assert.deepEqual(readManifest().files.map((f) => f.path), [...paths].sort());
});

await test('同じ入力からは、feed_fetched_at を除いて同じマニフェストになる', async () => {
  const results: Omit<Manifest, 'feed_fetched_at'>[] = [];
  for (const name of ['dl00_det1', 'dl00_det2']) {
    createTempCacheDir(name);
    const feed = loadFeed();
    await withMockAgent(async (agent) => {
      mockFeed(agent, feed);
      mockZips(agent, feed, PATHS_452092_131059);
      await runMain(['452092|131059']);
      agent.assertNoPendingInterceptors();
    });
    const { feed_fetched_at, ...rest } = readManifest();
    assert.equal(new Date(feed_fetched_at).toISOString(), feed_fetched_at);
    results.push(rest);
  }
  assert.deepEqual(results[0], results[1]);
});

await test('必要な zip の URL のホストが data.address-br.digital.go.jp でなければエラーになる', async () => {
  createTempCacheDir('dl00_host');
  const feed = loadFeed();
  const target = 'mt_town/pref/mt_town_pref13.csv.zip';
  placeCache(CITY_ALL, lastModifiedOf(feed, CITY_ALL));
  const dist = findDataset(feed, target).distribution.find((d) => d.accessURL.endsWith('.csv.zip'))!;
  dist.accessURL = `https://gov-csv-export-public.s3.ap-northeast-1.amazonaws.com/${target}`;
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    await assert.rejects(runMain(['131016']), (err: Error) => err.message.includes(target) && err.message.includes('gov-csv-export-public'));
    agent.assertNoPendingInterceptors();
  });
  assert.equal(manifestExists(), false);
});

await test('ダウンロードの 1 件が 500 で失敗しても、ほかは保存され、失敗した zip の正式な名前のファイルは残らない', async () => {
  createTempCacheDir('dl00_500');
  // 前回の実行のマニフェスト。失敗した実行のあとに残ってはいけない
  fs.writeFileSync(path.join(getCacheDir(), 'manifest.json'), '{}');
  const feed = loadFeed();
  const failing = 'mt_town_pos/pref/mt_town_pos_pref13.csv.zip';
  const others = PATHS_131016.filter((p) => p !== failing);
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    mockZips(agent, feed, others);
    // fetchWithRetry は 500 を 3 回まで試す(間に 1 秒と 2 秒待つ)
    agent.get(ZIP_HOST).intercept({ path: `/${failing}` }).reply(500, 'error').times(3);
    await assert.rejects(runMain(['131016']), (err: Error) => err.message.includes(failing));
    agent.assertNoPendingInterceptors();
  });
  for (const p of others) {
    assert.equal(mtimeSeconds(p), Date.parse(lastModifiedOf(feed, p)) / 1000, p);
  }
  const dir = path.dirname(cachedFilePath(failing));
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
  assert.equal(manifestExists(), false);
});

// --- selectRequiredFiles(純粋関数)

const LM = '2026-12-17T00:00:00.000Z';
function fullFeed(): Map<string, FeedEntry> {
  const feed = new Map<string, FeedEntry>();
  const add = (p: string) => feed.set(p, { path: p, url: `${ZIP_HOST}/${p}`, title: p, lastModified: LM });
  for (const s of ABR_SOURCES) {
    if (s.unit === 'national') add(s.pathTemplate);
  }
  for (let i = 1; i <= 47; i++) {
    const prefCode = String(i).padStart(2, '0');
    for (const key of ['town', 'town_pos', 'rsdt', 'rsdt_pos', 'blk', 'blk_pos'] as const) add(sourcePath(key, { prefCode }));
  }
  add(sourcePath('parcel', { lgCode: '131016' }));
  add(sourcePath('parcel_pos', { lgCode: '131016' }));
  add(sourcePath('parcel', { lgCode: '452092' }));
  return feed;
}

await test('selectRequiredFiles は lgCodes が空なら 47 都道府県とすべての市区町村単位を選ぶ', () => {
  const files = selectRequiredFiles(fullFeed(), parseSettings({}), new Set());
  assert.equal(files.length, 4 + 47 * 6 + 3);
  assert.equal(files.filter((f) => f.pref_code === '47').length, 6);
});

await test('selectRequiredFiles は `${PP}000` の判定と市区町村マスターの都道府県の和集合を選ぶ', () => {
  const settings = parseSettings({ lgCodes: ['^4520'] });
  const without = selectRequiredFiles(fullFeed(), settings, new Set());
  assert.deepEqual(without.filter((f) => f.pref_code).map((f) => f.pref_code), []);
  const withCity = selectRequiredFiles(fullFeed(), settings, new Set(['45']));
  assert.deepEqual(withCity.filter((f) => f.pref_code).map((f) => f.pref_code), ['45', '45', '45', '45', '45', '45']);
  assert.deepEqual(withCity.filter((f) => f.lg_code).map((f) => f.lg_code), ['452092']);
});

await test('フィードの identifier が重複する回は取り直し、欠けていないフィードでマニフェストを作る', async () => {
  createTempCacheDir('dl00_feed_dup_retry');
  const feed = loadFeed();
  const parcel = 'mt_parcel/city/mt_parcel_city131016.csv.zip';
  await withMockAgent(async (agent) => {
    agent.get('https://dataset.address-br.digital.go.jp')
      .intercept({ path: '/api/feed/dcat-us/1.1.json' })
      .reply(200, JSON.stringify(brokenFeed(feed, parcel)));
    mockFeed(agent, feed);
    mockZips(agent, feed, PATHS_131016);
    const logs = await runMain(['131016']);
    agent.assertNoPendingInterceptors();
    assert.ok(logs.some((l) => /identifier が重複/.test(l) && /取り直します/.test(l)), logs.join('\n'));
  });
  assert.ok(readManifest().files.some((f) => f.path === parcel));
});

await test('フィードの本文が途中で切れていたら取り直す', async () => {
  createTempCacheDir('dl00_feed_truncated');
  const feed = loadFeed();
  const text = JSON.stringify(feed);
  await withMockAgent(async (agent) => {
    agent.get('https://dataset.address-br.digital.go.jp')
      .intercept({ path: '/api/feed/dcat-us/1.1.json' })
      .reply(200, `${text.slice(0, text.length / 2)}Request failed with status code 500`);
    mockFeed(agent, feed);
    mockZips(agent, feed, PATHS_131016);
    const logs = await runMain(['131016']);
    agent.assertNoPendingInterceptors();
    assert.ok(logs.some((l) => /JSON/.test(l) && /取り直します/.test(l)), logs.join('\n'));
  });
  assert.equal(readManifest().files.length, PATHS_131016.length);
});

await test('取り直してもフィードが欠けたままならエラーになり、マニフェストは作らない', async () => {
  createTempCacheDir('dl00_feed_dup_fail');
  const broken = brokenFeed(loadFeed(), 'mt_parcel/city/mt_parcel_city131016.csv.zip');
  await withMockAgent(async (agent) => {
    for (let i = 0; i < feedRetry.attempts; i++) mockFeed(agent, broken);
    await assert.rejects(runMain(['131016']), (err: Error) => /identifier が重複/.test(err.message) && err.message.includes(`${feedRetry.attempts} 回`));
    agent.assertNoPendingInterceptors();
  });
  assert.equal(manifestExists(), false);
});

await test('必要な zip の URL が https でなければエラーになる', async () => {
  createTempCacheDir('dl00_scheme');
  const feed = loadFeed();
  const target = 'mt_town/pref/mt_town_pref13.csv.zip';
  placeCache(CITY_ALL, lastModifiedOf(feed, CITY_ALL));
  const dist = findDataset(feed, target).distribution.find((d) => d.accessURL.endsWith('.csv.zip'))!;
  dist.accessURL = `http://data.address-br.digital.go.jp/${target}`;
  await withMockAgent(async (agent) => {
    mockFeed(agent, feed);
    await assert.rejects(runMain(['131016']), (err: Error) => err.message.includes(target) && err.message.includes('http:'));
    agent.assertNoPendingInterceptors();
  });
  assert.equal(manifestExists(), false);
});
