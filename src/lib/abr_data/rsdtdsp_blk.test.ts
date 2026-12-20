import assert from 'node:assert';
import test, { describe } from 'node:test';

import {
  BlkOrRsdtRow,
  mergeBlkAndRsdtRows,
  mergeRsdtdspBlkData,
  RsdtdspBlkColumns,
  RsdtdspBlkDataWithPos,
  RsdtdspBlkPosColumns,
} from './rsdtdsp_blk.js';
import { RsdtdspRsdtDataWithPos } from './rsdtdsp_rsdt.js';

async function* fromArray<T>(rows: T[]): AsyncGenerator<T> {
  await Promise.resolve();
  yield* rows;
}

async function toArray<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const row of it) out.push(row);
  return out;
}

const blk = (machiaza_id: string, blk_id: string, lg_code = '131016'): RsdtdspBlkDataWithPos => ({
  lg_code, machiaza_id, blk_id, blk_num: String(Number(blk_id)),
});

const rsdt = (machiaza_id: string, blk_id: string, rsdt_id: string, lg_code = '131016'): RsdtdspRsdtDataWithPos => ({
  lg_code, machiaza_id, blk_id, rsdt_id, rsdt2_id: '', blk_num: blk_id === '' ? '' : String(Number(blk_id)), rsdt_num: String(Number(rsdt_id)), rsdt_num2: '',
});

// 結果を「種類 町字 街区 住居」の文字列にして比べやすくする
const label = (r: BlkOrRsdtRow) =>
  r.kind === 'blk'
    ? `blk ${r.row.machiaza_id} ${r.row.blk_id}`
    : `rsdt ${r.row.machiaza_id} ${r.row.blk_id} ${r.row.rsdt_id}`;

await describe('mergeRsdtdspBlkData', async () => {
  await test('位置参照のある街区には代表点が付き、無い街区には付かず、街区に無い位置参照は出ない', async () => {
    const main: RsdtdspBlkColumns[] = [
      { lg_code: '131016', machiaza_id: '0001001', blk_id: '001', blk_num: '1' },
      { lg_code: '131016', machiaza_id: '0001001', blk_id: '002', blk_num: '2' },
    ];
    const pos: RsdtdspBlkPosColumns[] = [
      { lg_code: '131016', machiaza_id: '0001001', blk_id: '001', rep_lon: '139.75', rep_lat: '35.67', rep_srid: 'EPSG:4612' },
      { lg_code: '131016', machiaza_id: '0001001', blk_id: '009', rep_lon: '139.70', rep_lat: '35.60', rep_srid: 'EPSG:4612' },
    ];
    const rows = await toArray(mergeRsdtdspBlkData(fromArray(main), fromArray(pos)));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { ...main[0], rep_lon: '139.75', rep_lat: '35.67', rep_srid: 'EPSG:4612' });
    assert.equal('rep_srid' in rows[1], false);
  });
});

await describe('mergeRsdtdspBlkData の位置参照の重複', async () => {
  // 位置参照は、同じ街区に代表点が複数あることがある(全国で 190,910 街区。違うのは rep_lon と rep_lat だけ)
  await test('同じ街区に位置参照が複数あれば、最初の行の代表点だけを使い、街区は 1 行のまま', async () => {
    const main: RsdtdspBlkColumns[] = [{ lg_code: '131059', machiaza_id: '0001001', blk_id: '009', blk_num: '9' }];
    const pos: RsdtdspBlkPosColumns[] = [
      { lg_code: '131059', machiaza_id: '0001001', blk_id: '009', rep_lon: '139.75375', rep_lat: '35.716559', rep_srid: 'EPSG:4612' },
      { lg_code: '131059', machiaza_id: '0001001', blk_id: '009', rep_lon: '139.753922', rep_lat: '35.716839', rep_srid: 'EPSG:4612' },
    ];
    const rows = await toArray(mergeRsdtdspBlkData(fromArray(main), fromArray(pos)));
    assert.deepEqual(rows, [{ ...main[0], rep_lon: '139.75375', rep_lat: '35.716559', rep_srid: 'EPSG:4612' }]);
  });
});

await describe('mergeBlkAndRsdtRows', async () => {
  await test('街区行のあとに同じ街区の住居行が続き、住居の無い街区は街区行だけになる', async () => {
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001'), blk('0001001', '002')]),
      fromArray([rsdt('0001001', '001', '001'), rsdt('0001001', '001', '002')]),
    ));
    assert.deepEqual(rows.map(label), [
      'blk 0001001 001',
      'rsdt 0001001 001 001',
      'rsdt 0001001 001 002',
      'blk 0001001 002',
    ]);
  });

  await test('住居が 1 件も無い町字の街区も街区行として出る', async () => {
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001'), blk('0002001', '001'), blk('0003001', '001')]),
      fromArray([rsdt('0001001', '001', '001'), rsdt('0003001', '001', '001')]),
    ));
    assert.deepEqual(rows.map(label), [
      'blk 0001001 001',
      'rsdt 0001001 001 001',
      'blk 0002001 001',
      'blk 0003001 001',
      'rsdt 0003001 001 001',
    ]);
  });

  await test('街区の無い住居はキーの順の位置に住居行だけで出て、onOrphanRsdt が呼ばれる', async () => {
    const orphans: RsdtdspRsdtDataWithPos[] = [];
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001'), blk('0001001', '003')]),
      fromArray([rsdt('0001001', '002', '001')]),
      (row) => orphans.push(row),
    ));
    assert.deepEqual(rows.map(label), [
      'blk 0001001 001',
      'rsdt 0001001 002 001',
      'blk 0001001 003',
    ]);
    assert.equal(orphans.length, 1);
  });

  await test('blk_id が空の住居は、その町字の街区行より前に住居行として出る', async () => {
    const orphans: RsdtdspRsdtDataWithPos[] = [];
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001')]),
      fromArray([rsdt('0001001', '', '001'), rsdt('0001001', '001', '001')]),
      (row) => orphans.push(row),
    ));
    assert.deepEqual(rows.map(label), [
      'rsdt 0001001  001',
      'blk 0001001 001',
      'rsdt 0001001 001 001',
    ]);
    assert.equal(orphans.length, 1);
  });

  await test('街区が尽きたあとの住居は、残りが順に住居行として出る', async () => {
    const orphans: RsdtdspRsdtDataWithPos[] = [];
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001')]),
      fromArray([rsdt('0001001', '001', '001'), rsdt('0002001', '001', '001'), rsdt('0002001', '001', '002')]),
      (row) => orphans.push(row),
    ));
    assert.deepEqual(rows.map(label), [
      'blk 0001001 001',
      'rsdt 0001001 001 001',
      'rsdt 0002001 001 001',
      'rsdt 0002001 001 002',
    ]);
    assert.equal(orphans.length, 2);
  });

  await test('市区町村をまたいでも、lg_code を先に比べる', async () => {
    const rows = await toArray(mergeBlkAndRsdtRows(
      fromArray([blk('0001001', '001', '131016'), blk('0001001', '001', '131024')]),
      fromArray([rsdt('0001001', '001', '001', '131024')]),
    ));
    assert.deepEqual(rows.map((r) => `${r.kind} ${r.row.lg_code}`), ['blk 131016', 'blk 131024', 'rsdt 131024']);
  });

  await test('街区のキーが逆順なら例外を投げる', async () => {
    await assert.rejects(
      toArray(mergeBlkAndRsdtRows(fromArray([blk('0001001', '002'), blk('0001001', '001')]), fromArray([]))),
      /0001001/,
    );
  });

  await test('住居のキーが逆順なら例外を投げる', async () => {
    await assert.rejects(
      toArray(mergeBlkAndRsdtRows(
        fromArray([blk('0001001', '001'), blk('0001001', '002')]),
        fromArray([rsdt('0001001', '002', '001'), rsdt('0001001', '001', '001')]),
      )),
      /0001001/,
    );
  });
});
