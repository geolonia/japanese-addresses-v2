import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';
import main from './02_make_machi_aza.js';
import { MachiAzaApi } from '../data.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';
import { writeTestJaJson } from '../test_helpers/build_meta.js';

await test.describe('with filter for 452092 (宮崎県えびの市)', async () => {
  let cacheDir: string;
  test.before(() => {
    cacheDir = setupFixtureCache('processes_02_make_machi_aza');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['452092'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it generates the API', async () => {
    await fs.rm('./out/api_miyazaki_ebino', { recursive: true, force: true });
    writeTestJaJson('./out/api_miyazaki_ebino', cacheDir, 1797656461);
    await main(['', '', './out/api_miyazaki_ebino']);

    const e = JSON.parse(await fs.readFile('./out/api_miyazaki_ebino/ja/宮崎県/えびの市.json', 'utf-8')) as MachiAzaApi;
    const eData = e.data;
    // ABRの町字マスターが大字レベルに統一され、小字レコードは配信対象から除外された
    // (2026-05時点でえびの市は176件→30件)。
    // fixture は固定なので完全一致で検証する (重複や不要レコードの混入も検出できる)。
    assert.equal(eData.length, 30);
    assert.equal(eData.find((city) => city.machiaza_id === '0001000')?.oaza_cho, '大字池島');
  });

  await test('2 ワーカーでも同じ JSON と町字の合計を出す', async (t) => {
    // 期待値はこのテストの中で 1 ワーカーで作る(ほかのテストの出力に頼らず、単独でも動くように)
    const expectedDir = './out/api_miyazaki_ebino_w1';
    const outDir = './out/api_miyazaki_ebino_w2';
    await fs.rm(expectedDir, { recursive: true, force: true });
    await fs.rm(outDir, { recursive: true, force: true });
    writeTestJaJson(expectedDir, cacheDir, 1797656461);
    writeTestJaJson(outDir, cacheDir, 1797656461);
    const log = t.mock.method(console, 'log', () => {});
    try {
      process.env.ABR_WORKERS = '1';
      await main(['', '', expectedDir]);
      log.mock.resetCalls();
      process.env.ABR_WORKERS = '2';
      await main(['', '', outDir]);
    } finally {
      delete process.env.ABR_WORKERS;
      log.mock.restore();
    }
    const lines = log.mock.calls.map((c) => String(c.arguments[0]));
    assert(lines.some((l) => l.startsWith('町字を出力しました (30 町字 / ')), lines.join('\n'));
    const expected = await fs.readFile(`${expectedDir}/ja/宮崎県/えびの市.json`);
    const actual = await fs.readFile(`${outDir}/ja/宮崎県/えびの市.json`);
    assert(actual.equals(expected));
  });

  await test('市区町村 JSON の meta が ja.json の updated と built と一致する', async () => {
    const outDir = './out/api_miyazaki_ebino_meta';
    await fs.rm(outDir, { recursive: true, force: true });
    writeTestJaJson(outDir, cacheDir, 1797656461);
    await main(['', '', outDir]);
    const e = JSON.parse(await fs.readFile(`${outDir}/ja/宮崎県/えびの市.json`, 'utf-8')) as MachiAzaApi;
    assert.deepEqual(e.meta, { updated: 1797656461, built: '2026-12-19T05:01:01.000Z' });
  });

  await test('ja.json がないとエラーになる', async () => {
    const outDir = './out/api_miyazaki_ebino_no_ja';
    await fs.rm(outDir, { recursive: true, force: true });
    await assert.rejects(main(['', '', outDir]), /01 を先に実行して/);
  });

  await test('ja.json の digest がマニフェストと違うとエラーになる', async () => {
    const outDir = './out/api_miyazaki_ebino_bad_digest';
    await fs.rm(outDir, { recursive: true, force: true });
    writeTestJaJson(outDir, cacheDir, 1797656461);
    const jaPath = `${outDir}/ja.json`;
    const ja = JSON.parse(await fs.readFile(jaPath, 'utf-8')) as { meta: { source: { digest: string } } };
    ja.meta.source.digest = 'f'.repeat(64);
    await fs.writeFile(jaPath, JSON.stringify(ja));
    await assert.rejects(main(['', '', outDir]), /01 からやり直して/);
  });
});
