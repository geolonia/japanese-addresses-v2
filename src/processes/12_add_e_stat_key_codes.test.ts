import assert from 'node:assert';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import main from './12_add_e_stat_key_codes.js';
import { MachiAzaApi, PrefectureApi } from '../data.js';
import { EStatBoundary } from '../lib/e_stat_boundary.js';
import { withMockAgent } from '../test_helpers/mock_agent.js';
import { createTempCacheDir } from '../test_helpers/fixture_cache.js';

const origin = 'https://cdn.example.com';

const square = (x: number, y: number, size: number): [number, number][][] => [[
  [x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y],
]];

const taitoBoundary: EStatBoundary = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { KEY_CODE: '131060230', S_NAME: '上野公園', HCODE: '8101' }, geometry: { type: 'Polygon', coordinates: square(139.76, 35.71, 0.01) } },
    { type: 'Feature', properties: { KEY_CODE: '131060290', S_NAME: '谷中', HCODE: '8101' }, geometry: { type: 'Polygon', coordinates: square(139.76, 35.72, 0.01) } },
  ],
};

const city = (code: number, name: string) => ({ code, city: name, city_k: '', city_r: '', point: [0, 0] as [number, number] });

const jaJson: PrefectureApi = {
  meta: { updated: 0 },
  data: [
    {
      code: 130001, pref: '東京都', pref_k: '', pref_r: '', point: [0, 0],
      cities: [city(131067, '台東区'), city(131016, '千代田区')],
    },
  ],
};

const taito: MachiAzaApi = {
  meta: { updated: 0 },
  data: [
    // 代表点が上野公園の区域に入る。ほかの項目（csv_ranges など）は残ること
    { machiaza_id: '0001000', oaza_cho: '上野公園', point: [139.765, 35.715], csv_ranges: { '住居表示': { start: 1, length: 2 } } },
    // 代表点が谷中の区域に入る
    { machiaza_id: '0002001', oaza_cho: '谷中', chome: '一丁目', chome_n: 1, point: [139.765, 35.725] },
    // 代表点が無い
    { machiaza_id: '0003000', oaza_cho: '代表点なし' },
    // 代表点がどの区域にも入らない
    { machiaza_id: '0004000', oaza_cho: '区域の外', point: [139.0, 35.0] },
    // 代表点は上野公園の区域にあるが、同じ名前の谷中の区域がある
    { machiaza_id: '0005000', oaza_cho: '谷中', point: [139.765, 35.715] },
    // 代表点は無いが、同じ名前の上野公園の区域がある
    { machiaza_id: '0006000', oaza_cho: '上野公園' },
  ],
};

const chiyoda: MachiAzaApi = {
  meta: { updated: 0 },
  data: [{ machiaza_id: '0001000', oaza_cho: '丸の内', point: [139.76, 35.68] }],
};

await test.describe('12_add_e_stat_key_codes', async () => {
  test.before(() => {
    process.env.E_STAT_BOUNDARY_BASE_URL = `${origin}/e-stat-boundary-2020`;
  });
  test.after(() => {
    delete process.env.E_STAT_BOUNDARY_BASE_URL;
  });

  await test('同じ名前の区域、無ければ代表点を含む区域の KEY_CODE を e_stat_key_code に入れ、index.json に無い市区町村はそのままにする', async () => {
    createTempCacheDir('12_add_e_stat_key_codes');
    const apiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'japanese-addresses-12-'));
    try {
      await fs.mkdir(path.join(apiDir, 'ja', '東京都'), { recursive: true });
      await fs.writeFile(path.join(apiDir, 'ja.json'), JSON.stringify(jaJson));
      await fs.writeFile(path.join(apiDir, 'ja', '東京都', '台東区.json'), JSON.stringify(taito));
      await fs.writeFile(path.join(apiDir, 'ja', '東京都', '千代田区.json'), JSON.stringify(chiyoda));

      await withMockAgent(async (mockAgent) => {
        const pool = mockAgent.get(origin);
        // 千代田区 (13101) は一覧に無いので取りに行かない（行けばモックが無く失敗する）
        pool.intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' }).reply(200, JSON.stringify({ admins: ['13106'] }));
        pool.intercept({ path: '/e-stat-boundary-2020/13/13106.json', method: 'GET' }).reply(200, JSON.stringify(taitoBoundary));
        await main(['', '', apiDir]);
      });

      const out = JSON.parse(await fs.readFile(path.join(apiDir, 'ja', '東京都', '台東区.json'), 'utf8')) as MachiAzaApi;
      assert.deepStrictEqual(out.data.map((ma) => ma.e_stat_key_code), ['131060230', '131060290', undefined, undefined, '131060290', '131060230']);
      assert.deepStrictEqual(out.data[0].csv_ranges, taito.data[0].csv_ranges);
      assert.ok(!('e_stat_key_code' in out.data[2]), '代表点が無く、同じ名前の区域も無い町字には項目ごと付けない');

      const chiyodaOut = await fs.readFile(path.join(apiDir, 'ja', '東京都', '千代田区.json'), 'utf8');
      assert.strictEqual(chiyodaOut, JSON.stringify(chiyoda), 'ファイルの無い市区町村は書き換えない');
    } finally {
      await fs.rm(apiDir, { recursive: true, force: true });
    }
  });

  await test('index.json に無い市区町村でも、前回の値は消す', async () => {
    createTempCacheDir('12_add_e_stat_key_codes_unlisted');
    const apiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'japanese-addresses-12-'));
    try {
      await fs.mkdir(path.join(apiDir, 'ja', '東京都'), { recursive: true });
      await fs.writeFile(path.join(apiDir, 'ja.json'), JSON.stringify({ ...jaJson, data: [{ ...jaJson.data[0], cities: [city(131016, '千代田区')] }] }));
      const stale: MachiAzaApi = { meta: { updated: 0 }, data: [{ machiaza_id: '0001000', oaza_cho: '丸の内', point: [139.76, 35.68], e_stat_key_code: '131010010' }] };
      await fs.writeFile(path.join(apiDir, 'ja', '東京都', '千代田区.json'), JSON.stringify(stale));

      await withMockAgent(async (mockAgent) => {
        mockAgent.get(origin).intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' }).reply(200, JSON.stringify({ admins: ['13106'] }));
        await main(['', '', apiDir]);
      });

      const out = JSON.parse(await fs.readFile(path.join(apiDir, 'ja', '東京都', '千代田区.json'), 'utf8')) as MachiAzaApi;
      assert.ok(!('e_stat_key_code' in out.data[0]));
    } finally {
      await fs.rm(apiDir, { recursive: true, force: true });
    }
  });

  await test('2 回実行しても結果は同じ（前回の値を引きずらない）', async () => {
    createTempCacheDir('12_add_e_stat_key_codes_rerun');
    const apiDir = await fs.mkdtemp(path.join(os.tmpdir(), 'japanese-addresses-12-'));
    try {
      await fs.mkdir(path.join(apiDir, 'ja', '東京都'), { recursive: true });
      await fs.writeFile(path.join(apiDir, 'ja.json'), JSON.stringify({ ...jaJson, data: [{ ...jaJson.data[0], cities: [city(131067, '台東区')] }] }));
      // 前回の実行で付いた古い値が残っている
      const stale: MachiAzaApi = { meta: { updated: 0 }, data: [{ machiaza_id: '0004000', oaza_cho: '区域の外', point: [139.0, 35.0], e_stat_key_code: '999' }] };
      await fs.writeFile(path.join(apiDir, 'ja', '東京都', '台東区.json'), JSON.stringify(stale));

      await withMockAgent(async (mockAgent) => {
        const pool = mockAgent.get(origin);
        pool.intercept({ path: '/e-stat-boundary-2020/index.json', method: 'GET' }).reply(200, JSON.stringify({ admins: ['13106'] }));
        pool.intercept({ path: '/e-stat-boundary-2020/13/13106.json', method: 'GET' }).reply(200, JSON.stringify(taitoBoundary));
        await main(['', '', apiDir]);
      });

      const out = JSON.parse(await fs.readFile(path.join(apiDir, 'ja', '東京都', '台東区.json'), 'utf8')) as MachiAzaApi;
      assert.strictEqual(out.data[0].e_stat_key_code, undefined);
    } finally {
      await fs.rm(apiDir, { recursive: true, force: true });
    }
  });
});
