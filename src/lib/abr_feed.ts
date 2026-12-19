export const FEED_URL = 'https://dataset.address-br.digital.go.jp/api/feed/dcat-us/1.1.json';

export type FeedEntry = {
  /** ホスト名を除いたパス(先頭の `/` なし) */
  path: string;
  url: string;
  title: string;
  /** `toISOString()` 形式。description に読める日付がなければ undefined */
  lastModified?: string;
};

// 同じパスが複数のホストにあるときに採るホスト(旧 S3 より優先する)
const PREFERRED_HOST = 'data.address-br.digital.go.jp';

type RawDataset = {
  title?: unknown;
  description?: unknown;
  distribution?: unknown;
};

const parseLastModified = (description: unknown): string | undefined => {
  if (typeof description !== 'string') return undefined;
  const m = /最終更新日: (\S+)/.exec(description);
  if (!m) return undefined;
  const date = new Date(m[1]);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

/**
 * DCAT-US フィードから、`.csv.zip` の URL ごとに最終更新日を取り出す。
 * 日付が読めなくてもエラーにしない(必須ファイルの検査は呼び出し側で行う)。
 * `dataset.modified` は実態と合わないため使わない。
 */
export const parseFeed = (json: unknown): Map<string, FeedEntry> => {
  const datasets = (json as { dataset?: unknown } | null)?.dataset;
  if (!Array.isArray(datasets)) {
    throw new Error('フィードの dataset が配列ではありません');
  }

  const result = new Map<string, FeedEntry>();
  for (const dataset of datasets as RawDataset[]) {
    if (!Array.isArray(dataset?.distribution)) continue;
    for (const dist of dataset.distribution as { accessURL?: unknown }[]) {
      const accessURL = dist?.accessURL;
      if (typeof accessURL !== 'string' || !accessURL.endsWith('.csv.zip')) continue;

      const url = new URL(accessURL);
      const path = url.pathname.replace(/^\//, '');
      const existing = result.get(path);
      if (existing && new URL(existing.url).host === PREFERRED_HOST) continue;
      if (existing && url.host !== PREFERRED_HOST) continue;

      result.set(path, {
        path,
        url: accessURL,
        title: typeof dataset.title === 'string' ? dataset.title : '',
        lastModified: parseLastModified(dataset.description),
      });
    }
  }
  return result;
};
