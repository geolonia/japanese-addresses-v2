import assert from 'node:assert';
import test from 'node:test';

import fs from 'node:fs/promises';

import mainPrefCity from './01_make_prefecture_city.js';
import mainMachiAza from './02_make_machi_aza.js';
import mainRsdt from './03_make_rsdt.js';

import main from './11_fix_rsdt_flags.js';
import mainRefreshRanges, { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { machiAzaName, MachiAzaApi } from '../data.js';
import { setupFixtureCache } from '../test_helpers/fixture_cache.js';

await test.describe('with filter for 132276 (東京都羽村市)', async () => {
  test.before(() => {
    setupFixtureCache('processes_11_fix_rsdt_flags');
    process.env.SETTINGS_JSON = JSON.stringify({ lgCodes: ['132276'] });
  });

  test.after(() => {
    delete process.env.SETTINGS_JSON;
  });

  await test('it leaves an already-correct rsdt flag untouched and preserves real-data towns (神明台一丁目 / 双葉町一丁目)', async (t) => {
    const outDir = './out/api_hamura';
    await fs.rm(outDir, { recursive: true, force: true });
    await mainPrefCity(['', '', outDir]);
    await mainMachiAza(['', '', outDir]);
    await mainRsdt(['', '', outDir]);
    // 10 (csv_ranges 付与) を先に実行しておき、11 がその後の JSON 書き戻しで
    // csv_ranges を失っていないことも合わせて検証する。
    await mainRefreshRanges(['', '', outDir]);

    const jsonPath = `${outDir}/ja/東京都/羽村市.json`;

    const beforeApi = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as MachiAzaApi;
    const beforeShimmeidai1 = beforeApi.data.find((ma) => ma.machiaza_id === '0004001');
    assert(beforeShimmeidai1, '神明台一丁目 (0004001) がフィクスチャに存在しない');
    // 神明台一丁目は町字マスター(main)側の rsdt_addr_flg=0 に対し、位置参照拡張
    // (pos)側は rsdt_addr_flg=1 で食い違っている。かつては mergeDataLeftJoin の
    // json_patch(main, pos) がpos側の値でmain側を無条件上書きしていたため、
    // 02_make_machi_aza の時点で誤って rsdt が立ち、11_fix_rsdt_flags が
    // それを実データ(-住居表示.txt)の有無から事後補正していた。
    // 02_make_machi_aza.ts 側の修正(posStreamからrsdt_addr_flgを除去してから
    // JOINする)により、この上書きは発生しなくなり、02の出力時点で既に
    // 正しい rsdt: undefined になる。そのため11_fix_rsdt_flagsによる補正は
    // 発生しない(このフィクスチャ内には他にPOS上書きに依存しない
    // set_1/remove の実例は存在しない。純粋な補正ロジック自体の
    // set_1/remove 挙動は 11_rsdt_flags.test.ts の単体テストで別途検証済み)。
    assert.strictEqual(beforeShimmeidai1.rsdt, undefined, '02_make_machi_aza の修正により、補正前から既に rsdt: undefined(正しい状態)のはず');

    // 双葉町一丁目 (machiaza_id 0002001) は町字マスター・位置参照拡張の両方が
    // rsdt_addr_flg=1 で一致し、実際に -住居表示.txt にデータが存在する町字。
    // 町字名でエントリを引き当てる検索は、同名の町字が市区町村内に複数存在
    // するケースでは誤ったエントリに一致しうるため、回帰防止アサーションは
    // machiaza_id を直接指定して固定する。
    const beforeFutabacho1 = beforeApi.data.find((ma) => ma.machiaza_id === '0002001');
    assert(beforeFutabacho1, '双葉町一丁目 (0002001) がフィクスチャに存在しない');
    assert.strictEqual(beforeFutabacho1.rsdt, 1, '実データを持つ町字は補正前から rsdt: 1 のはず');
    assert(beforeFutabacho1.csv_ranges?.['住居表示'], '10_refresh_csv_ranges 実行後は csv_ranges が付与されているはず');

    const rsdtHeader = await getRangesFromCSV(`${outDir}/ja/東京都/羽村市-住居表示.txt`);
    assert(rsdtHeader, '-住居表示.txt のヘッダーが読めない');
    assert(rsdtHeader.length > 0, '住居表示データを持つ町字が1件も無い(フィクスチャのサニティチェック)');
    // 神明台一丁目が補正の前後を通じて rsdt: undefined のままである理由は、
    // 「-住居表示.txt に同名のヘッダーが無い(=実データを持たない)」ことにある。
    // この前提を明示しないと、下のアサーションが「曖昧名による set_1 抑制
    // ガードの検証」に見えてしまうが、羽村市フィクスチャには同名の町字が
    // 1件も存在しないためそのガードはここでは発火しない(ガード自体は
    // 11_rsdt_flags.test.ts の単体テストで検証済み)。
    assert(
      !rsdtHeader.some((h) => h.name === machiAzaName(beforeShimmeidai1)),
      '神明台一丁目が実データを持たない前提が崩れている(フィクスチャのサニティチェック)',
    );

    // 11_fix_rsdt_flags.ts は setTo1/removed が1件もない場合 writeFile を
    // 呼ばない(src/processes/11_fix_rsdt_flags.ts:58-60)。このフィクスチャは
    // 02_make_machi_aza の修正により補正0件になったため、上のcsv_ranges
    // アサーションだけでは書き戻しパス自体が実行されない(=検証が空振りする)
    // 状態になっていた。そこで実データを持たない町字の rsdt を意図的に
    // true に書き換え、genuine な remove 補正(≒writeFileの実行)を発生させる。
    const rsdtNameSet = new Set(rsdtHeader.map((h) => h.name));
    const noRsdtDataTarget = beforeApi.data.find(
      (ma) => ma.machiaza_id !== '0004001' && ma.machiaza_id !== '0002001' && !rsdtNameSet.has(machiAzaName(ma)),
    );
    assert(noRsdtDataTarget, '実データを持たない検証用の町字(神明台一丁目・双葉町一丁目以外)が見つからない(フィクスチャのサニティチェック)');
    const forcedTargetId = noRsdtDataTarget.machiaza_id;

    const forcedApi = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as MachiAzaApi;
    const forcedTarget = forcedApi.data.find((ma) => ma.machiaza_id === forcedTargetId);
    assert(forcedTarget);
    forcedTarget.rsdt = 1;
    await fs.writeFile(jsonPath, JSON.stringify(forcedApi));

    // 2 ワーカーで動かし、件数の合計はメインで出す
    const log = t.mock.method(console, 'log', () => {});
    process.env.ABR_WORKERS = '2';
    try {
      await main(['', '', outDir]);
    } finally {
      delete process.env.ABR_WORKERS;
      log.mock.restore();
    }
    const lines = log.mock.calls.map((c) => String(c.arguments[0]));
    assert(lines.some((l) => l.startsWith('rsdt を補正しました (1 にした 0 町字 / 消した 1 町字 (うち 2 が 0) / ')), lines.join('\n'));

    const afterApi = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as MachiAzaApi;
    // 11 は meta に触れない。書き戻しの前後で meta(ビルド時刻と元データの版)が保たれる
    assert(beforeApi.meta.source, '補正前の meta.source が空(サニティチェック)');
    assert.deepEqual(afterApi.meta, beforeApi.meta);
    const afterShimmeidai1 = afterApi.data.find((ma) => ma.machiaza_id === '0004001');
    assert(afterShimmeidai1);
    assert.strictEqual(afterShimmeidai1.rsdt, undefined, '既に正しい rsdt: undefined のまま、11_fix_rsdt_flags実行後も変化しないはず(誤って 1 にされない)');

    const afterFutabacho1 = afterApi.data.find((ma) => ma.machiaza_id === '0002001');
    assert(afterFutabacho1);
    assert.strictEqual(afterFutabacho1.rsdt, 1, '実データがある町字の rsdt: 1 は維持されるはず(回帰防止)');
    // 上で意図的に発生させた remove 補正により writeFile が実際に実行されるため、
    // このアサーションは(補正0件で書き戻しが空振りする状態ではなく)
    // 書き戻しパスを genuine に検証できている。
    assert(afterFutabacho1.csv_ranges?.['住居表示'], 'step 11 の書き戻し後も csv_ranges (step 10 の出力) が失われていないはず');

    const afterForcedTarget = afterApi.data.find((ma) => ma.machiaza_id === forcedTargetId);
    assert(afterForcedTarget);
    assert.strictEqual(
      afterForcedTarget.rsdt,
      undefined,
      '実データを持たない町字に強制設定した rsdt: 1 は、step 11 により remove 補正され undefined に戻るはず',
    );
  });

  // フィクスチャには「町字マスターで混在(2)かつ住居表示データがある」町字が無いので、
  // 02 の出力を書き換えて、11 が 2 をどう扱うかを確かめる
  await test('it keeps a mixed (2) flag on a town with real data and clears it on a town without', async (t) => {
    const outDir = './out/api_hamura_mixed';
    await fs.rm(outDir, { recursive: true, force: true });
    await mainPrefCity(['', '', outDir]);
    await mainMachiAza(['', '', outDir]);
    await mainRsdt(['', '', outDir]);
    await mainRefreshRanges(['', '', outDir]);

    const jsonPath = `${outDir}/ja/東京都/羽村市.json`;
    const rsdtHeader = await getRangesFromCSV(`${outDir}/ja/東京都/羽村市-住居表示.txt`);
    assert(rsdtHeader);
    const rsdtNameSet = new Set(rsdtHeader.map((h) => h.name));

    const api = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as MachiAzaApi;
    // 双葉町一丁目(0002001)は -住居表示.txt に実データがある
    const withData = api.data.find((ma) => ma.machiaza_id === '0002001');
    const withoutData = api.data.find((ma) => ma.machiaza_id !== '0004001' && !rsdtNameSet.has(machiAzaName(ma)));
    assert(withData && rsdtNameSet.has(machiAzaName(withData)), '実データのある双葉町一丁目が見つからない(サニティチェック)');
    assert(withoutData, '実データを持たない町字が見つからない(サニティチェック)');
    withData.rsdt = 2;
    withoutData.rsdt = 2;
    await fs.writeFile(jsonPath, JSON.stringify(api));

    const log = t.mock.method(console, 'log', () => {});
    try {
      await main(['', '', outDir]);
    } finally {
      log.mock.restore();
    }
    const lines = log.mock.calls.map((c) => String(c.arguments[0]));
    assert(lines.some((l) => l.startsWith('rsdt を補正しました (1 にした 0 町字 / 消した 1 町字 (うち 2 が 1) / ')), lines.join('\n'));

    const after = JSON.parse(await fs.readFile(jsonPath, 'utf-8')) as MachiAzaApi;
    assert.strictEqual(after.data.find((ma) => ma.machiaza_id === withData.machiaza_id)?.rsdt, 2, '実データがある 2 はそのまま');
    const clearedTown = after.data.find((ma) => ma.machiaza_id === withoutData.machiaza_id);
    assert(clearedTown, '実データが無い町字も、町字そのものは残る');
    assert.strictEqual(clearedTown.rsdt, undefined, '実データが無い 2 は消える');
  });
});
