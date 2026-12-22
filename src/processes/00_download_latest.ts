import fs from 'node:fs';
import path from 'node:path';
import { ABR_SOURCES, getAbrSource, matchSourcePath, sourcePath, type AbrSource, type AbrSourceKey } from '../lib/abr_sources.js';
import { FEED_URL, parseFeed, type FeedEntry } from '../lib/abr_feed.js';
import { cachedFilePath, downloadToCache, getCacheDir, isCacheFresh, type DownloadOptions } from '../lib/abr_cache.js';
import { extractCSVRecords } from '../lib/abr_reader.js';
import { findMissingCityZips, type CityMasterRow } from '../lib/expected_city_zips.js';
import { fetchWithRetry } from '../lib/fetch_with_retry.js';
import { manifestPath, settingsLgCodes, writeManifest, type ManifestFile } from '../lib/manifest.js';
import { DownloadProgress, stdoutProgressOutput } from '../lib/progress.js';
import { lgCodeMatch, loadSettings, type ParsedSettings } from '../lib/settings.js';

// 必要な zip として認めるホスト
const ZIP_HOST = 'data.address-br.digital.go.jp';
const CONCURRENCY = 8;
const USER_AGENT = 'curl/8.7.1';

// フィードの取り直し。配信側が HTTP 200 のまま欠けたり途中で切れたりした本文を返すことがある
// (fetchWithRetry はステータスしか見ないので、本文の検査はここで行う)。テストから間隔を変える
export const feedRetry = { attempts: 3, delayMs: 5000 };

const PREF_CODES = Array.from({ length: 47 }, (_, i) => String(i + 1).padStart(2, '0'));

// フィードのエントリを、マニフェストの 1 件にする。最終更新日とホストを検査する
function toManifestFile(
  entry: FeedEntry,
  source: AbrSource,
  area: { prefCode?: string; lgCode?: string } = {},
): ManifestFile {
  if (!entry.lastModified) {
    throw new Error(`フィードから最終更新日が読めません: ${entry.path}`);
  }
  const { protocol, host } = new URL(entry.url);
  if (protocol !== 'https:') {
    throw new Error(`https 以外の URL です (${protocol}): ${entry.path}`);
  }
  if (host !== ZIP_HOST) {
    throw new Error(`想定外のホストです (${host}): ${entry.path}`);
  }
  const file: ManifestFile = {
    key: source.key,
    path: entry.path,
    title: entry.title,
    last_modified: entry.lastModified,
  };
  if (area.prefCode) file.pref_code = area.prefCode;
  if (area.lgCode) file.lg_code = area.lgCode;
  return file;
}

function requiredFile(
  feed: Map<string, FeedEntry>,
  source: AbrSource,
  area: { prefCode?: string } = {},
): ManifestFile {
  const relPath = sourcePath(source.key, area);
  const entry = feed.get(relPath);
  if (!entry) {
    throw new Error(`必須の zip がフィードにありません: ${relPath}`);
  }
  return toManifestFile(entry, source, area);
}

/**
 * 必要な zip の一覧を決める(設計書 5.1・5.2)。
 * - 全国単位: 常に取る
 * - 都道府県単位: `${PP}000` が lgCodes に合う都道府県と、市区町村マスター(city)を
 *   lgCodes で絞った行の都道府県の和集合
 * - 市区町村単位: フィードにあるもののうち、lgCodes に合うもの(なくてもエラーにしない)
 */
export function selectRequiredFiles(
  feed: Map<string, FeedEntry>,
  settings: ParsedSettings,
  cityPrefCodes: Set<string>,
): ManifestFile[] {
  const files: ManifestFile[] = [];

  for (const source of ABR_SOURCES.filter((s) => s.unit === 'national')) {
    files.push(requiredFile(feed, source));
  }

  const prefCodes = PREF_CODES.filter((pp) => lgCodeMatch(settings, `${pp}000`) || cityPrefCodes.has(pp));
  for (const prefCode of prefCodes) {
    for (const source of ABR_SOURCES.filter((s) => s.unit === 'pref')) {
      files.push(requiredFile(feed, source, { prefCode }));
    }
  }

  for (const entry of feed.values()) {
    const matched = matchSourcePath(entry.path);
    if (!matched?.lgCode) continue;
    const source = ABR_SOURCES.find((s) => s.key === matched.key)!;
    if (source.unit !== 'city' || !lgCodeMatch(settings, matched.lgCode)) continue;
    files.push(toManifestFile(entry, source, { lgCode: matched.lgCode }));
  }

  return files;
}

type CacheState = 'new' | 'stale' | 'fresh';

async function cacheState(file: ManifestFile): Promise<CacheState> {
  if (await isCacheFresh(file.path, file.last_modified)) return 'fresh';
  return fs.existsSync(cachedFilePath(file.path)) ? 'stale' : 'new';
}

// 新しくなければダウンロードし、実際に保存した日時を last_modified に入れて返す。
// フィードを取ってからダウンロードするまでにサーバー側が更新され、Last-Modified が
// フィードの日付と食い違ったときは、downloadToCache が警告し、受け取った値を保存する。
// 次回はフィードと食い違うので取り直されるが、フィードが追いつけば止まるため、
// 回数の上限などは設けない(設計書 5.4)。
async function ensureFresh(file: ManifestFile, url: string, state: CacheState, progress: DownloadProgress): Promise<ManifestFile> {
  if (state === 'fresh') return file;
  progress.fileStarted(file.path);
  try {
    const options: DownloadOptions = { onBytes: progress.addBytes, warn: progress.warn };
    const { lastModified } = await downloadToCache(url, file.path, file.last_modified, options);
    return { ...file, last_modified: lastModified };
  } finally {
    progress.fileDone(file.path);
  }
}

// 段階の区切りを、01〜04 と同じく標準出力に出す(警告とエラーだけが標準エラー出力)
function logStep(message: string): void {
  console.log(message);
}

const newProgress = (total: number) => new DownloadProgress(total, stdoutProgressOutput());

// 並列数を limit に抑えて fn を実行する。失敗しても残りは最後まで実行し、
// Promise.allSettled と同じ形で結果を返す
async function runPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i]) };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function fetchFeed(): Promise<{ feed: Map<string, FeedEntry>; fetchedAt: string }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetchWithRetry(FEED_URL, { headers: { 'User-Agent': USER_AGENT } });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`フィードの取得に失敗しました: HTTP ${res.status} ${FEED_URL}`);
    }
    const text = await res.text();
    const fetchedAt = new Date().toISOString();
    // 調べるときのため、生のフィードを残す(欠けていた回のものも、次の回で上書きされるまで残る)
    const feedPath = path.join(getCacheDir(), 'feed', 'dcat-us-1.1.json');
    await fs.promises.mkdir(path.dirname(feedPath), { recursive: true });
    await fs.promises.writeFile(feedPath, text);
    try {
      return { feed: parseFeed(JSON.parse(text)), fetchedAt };
    } catch (err) {
      const reason = err instanceof SyntaxError ? `JSON として読めません (${err.message})` : (err as Error).message;
      if (attempt >= feedRetry.attempts) {
        throw new Error(`${feedRetry.attempts} 回取得しても、正しいフィードが得られませんでした: ${reason}`, { cause: err });
      }
      console.warn(`フィードが正しくないため、取り直します (${attempt}/${feedRetry.attempts} 回目): ${reason}`);
      await new Promise((r) => setTimeout(r, feedRetry.delayMs * attempt));
    }
  }
}

// 市区町村マスター(全国)の全行
async function readCityMaster(relPath: string): Promise<CityMasterRow[]> {
  const zip = await fs.promises.readFile(cachedFilePath(relPath));
  return Array.fromAsync(extractCSVRecords<CityMasterRow>(zip, ['lg_code', 'pref', 'county', 'city', 'ward']));
}

// 期待される市区町村単位の zip がフィードに無ければ警告する。配信をやめただけのこともあるので、エラーにはしない
function warnMissingCityZips(feed: Map<string, FeedEntry>, cityRows: CityMasterRow[], settings: ParsedSettings): void {
  const labels: Partial<Record<AbrSourceKey, string>> = { parcel: '地番マスター', parcel_pos: '地番マスター位置参照拡張' };
  for (const { key, cities } of findMissingCityZips(feed, cityRows, settings)) {
    const examples = cities.slice(0, 10).join(', ') + (cities.length > 10 ? ' ほか' : '');
    console.warn(`「${labels[key] ?? key}」がフィードに無い市区町村が ${cities.length} 件あります: ${examples}。フィードが欠けている可能性があります`);
  }
}

// 01〜04 と同じ形にそろえるため argv を受け取るが、使わない
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function main(_argv: string[]): Promise<void> {
  // 途中で失敗すると、前回のマニフェストが今のディスクの中身と食い違う。
  // 01〜04 が古いマニフェストを信用しないよう、ダウンロードの前に消しておく
  await fs.promises.rm(manifestPath(), { force: true });
  const settings = await loadSettings();
  logStep('フィードを取得しています');
  const { feed, fetchedAt } = await fetchFeed();
  logStep(`フィードを取得しました (${feed.size} 件の zip)`);
  const urlOf = (file: ManifestFile) => feed.get(file.path)!.url;
  const counts: Record<CacheState, number> = { new: 0, stale: 0, fresh: 0 };

  // 都道府県の選択に市区町村マスターの中身を使うので、最初に最新にする
  const cityPlan = requiredFile(feed, getAbrSource('city'));
  const cityState = await cacheState(cityPlan);
  counts[cityState]++;
  if (cityState === 'fresh') {
    logStep('市区町村マスター(全国)は最新です');
  } else {
    logStep('市区町村マスター(全国)を取得しています');
  }
  const cityProgress = newProgress(1);
  let city: ManifestFile;
  try {
    city = await ensureFresh(cityPlan, urlOf(cityPlan), cityState, cityProgress);
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    const summary = cityProgress.finish();
    if (cityState !== 'fresh') logStep(`市区町村マスター(全国)を取得しました (${summary})`);
  }
  const cityRows = await readCityMaster(city.path);
  const cityPrefCodes = new Set(
    cityRows.filter((row) => lgCodeMatch(settings, row.lg_code)).map((row) => row.lg_code.slice(0, 2)),
  );
  warnMissingCityZips(feed, cityRows, settings);

  const rest = selectRequiredFiles(feed, settings, cityPrefCodes).filter((f) => f.path !== city.path);
  const plans = await Promise.all(rest.map(async (file) => ({ file, state: await cacheState(file) })));
  for (const { state } of plans) counts[state]++;

  const toDownload = plans.filter(({ state }) => state !== 'fresh').length;
  logStep(
    `対象 ${counts.new + counts.stale + counts.fresh} 件: 新規 ${counts.new} / 取り直し ${counts.stale} / 最新 ${counts.fresh}`
    + ` → ${toDownload} 件をダウンロードします`,
  );
  const progress = newProgress(toDownload);
  const results = await runPool(plans, CONCURRENCY, ({ file, state }) => ensureFresh(file, urlOf(file), state, progress));
  if (toDownload > 0) logStep(`ダウンロードが終わりました (${progress.finish()})`);
  const failures = results
    .map((r, i) => (r.status === 'rejected' ? `${plans[i].file.path}: ${String(r.reason)}` : undefined))
    .filter((s): s is string => s !== undefined);
  if (failures.length > 0) {
    throw new Error(`${failures.length} 件のダウンロードに失敗しました\n${failures.join('\n')}`);
  }

  const files = [city, ...results.map((r) => (r as PromiseFulfilledResult<ManifestFile>).value)];
  await writeManifest({ feed_fetched_at: fetchedAt, lg_codes: settingsLgCodes(settings), files });

  console.log(`新規: ${counts.new} 件 / 取り直し: ${counts.stale} 件 / 最新: ${counts.fresh} 件`);
}

export default main;
