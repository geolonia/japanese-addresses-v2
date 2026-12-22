import { mergeDataLeftJoin } from "./index.js";

export type RsdtdspRsdtData = {
  /// 全国地方公共団体コード
  lg_code: string;
  /// 町字ID
  machiaza_id: string;
  /// 街区ID
  blk_id: string;
  /// 住居ID
  rsdt_id: string;
  /// 住居2ID
  rsdt2_id: string;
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
  /// 街区符号
  blk_num: string;
  /// 住居番号
  rsdt_num: string;
  /// 住居番号2
  rsdt_num2: string;
  /// 基礎番号・住居番号区分
  basic_rsdt_div: string;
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

export type RsdtdspRsdtPosData = {
  /// 全国地方公共団体コード
  lg_code: string;
  /// 町字ID
  machiaza_id: string;
  /// 街区ID
  blk_id: string;
  /// 住居ID
  rsdt_id: string;
  /// 住居2ID
  rsdt2_id: string;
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
  /// 電子国土基本図（地名情報）「住居表示住所」_住所コード（可読）
  rsdt_addr_code_rdbl: string;
  /// 電子国土基本図（地名情報）「住居表示住所」_データ整備日
  rsdt_addr_data_mnt_date: string;
  /// 基礎番号・住居番号区分
  basic_rsdt_div: string;
};

// 03 が位置参照から使う列(結合キーと代表点)。ほかの列は出力に使わないので読まない。
// 住居表示の結合に使う列(blk_num など)は位置参照には無いので、結合の結果は全列を読んだときと変わらない。
export const RSDT_POS_COLUMNS = ['lg_code', 'machiaza_id', 'blk_id', 'rsdt_id', 'rsdt2_id', 'rep_lon', 'rep_lat', 'rep_srid'] as const;
export type RsdtdspRsdtPosColumns = Pick<RsdtdspRsdtPosData, typeof RSDT_POS_COLUMNS[number]>;

// 03 が住居表示から使う列(結合キーと番号)
export const RSDT_COLUMNS = ['lg_code', 'machiaza_id', 'blk_id', 'rsdt_id', 'rsdt2_id', 'blk_num', 'rsdt_num', 'rsdt_num2'] as const;
export type RsdtdspRsdtColumns = Pick<RsdtdspRsdtData, typeof RSDT_COLUMNS[number]>;

export type RsdtdspRsdtDataWithPos = RsdtdspRsdtColumns | RsdtdspRsdtColumns & RsdtdspRsdtPosColumns;

export function mergeRsdtdspRsdtData(
  rsdtdspRsdtData: AsyncIterableIterator<RsdtdspRsdtColumns>,
  rsdtdspRsdtPosData: AsyncIterableIterator<RsdtdspRsdtPosColumns>
): AsyncIterableIterator<RsdtdspRsdtDataWithPos> {
  return mergeDataLeftJoin(rsdtdspRsdtData, rsdtdspRsdtPosData, ["lg_code", "machiaza_id", "blk_id", "rsdt_id", "rsdt2_id"], "all");
}
