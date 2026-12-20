import { mergeDataLeftJoin } from "./index.js";
import { RsdtdspRsdtDataWithPos } from "./rsdtdsp_rsdt.js";

export type RsdtdspBlkData = {
  /// 全国地方公共団体コード
  lg_code: string;
  /// 町字ID
  machiaza_id: string;
  /// 街区ID
  blk_id: string;
  /// 市区町村名
  city: string;
  /// 政令市区名
  ward: string;
  /// 大字・町名
  oaza_cho: string;
  /// 丁目名
  chome: string;
  /// 小字名
  koaza: string;
  /// 町字区分コード
  machiaza_dist: string;
  /// 街区符号
  blk_num: string;
  /// 住居表示フラグ
  rsdt_addr_flg: string;
  /// 住居表示方式コード
  rsdt_addr_mtd_code: string;
  /// 状態フラグ
  status_flg: string;
  /// 効力発生日
  efct_date: string;
  /// 廃止日
  ablt_date: string;
  /// 原典資料コード
  src_code: string;
  /// 備考
  remarks: string;
};

export type RsdtdspBlkPosData = {
  /// 全国地方公共団体コード
  lg_code: string;
  /// 町字ID
  machiaza_id: string;
  /// 街区ID
  blk_id: string;
  /// 住居表示フラグ
  rsdt_addr_flg: string;
  /// 住居表示方式コード
  rsdt_addr_mtd_code: string;
  /// 代表点_経度
  rep_lon: string;
  /// 代表点_緯度
  rep_lat: string;
  /// 代表点_座標参照系
  rep_srid: string;
  /// 代表点_地図情報レベル
  rep_scale: string;
  /// 代表点_原典資料コード
  rep_src_code: string;
  /// ポリゴン_ファイル名
  plygn_fname: string;
  /// ポリゴン_キーコード
  plygn_kcode: string;
  /// ポリゴン_データフォーマット
  plygn_fmt: string;
  /// ポリゴン_座標参照系
  plygn_srid: string;
  /// ポリゴン_地図情報レベル
  plygn_scale: string;
  /// ポリゴン_原典資料コード
  plygn_src_code: string;
  /// 位置参照情報_都道府県名
  pos_pref: string;
  /// 位置参照情報_市区町村名
  pos_city: string;
  /// 位置参照情報_大字・町丁目名
  pos_oaza_cho_chome: string;
  /// 位置参照情報_小字・通称名
  pos_koaza_aka: string;
  /// 位置参照情報_街区符号・地番
  pos_blk_prc_num: string;
  /// 位置参照情報_データ整備年度
  pos_data_mnt_year: string;
  /// 電子国土基本図（地名情報）「住居表示住所」_住所コード（可読）
  rsdt_addr_code_rdbl: string;
  /// 電子国土基本図（地名情報）「住居表示住所」_データ整備日
  rsdt_addr_data_mnt_date: string;
};

// 03 が街区マスターから使う列(結合キーと街区符号)
export const BLK_COLUMNS = ['lg_code', 'machiaza_id', 'blk_id', 'blk_num'] as const;
export type RsdtdspBlkColumns = Pick<RsdtdspBlkData, typeof BLK_COLUMNS[number]>;

// 03 が街区の位置参照から使う列(結合キーと代表点)
export const BLK_POS_COLUMNS = ['lg_code', 'machiaza_id', 'blk_id', 'rep_lon', 'rep_lat', 'rep_srid'] as const;
export type RsdtdspBlkPosColumns = Pick<RsdtdspBlkPosData, typeof BLK_POS_COLUMNS[number]>;

export type RsdtdspBlkDataWithPos = RsdtdspBlkColumns | RsdtdspBlkColumns & RsdtdspBlkPosColumns;

export function mergeRsdtdspBlkData(
  rsdtdspBlkData: AsyncIterableIterator<RsdtdspBlkColumns>,
  rsdtdspBlkPosData: AsyncIterableIterator<RsdtdspBlkPosColumns>
): AsyncIterableIterator<RsdtdspBlkDataWithPos> {
  // 位置参照には、同じ街区に代表点が複数あることがある(全国で 190,910 街区。違うのは rep_lon と rep_lat だけ)。
  // 街区行は 1 つの街区につき 1 行にしたいので、CSV で最初に出てくる代表点を使う
  return mergeDataLeftJoin(rsdtdspBlkData, rsdtdspBlkPosData, ["lg_code", "machiaza_id", "blk_id"], "first");
}

export type BlkOrRsdtRow =
  | { kind: 'blk'; row: RsdtdspBlkDataWithPos }
  | { kind: 'rsdt'; row: RsdtdspRsdtDataWithPos };

type BlkKeyRow = { lg_code: string; machiaza_id: string; blk_id: string };

// (lg_code, machiaza_id, blk_id) を前から文字列で比べる。ABR の CSV はこの順に並んでいる
function compareBlkKey(a: BlkKeyRow, b: BlkKeyRow): number {
  for (const k of ['lg_code', 'machiaza_id', 'blk_id'] as const) {
    if (a[k] < b[k]) return -1;
    if (a[k] > b[k]) return 1;
  }
  return 0;
}

const keyString = (r: BlkKeyRow) => `${r.lg_code}|${r.machiaza_id}|${r.blk_id}`;

// ストリームの並び順を確かめながら読む。前の行より小さいキーが来たら例外を投げる
async function* ensureSorted<T extends BlkKeyRow>(rows: AsyncIterable<T>, name: string): AsyncGenerator<T> {
  let prev: T | undefined = undefined;
  for await (const row of rows) {
    if (prev && compareBlkKey(prev, row) > 0) {
      throw new Error(`${name}のキーが昇順に並んでいません: ${keyString(prev)} の次に ${keyString(row)}`);
    }
    prev = row;
    yield row;
  }
}

/**
 * 街区のストリームを軸に、住居のストリームを突き合わせる。
 * 「街区行 → その街区の住居行(CSV の順のまま)」の順に返す。
 * 対応する街区の無い住居は、キーの順の位置に住居行だけで返し、onOrphanRsdt を呼ぶ。
 * どちらも (lg_code, machiaza_id, blk_id) の昇順に並んでいる前提で、逆順なら例外を投げる。
 */
export async function* mergeBlkAndRsdtRows(
  blkRows: AsyncIterable<RsdtdspBlkDataWithPos>,
  rsdtRows: AsyncIterable<RsdtdspRsdtDataWithPos>,
  onOrphanRsdt?: (row: RsdtdspRsdtDataWithPos) => void,
): AsyncGenerator<BlkOrRsdtRow> {
  const rsdtIt = ensureSorted(rsdtRows, '住居')[Symbol.asyncIterator]();
  let nextRsdt = await rsdtIt.next();

  for await (const blk of ensureSorted(blkRows, '街区')) {
    // 今の街区より前のキーの住居は、街区が無いので住居行だけで出す
    while (!nextRsdt.done && compareBlkKey(nextRsdt.value, blk) < 0) {
      onOrphanRsdt?.(nextRsdt.value);
      yield { kind: 'rsdt', row: nextRsdt.value };
      nextRsdt = await rsdtIt.next();
    }
    yield { kind: 'blk', row: blk };
    while (!nextRsdt.done && compareBlkKey(nextRsdt.value, blk) === 0) {
      yield { kind: 'rsdt', row: nextRsdt.value };
      nextRsdt = await rsdtIt.next();
    }
  }
  // 街区が尽きたあとの住居
  while (!nextRsdt.done) {
    onOrphanRsdt?.(nextRsdt.value);
    yield { kind: 'rsdt', row: nextRsdt.value };
    nextRsdt = await rsdtIt.next();
  }
}
