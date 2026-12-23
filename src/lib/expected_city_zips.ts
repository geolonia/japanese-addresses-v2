import { sourcePath, type AbrSourceKey } from './abr_sources.js';
import { lgCodeMatch, type ParsedSettings } from './settings.js';

// 市区町村マスターの行のうち、期待される zip を決めるのに使う列
export type CityMasterRow = { lg_code: string; pref: string; county: string; city: string; ward: string };

// 地番マスターの zip が配信されていない市区町村(2026-12-20 のフィードで確認)。
// 政令指定都市の市の行(区の行だけに zip がある)は isWardParent で除くので、ここには載せない
const NO_PARCEL = new Set([
  '016951', '016969', '016977', '016985', '016993', '017001', // 北方領土の 6 村
  '133621', // 東京都利島村
  '134023', // 東京都青ヶ島村
  '155861', // 新潟県粟島浦村
  '221023', // 静岡県静岡市駿河区
  '393029', // 高知県奈半利町
]);

// 地番マスターはあるが、位置参照拡張の zip が配信されていない市区町村(2026-12-20 のフィードで確認)
const NO_PARCEL_POS = new Set([
  '015172', '015181', '053686', '112232', '112241', '113638', '121061', '124435', '131181', '132195',
  '132217', '133078', '141348', '143014', '143413', '143821', '143839', '193640', '194425', '194433',
  '203611', '213837', '231070', '231088', '231096', '234451', '263648', '271063', '271144', '271152',
  '271195', '271209', '271217', '272213', '272221', '273414', '325279', '393037', '473561',
]);

export type MissingCityZips = {
  key: AbrSourceKey;
  /** 例: 131016 東京都千代田区 */
  cities: string[];
};

/**
 * 市区町村マスターから期待される市区町村単位の zip のうち、フィードに無いものを返す。
 * 市区町村単位の zip は必須ではないので、フィードから抜けても 00 はエラーにならない。
 * もともと配信されていない市区町村は除くので、ここに出るものは配信側の変更か、フィードの欠けを疑う。
 */
export function findMissingCityZips(
  feedPaths: { has(path: string): boolean },
  cityRows: readonly CityMasterRow[],
  settings: ParsedSettings,
): MissingCityZips[] {
  const cityKey = (row: CityMasterRow) => `${row.pref}|${row.county}|${row.city}`;
  const citiesWithWards = new Set(cityRows.filter((row) => row.ward !== '').map(cityKey));
  const isWardParent = (row: CityMasterRow) => row.ward === '' && citiesWithWards.has(cityKey(row));
  const candidates = cityRows.filter((row) =>
    lgCodeMatch(settings, row.lg_code) && !isWardParent(row) && !NO_PARCEL.has(row.lg_code));

  const missing = (key: 'parcel' | 'parcel_pos', rows: CityMasterRow[]): MissingCityZips => ({
    key,
    cities: rows
      .filter((row) => !feedPaths.has(sourcePath(key, { lgCode: row.lg_code })))
      .map((row) => `${row.lg_code} ${row.pref}${row.county}${row.city}${row.ward}`),
  });
  return [
    missing('parcel', candidates),
    missing('parcel_pos', candidates.filter((row) => !NO_PARCEL_POS.has(row.lg_code))),
  ].filter(({ cities }) => cities.length > 0);
}
