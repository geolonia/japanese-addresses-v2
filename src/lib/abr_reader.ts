import fs from 'node:fs';
import { unzipAndExtractZipBuffer } from './zip_tools.js';
import { cachedFilePath } from './abr_cache.js';
import { findManifestFile, loadManifest } from './manifest.js';
import { lgCodeMatch, loadSettings } from './settings.js';
import type { AbrArea, AbrSourceKey } from './abr_sources.js';

export type CSVParserIterator<T> = AsyncIterableIterator<T>;

const CR = 0x0d;
const LF = 0x0a;

// 最初に現れる改行で、その CSV の改行を決める(csv-parse の自動判定と同じ)。
function detectLineDelimiter(buf: Buffer): Buffer {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === LF) { return Buffer.from('\n'); }
    if (buf[i] === CR) { return Buffer.from(buf[i + 1] === LF ? '\r\n' : '\r'); }
  }
  return Buffer.from('\n');
}

// CSV のバッファを行に分ける。展開後に数百 MB になる CSV もあり、全体を 1 つの文字列にすると
// V8 の文字列長の上限を超えるため、行ごとにデコードする。末尾の改行の後に空行は作らない。
export function* splitCSVLines(buf: Buffer): Generator<string> {
  const delimiter = detectLineDelimiter(buf);
  let pos = 0;
  while (pos < buf.length) {
    let end = buf.indexOf(delimiter, pos);
    if (end === -1) { end = buf.length; }
    yield buf.toString('utf8', pos, end);
    pos = end + delimiter.length;
  }
}

// CSV 1 つ分のバッファを読み、1 行目を見出しにしたオブジェクトを 1 行ずつ返す。
// ABR の CSV は引用符を使わない前提なので、引用符は解釈せず `,` で分ける(引用符を含む値は、引用符ごとそのまま値になる)。
// 列数が見出しと違う行(空行を含む)は例外にする。以前の csv-parse(quote: false)と同じ振る舞い。
// columns を渡すと、その列だけを見出しの順で持つオブジェクトを返す。見出しに無い列があれば例外にする。
export function* recordsFromCSVBuffer<T>(csv: Buffer, columns?: readonly string[]): Generator<T> {
  let header: string[] | undefined = undefined;
  let picked: { name: string, index: number }[] = [];
  let lineNo = 0;
  for (const line of splitCSVLines(csv)) {
    lineNo++;
    const fields = line.split(',');
    if (typeof header === 'undefined') {
      header = fields;
      // 列名が変わったときに座標などが黙って消えないよう、頼まれた列が見出しに無ければ止める
      const missing = (columns ?? []).filter((name) => !fields.includes(name));
      if (missing.length > 0) {
        throw new Error(`CSV の見出しに列がありません: ${missing.join(', ')}`);
      }
      const wanted = columns ? new Set(columns) : undefined;
      picked = header
        .map((name, index) => ({ name, index }))
        .filter(({ name }) => !wanted || wanted.has(name));
      continue;
    }
    if (fields.length !== header.length) {
      throw new Error(`Invalid Record Length: expect ${header.length}, got ${fields.length} on line ${lineNo}`);
    }
    const record: Record<string, string> = {};
    for (const { name, index } of picked) {
      record[name] = fields[index];
    }
    yield record as T;
  }
}

// zip の中の CSV を読み、1 行目を見出しにしたオブジェクトを 1 行ずつ返す。
export async function* extractCSVRecords<T>(zip: Buffer, columns?: readonly string[]): CSVParserIterator<T> {
  for await (const entry of unzipAndExtractZipBuffer(zip)) {
    yield* recordsFromCSVBuffer<T>(entry, columns);
  }
}

function describeArea(key: AbrSourceKey, area: AbrArea): string {
  return [key, area.prefCode, area.lgCode].filter(Boolean).join(' ');
}

// マニフェストを通してキャッシュの zip を読み、lgCodes に合う行だけを返す。
// ネットワークは使わない。
export async function* streamCSVForKey<T = Record<string, string>>(key: AbrSourceKey, area: AbrArea = {}, columns?: readonly string[]): CSVParserIterator<T> {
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
      throw new Error(`キャッシュに ${filePath} がありません。npm run run:00_download_latest を実行し直してください`, { cause: err });
    }
    throw err;
  }
  const settings = await loadSettings();
  for await (const record of extractCSVRecords<T>(zip, columns)) {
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
