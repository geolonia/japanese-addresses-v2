import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { fetchWithRetry } from './fetch_with_retry.js';

// 既定値はリポジトリ直下の cache/。環境変数 CACHE_DIR で変えられる。
// worker_threads の中では import.meta.dirname が undefined になるため、import.meta.url から求める
export function getCacheDir(): string {
  return process.env.CACHE_DIR || fileURLToPath(new URL('../../cache', import.meta.url));
}

// URL のパスをそのまま使った、キャッシュ内のファイルパス
export function cachedFilePath(relPath: string): string {
  return path.join(getCacheDir(), 'files', relPath);
}

// ファイルの日時とのずれを無視するため、秒単位で比べる
function toSeconds(ms: number): number {
  return Math.floor(ms / 1000);
}

// ファイルがあり、mtime が lastModified と秒単位で一致すれば true
export async function isCacheFresh(relPath: string, lastModified: string): Promise<boolean> {
  const expected = Date.parse(lastModified);
  if (Number.isNaN(expected)) { return false; }
  try {
    const st = await fs.promises.stat(cachedFilePath(relPath));
    return toSeconds(st.mtimeMs) === toSeconds(expected);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
    throw err;
  }
}

// zip をダウンロードし、ファイル日時を HTTP の Last-Modified に合わせて保存する。
// 同じディレクトリの一時ファイルに書いてから rename するので、
// 途中で失敗しても正式な名前の不完全なファイルは残らない。
// 戻り値は実際に保存したファイル日時(toISOString() の形)。
// onBytes は受け取ったバイト数を進捗表示に知らせ、warn は警告の出し先を変える(既定は console.warn)。
export type DownloadOptions = {
  onBytes?: (bytes: number) => void;
  warn?: (message: string) => void;
};

export async function downloadToCache(
  url: string,
  relPath: string,
  feedLastModified: string,
  { onBytes, warn = console.warn }: DownloadOptions = {},
): Promise<{ lastModified: string }> {
  const finalPath = cachedFilePath(relPath);
  const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });

  try {
    const res = await fetchWithRetry(url, { headers: { 'User-Agent': 'curl/8.7.1' } });
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
    }

    const header = res.headers.get('last-modified');
    const headerMs = header ? Date.parse(header) : NaN;
    const feedMs = Date.parse(feedLastModified);
    let savedMs: number;
    if (Number.isNaN(headerMs)) {
      warn(`Last-Modified がないため、フィードの最終更新日を使います: ${url}`);
      savedMs = feedMs;
    } else {
      savedMs = headerMs;
      if (toSeconds(headerMs) !== toSeconds(feedMs)) {
        warn(`Last-Modified (${new Date(headerMs).toISOString()}) がフィードの最終更新日 (${feedLastModified}) と異なります: ${url}`);
      }
    }
    if (Number.isNaN(savedMs)) {
      throw new Error(`No valid last modified date for ${url}`);
    }

    const countBytes = async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        onBytes?.(chunk.length);
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body), countBytes, fs.createWriteStream(tmpPath));
    const date = new Date(savedMs);
    await fs.promises.utimes(tmpPath, date, date);
    await fs.promises.rename(tmpPath, finalPath);
    return { lastModified: date.toISOString() };
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true });
    throw err;
  }
}
