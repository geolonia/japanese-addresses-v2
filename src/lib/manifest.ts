import fs from 'node:fs';
import path from 'node:path';
import type { AbrArea, AbrSourceKey } from './abr_sources.js';
import { getCacheDir } from './abr_cache.js';
import { loadSettings, type ParsedSettings } from './settings.js';

// 00_download_latest がキャッシュした zip の一覧。01〜04 はこれを通して zip を読む。
export type ManifestFile = {
  key: AbrSourceKey;
  /** URL のパス部分(`${CACHE_DIR}/files/` 以下の相対パス) */
  path: string;
  title: string;
  last_modified: string;
  pref_code?: string;
  lg_code?: string;
};

export type Manifest = {
  feed_fetched_at: string;
  /** 00 を実行したときの設定の lgCodes (正規表現のソース) */
  lg_codes: string[];
  files: ManifestFile[];
};

export function manifestPath(): string {
  return path.join(getCacheDir(), 'manifest.json');
}

export function settingsLgCodes(settings: ParsedSettings): string[] {
  return settings.lgCodes.map((re) => re.source);
}

// files をパスの昇順に並べ、一時ファイルに書いてから rename する
export async function writeManifest(m: Manifest): Promise<void> {
  const files = [...m.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const body = JSON.stringify({ ...m, files }, null, 2) + '\n';
  const finalPath = manifestPath();
  const tmpPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.promises.mkdir(path.dirname(finalPath), { recursive: true });
  try {
    await fs.promises.writeFile(tmpPath, body);
    await fs.promises.rename(tmpPath, finalPath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true });
    throw err;
  }
}

// 読んだマニフェスト。04 は市区町村ごとに何度も引くので、ファイルが変わらない限り読み直さない。
// writeManifest は rename で置き換えるので、inode と更新日時を見れば入れ替わりが分かる
let cached: { stamp: string; manifest: Manifest } | undefined = undefined;

async function readManifestFile(filePath: string): Promise<Manifest> {
  // 読む前に stat する。読む間に入れ替わっても、次の呼び出しで食い違って読み直す
  const st = await fs.promises.stat(filePath, { bigint: true });
  const stamp = `${filePath}|${st.ino}|${st.mtimeNs}|${st.size}`;
  if (cached?.stamp === stamp) { return cached.manifest; }
  const manifest = JSON.parse(await fs.promises.readFile(filePath, 'utf-8')) as Manifest;
  cached = { stamp, manifest };
  return manifest;
}

// 返すオブジェクトは使い回すので、呼び出し側で変更しないこと
export async function loadManifest(): Promise<Manifest> {
  let m: Manifest;
  try {
    m = await readManifestFile(manifestPath());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('マニフェストがありません。先に npm run run:00_download_latest を実行してください', { cause: err });
    }
    throw err;
  }
  const current = settingsLgCodes(await loadSettings());
  const same = m.lg_codes.length === current.length && m.lg_codes.every((c, i) => c === current[i]);
  if (!same) {
    throw new Error(
      `マニフェストの lgCodes (${JSON.stringify(m.lg_codes)}) が今の設定 (${JSON.stringify(current)}) と違います。00 を同じ設定で実行し直してください`,
    );
  }
  return m;
}

// undefined 同士は一致とみなすので、全国単位のエントリは area なしで見つかる
export function findManifestFile(m: Manifest, key: AbrSourceKey, area?: AbrArea): ManifestFile | undefined {
  return m.files.find((f) => f.key === key && f.pref_code === area?.prefCode && f.lg_code === area?.lgCode);
}

// 町字マスター(都道府県単位)が載っている都道府県コードを昇順で返す。
// 00 が lgCodes から選んだ都道府県で、03・04 はこの都道府県の町字マスターを読む
export function prefCodesInManifest(m: Manifest): string[] {
  return m.files
    .filter((f) => f.key === 'town' && f.pref_code !== undefined)
    .map((f) => f.pref_code!)
    .sort();
}
