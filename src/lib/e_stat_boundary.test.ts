import assert from 'node:assert';
import test from 'node:test';

import { EStatBoundary, EStatArea, eStatAdminCode, findEStatKeyCode, loadEStatAdminCodes, loadEStatBoundary } from './e_stat_boundary.js';
import { withMockAgent } from '../test_helpers/mock_agent.js';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';

const ring = (x: number, y: number, size: number): [number, number][] => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
];

const area = (
  KEY_CODE: string,
  S_NAME: string,
  rings: [number, number][][],
  HCODE = '8101',
): EStatArea => ({
  type: 'Feature',
  properties: { KEY_CODE, S_NAME, HCODE },
  geometry: { type: 'Polygon', coordinates: rings },
});

const boundary = (...features: EStatArea[]): EStatBoundary => ({ type: 'FeatureCollection', features });

await test.describe('findEStatKeyCode', async () => {
  await test('点を含む区域の KEY_CODE を返す', () => {
    const b = boundary(area('131060230', '上野公園', [ring(0, 0, 1)]), area('131060290', '谷中', [ring(1, 0, 1)]));
    assert.strictEqual(findEStatKeyCode(b, [1.5, 0.5]), '131060290');
  });

  await test('穴の中の点は、その区域に入らない', () => {
    const b = boundary(area('131060001', '外側', [ring(0, 0, 3), ring(1, 1, 1)]), area('131060002', '内側', [ring(1, 1, 1)]));
    assert.strictEqual(findEStatKeyCode(b, [1.5, 1.5]), '131060002');
  });

  await test('飛び地のように同じ KEY_CODE の Polygon が複数あっても、どれに入っても同じ値', () => {
    const b = boundary(area('131060009', '本体', [ring(0, 0, 1)]), area('131060009', '本体', [ring(5, 5, 1)]));
    assert.strictEqual(findEStatKeyCode(b, [5.5, 5.5]), '131060009');
  });

  await test('水面調査区は対象にしない', () => {
    const b = boundary(area('131060999', '水面調査区', [ring(0, 0, 1)], '8154'));
    assert.strictEqual(findEStatKeyCode(b, [0.5, 0.5]), undefined);
  });

  await test('小地域のコードが無い区域（KEY_CODE が都道府県か市区町村だけ）は対象にしない', () => {
    const b = boundary(area('13', '', [ring(0, 0, 1)]), area('13421', '', [ring(2, 0, 1)]));
    assert.strictEqual(findEStatKeyCode(b, [0.5, 0.5]), undefined);
    assert.strictEqual(findEStatKeyCode(b, [2.5, 0.5]), undefined);
  });

  await test('名前が空でも、小地域のコードがあれば対象にする（例: 神津島村の全域が 1 区域）', () => {
    const b = boundary(area('13364001001', '', [ring(0, 0, 1)]));
    assert.strictEqual(findEStatKeyCode(b, [0.5, 0.5]), '13364001001');
  });

  await test('どの区域にも入らなければ undefined', () => {
    assert.strictEqual(findEStatKeyCode(boundary(area('131060001', 'a', [ring(0, 0, 1)])), [3, 3]), undefined);
  });
});

await test.describe('eStatAdminCode', async () => {
  await test('6 桁の全国地方公共団体コードから、検査数字を除いた 5 桁を返す', () => {
    assert.strictEqual(eStatAdminCode(131067), '13106');
    assert.strictEqual(eStatAdminCode(11002), '01100');
  });
});

await test.describe('loadEStatBoundary', async () => {
  const origin = 'https://cdn.example.com';
  test.before(() => {
    process.env.E_STAT_BOUNDARY_BASE_URL = `${origin}/e-stat-boundary-2020`;
  });
  test.after(() => {
    delete process.env.E_STAT_BOUNDARY_BASE_URL;
  });

  await test('市区町村コードのファイルを取得し、2 回目はキャッシュから読む', async () => {
    createTempCacheDir('e_stat_boundary');
    const b = boundary(area('131060230', '上野公園', [ring(0, 0, 1)]));
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/13/13106.json', method: 'GET' })
        .reply(200, JSON.stringify(b))
        .times(1);
      assert.deepStrictEqual(await loadEStatBoundary('13106'), b);
      // モックは 1 回だけ応答する。2 回目に通信すると、ここで失敗する
      assert.deepStrictEqual(await loadEStatBoundary('13106'), b);
    });
  });

  await test('取得元を変えたら、前の取得元のキャッシュは使わない', async () => {
    createTempCacheDir('e_stat_boundary_source');
    const a = boundary(area('131060230', '上野公園', [ring(0, 0, 1)]));
    const b = boundary(area('131060290', '谷中', [ring(0, 0, 1)]));
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/13/13106.json', method: 'GET' })
        .reply(200, JSON.stringify(a));
      mockAgent.get('https://other.example.com')
        .intercept({ path: '/boundary/13/13106.json', method: 'GET' })
        .reply(200, JSON.stringify(b));
      assert.deepStrictEqual(await loadEStatBoundary('13106'), a);
      process.env.E_STAT_BOUNDARY_BASE_URL = 'https://other.example.com/boundary';
      try {
        assert.deepStrictEqual(await loadEStatBoundary('13106'), b);
      } finally {
        process.env.E_STAT_BOUNDARY_BASE_URL = `${origin}/e-stat-boundary-2020`;
      }
    });
  });

  await test('取得に失敗したら例外にする（黙ってキーの無いデータを作らない）', async () => {
    createTempCacheDir('e_stat_boundary_403');
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/13/13101.json', method: 'GET' })
        .reply(403, 'Forbidden');
      await assert.rejects(loadEStatBoundary('13101'), /HTTP 403/);
    });
  });
});

await test.describe('loadEStatAdminCodes', async () => {
  const origin = 'https://cdn.example.com';
  test.before(() => {
    process.env.E_STAT_BOUNDARY_BASE_URL = `${origin}/e-stat-boundary-2020`;
  });
  test.after(() => {
    delete process.env.E_STAT_BOUNDARY_BASE_URL;
  });

  await test('index.json の市区町村コードを Set で返す', async () => {
    createTempCacheDir('e_stat_index');
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' })
        .reply(200, JSON.stringify({ admins: ['13101', '13106'] }));
      assert.deepStrictEqual(await loadEStatAdminCodes(), new Set(['13101', '13106']));
    });
  });

  await test('index.json が取れなければ例外にする', async () => {
    createTempCacheDir('e_stat_index_403');
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' })
        .reply(403, 'Forbidden');
      await assert.rejects(loadEStatAdminCodes(), /HTTP 403/);
    });
  });

  await test('index.json の形が違えば例外にする', async () => {
    createTempCacheDir('e_stat_index_shape');
    await withMockAgent(async (mockAgent) => {
      mockAgent.get(origin)
        .intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' })
        .reply(200, JSON.stringify(['13101']));
      await assert.rejects(loadEStatAdminCodes(), /index\.json/);
    });
  });
});
