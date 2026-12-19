import fs from 'node:fs';
import { parse as csvParse } from 'csv-parse';
import { unzipAndExtractZipBuffer } from './zip_tools.js';
import { cachedFilePath } from './abr_cache.js';
import { findManifestFile, loadManifest } from './manifest.js';
import { lgCodeMatch, loadSettings } from './settings.js';
import type { AbrArea, AbrSourceKey } from './abr_sources.js';

export type CSVParserIterator<T> = AsyncIterableIterator<T>;

export async function* combineCSVParserIterators<T>(...iterators: CSVParserIterator<T>[]): CSVParserIterator<T> {
  for (const i of iterators) {
    yield* i;
  }
}

// zip の中の CSV を読み、1 行目を見出しにしたオブジェクトを 1 行ずつ返す。
// ABR の CSV は引用符を使わない前提なので quote: false で読む(引用符を含む値は、引用符ごとそのまま値になる)。
export async function* extractCSVRecords<T>(zip: Buffer): CSVParserIterator<T> {
  for await (const entry of unzipAndExtractZipBuffer(zip)) {
    const csvParser = csvParse(entry, { quote: false });
    let header: string[] | undefined = undefined;
    for await (const r of csvParser) {
      const record = r as string[];
      if (typeof header === 'undefined') {
        header = record;
        continue;
      }
      yield record.reduce<Record<string, string>>((acc, value, index) => {
        acc[header![index]] = value;
        return acc;
      }, {}) as T;
    }
  }
}

function describeArea(key: AbrSourceKey, area: AbrArea): string {
  return [key, area.prefCode, area.lgCode].filter(Boolean).join(' ');
}

// マニフェストを通してキャッシュの zip を読み、lgCodes に合う行だけを返す。
// ネットワークは使わない。
export async function* streamCSVForKey<T = Record<string, string>>(key: AbrSourceKey, area: AbrArea = {}): CSVParserIterator<T> {
  const manifest = await loadManifest();
  const file = findManifestFile(manifest, key, area);
  if (!file) {
    throw new Error(`「${describeArea(key, area)}」がマニフェストにありません。npm run run:00_download_latest を実行し直してください`);
  }
  const filePath = cachedFilePath(file.path);
  let zip: Buffer;
  try {
    zip = await fs.promises.readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`キャッシュに ${filePath} がありません。npm run run:00_download_latest を実行し直してください`);
    }
    throw err;
  }
  const settings = await loadSettings();
  for await (const record of extractCSVRecords<T>(zip)) {
    const lgCode = (record as { lg_code: string }).lg_code;
    if (!lgCodeMatch(settings, lgCode)) { continue; }
    yield record;
  }
}

export async function parseCSVForKey<T = Record<string, string>>(key: AbrSourceKey, area: AbrArea = {}): Promise<T[]> {
  return Array.fromAsync(streamCSVForKey<T>(key, area));
}

// マニフェストに載っているか(ファイルの有無までは見ない)
export async function hasSourceFile(key: AbrSourceKey, area: AbrArea = {}): Promise<boolean> {
  return findManifestFile(await loadManifest(), key, area) !== undefined;
}
