import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { cachedFilePath, downloadToCache, getCacheDir, isCacheFresh } from './abr_cache.js';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';
import { withMockAgent } from '../test_helpers/mock_agent.js';

const URL_CITY = 'https://data.address-br.digital.go.jp/mt_city/mt_city_all.csv.zip';
const REL = 'mt_city/mt_city_all.csv.zip';
const LM = 'Thu, 17 Dec 2026 01:29:32 GMT';
const LM_ISO = '2026-12-17T01:29:32.000Z';

async function withCapturedWarnings(fn: () => Promise<void>): Promise<string[]> {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return warnings;
}

function mockCity(agent: import('undici').MockAgent, status: number, headers: Record<string, string> = {}) {
  agent.get('https://data.address-br.digital.go.jp')
    .intercept({ path: '/mt_city/mt_city_all.csv.zip' })
    .reply(status, Buffer.from('zip'), { headers });
}

await test('getCacheDir は CACHE_DIR を使い、cachedFilePath は files/ の下を指す', () => {
  const dir = createTempCacheDir('abr_cache_path');
  assert.equal(getCacheDir(), dir);
  assert.equal(cachedFilePath(REL), path.join(dir, 'files', REL));
});

await test('ダウンロードした zip のファイル日時が Last-Modified になる', async () => {
  createTempCacheDir('abr_cache');
  await withMockAgent(async (agent) => {
    mockCity(agent, 200, { 'last-modified': LM });
    const r = await downloadToCache(URL_CITY, REL, LM_ISO);
    assert.equal(r.lastModified, LM_ISO);
    const st = fs.statSync(cachedFilePath(REL));
    assert.equal(Math.floor(st.mtimeMs / 1000), Date.parse('2026-12-17T01:29:32Z') / 1000);
    assert.equal(fs.readFileSync(cachedFilePath(REL), 'utf8'), 'zip');
    assert.deepEqual(fs.readdirSync(path.dirname(cachedFilePath(REL))), ['mt_city_all.csv.zip']);
  });
});

await test('Last-Modified がないときはフィードの日付を使い、警告する', async () => {
  createTempCacheDir('abr_cache_nolm');
  await withMockAgent(async (agent) => {
    mockCity(agent, 200);
    const warnings = await withCapturedWarnings(async () => {
      const r = await downloadToCache(URL_CITY, REL, LM_ISO);
      assert.equal(r.lastModified, LM_ISO);
    });
    assert.equal(warnings.length, 1);
    const st = fs.statSync(cachedFilePath(REL));
    assert.equal(Math.floor(st.mtimeMs / 1000), Date.parse(LM_ISO) / 1000);
  });
});

await test('Last-Modified がフィードと違うときは、受け取った値を返し警告する', async () => {
  createTempCacheDir('abr_cache_diff');
  await withMockAgent(async (agent) => {
    mockCity(agent, 200, { 'last-modified': LM });
    const warnings = await withCapturedWarnings(async () => {
      const r = await downloadToCache(URL_CITY, REL, '2026-12-16T00:00:00.000Z');
      assert.equal(r.lastModified, LM_ISO);
    });
    assert.equal(warnings.length, 1);
    const st = fs.statSync(cachedFilePath(REL));
    assert.equal(Math.floor(st.mtimeMs / 1000), Date.parse(LM_ISO) / 1000);
  });
});

await test('onBytes に受け取ったバイト数を知らせ、warn を渡すと警告はそちらに出る', async () => {
  createTempCacheDir('abr_cache_options');
  await withMockAgent(async (agent) => {
    mockCity(agent, 200, { 'last-modified': LM });
    let bytes = 0;
    const warned: string[] = [];
    const warnings = await withCapturedWarnings(async () => {
      await downloadToCache(URL_CITY, REL, '2026-12-16T00:00:00.000Z', {
        onBytes: (n) => { bytes += n; },
        warn: (m) => { warned.push(m); },
      });
    });
    assert.equal(bytes, 'zip'.length);
    assert.equal(warned.length, 1);
    assert.deepEqual(warnings, []);
  });
});

await test('HTTP 404 ではエラーになり、正式な名前のファイルも一時ファイルも残らない', async () => {
  createTempCacheDir('abr_cache_404');
  await withMockAgent(async (agent) => {
    mockCity(agent, 404);
    await assert.rejects(downloadToCache(URL_CITY, REL, LM_ISO));
    const dir = path.dirname(cachedFilePath(REL));
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
  });
});

await test('isCacheFresh は mtime を秒単位で比べる', async () => {
  createTempCacheDir('abr_cache_fresh');
  assert.equal(await isCacheFresh(REL, LM), false);
  const p = cachedFilePath(REL);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'zip');
  const t = new Date(LM_ISO);
  fs.utimesSync(p, t, t);
  assert.equal(await isCacheFresh(REL, LM), true);
  assert.equal(await isCacheFresh(REL, LM_ISO), true);
  const t2 = new Date(Date.parse(LM_ISO) + 1000);
  fs.utimesSync(p, t2, t2);
  assert.equal(await isCacheFresh(REL, LM), false);
});
