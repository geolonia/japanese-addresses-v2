// ABR の取得元テーブルの定義。00 と 01〜04 の両方がここを参照する。

export type AbrSourceKey =
  | 'pref'
  | 'pref_pos'
  | 'city'
  | 'city_pos'
  | 'town'
  | 'town_pos'
  | 'rsdt'
  | 'rsdt_pos'
  | 'blk'
  | 'blk_pos'
  | 'parcel'
  | 'parcel_pos';

export type AbrSourceUnit = 'national' | 'pref' | 'city';

export type AbrSource = {
  key: AbrSourceKey;
  unit: AbrSourceUnit;
  /** `{PP}` は 2 桁の都道府県コード、`{LLLLLL}` は 6 桁の全国地方公共団体コード */
  pathTemplate: string;
  /** false の場合、フィードになくてもエラーにしない */
  required: boolean;
};

export type AbrArea = { prefCode?: string; lgCode?: string };

export const ABR_SOURCES: readonly AbrSource[] = [
  { key: 'pref', unit: 'national', pathTemplate: 'mt_pref/mt_pref_all.csv.zip', required: true },
  { key: 'pref_pos', unit: 'national', pathTemplate: 'mt_pref_pos/mt_pref_pos_all.csv.zip', required: true },
  { key: 'city', unit: 'national', pathTemplate: 'mt_city/mt_city_all.csv.zip', required: true },
  { key: 'city_pos', unit: 'national', pathTemplate: 'mt_city_pos/mt_city_pos_all.csv.zip', required: true },
  { key: 'town', unit: 'pref', pathTemplate: 'mt_town/pref/mt_town_pref{PP}.csv.zip', required: true },
  { key: 'town_pos', unit: 'pref', pathTemplate: 'mt_town_pos/pref/mt_town_pos_pref{PP}.csv.zip', required: true },
  {
    key: 'rsdt',
    unit: 'pref',
    pathTemplate: 'mt_rsdtdsp_rsdt/pref/mt_rsdtdsp_rsdt_pref{PP}.csv.zip',
    required: true,
  },
  {
    key: 'rsdt_pos',
    unit: 'pref',
    pathTemplate: 'mt_rsdtdsp_rsdt_pos/pref/mt_rsdtdsp_rsdt_pos_pref{PP}.csv.zip',
    required: true,
  },
  {
    key: 'blk',
    unit: 'pref',
    pathTemplate: 'mt_rsdtdsp_blk/pref/mt_rsdtdsp_blk_pref{PP}.csv.zip',
    required: true,
  },
  {
    key: 'blk_pos',
    unit: 'pref',
    pathTemplate: 'mt_rsdtdsp_blk_pos/pref/mt_rsdtdsp_blk_pos_pref{PP}.csv.zip',
    required: true,
  },
  {
    key: 'parcel',
    unit: 'city',
    pathTemplate: 'mt_parcel/city/mt_parcel_city{LLLLLL}.csv.zip',
    required: false,
  },
  {
    key: 'parcel_pos',
    unit: 'city',
    pathTemplate: 'mt_parcel_pos/city/mt_parcel_pos_city{LLLLLL}.csv.zip',
    required: false,
  },
];

export function getAbrSource(key: AbrSourceKey): AbrSource {
  const source = ABR_SOURCES.find((s) => s.key === key);
  if (!source) {
    throw new Error(`未定義の取得元です: ${key}`);
  }
  return source;
}

/** テンプレートを埋めた、フィードの URL のパス部分(ホストを除く)を返す */
export function sourcePath(key: AbrSourceKey, area: AbrArea = {}): string {
  const source = getAbrSource(key);
  if (source.unit === 'pref') {
    if (!area.prefCode) {
      throw new Error(`${key} には prefCode が必要です`);
    }
    return source.pathTemplate.replace('{PP}', area.prefCode);
  }
  if (source.unit === 'city') {
    if (!area.lgCode) {
      throw new Error(`${key} には lgCode が必要です`);
    }
    return source.pathTemplate.replace('{LLLLLL}', area.lgCode);
  }
  return source.pathTemplate;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MATCHERS = ABR_SOURCES.map((source) => ({
  source,
  regexp: new RegExp(
    '^' +
      escapeRegExp(source.pathTemplate).replace('\\{PP\\}', '(\\d{2})').replace('\\{LLLLLL\\}', '(\\d{6})') +
      '$',
  ),
}));

/** パスがどのテーブルのものかを調べる。定義にないパスは undefined */
export function matchSourcePath(path: string): { key: AbrSourceKey; prefCode?: string; lgCode?: string } | undefined {
  for (const { source, regexp } of MATCHERS) {
    const m = regexp.exec(path);
    if (!m) continue;
    if (source.unit === 'pref') return { key: source.key, prefCode: m[1] };
    if (source.unit === 'city') return { key: source.key, lgCode: m[1] };
    return { key: source.key };
  }
  return undefined;
}
