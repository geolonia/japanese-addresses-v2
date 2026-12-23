import fs from 'node:fs';
import path from 'node:path';

import { parse as csvParse } from 'csv-parse';

import { cityName, MachiAzaApi, machiAzaName, PrefectureApi, prefectureName, SingleCity, SingleMachiAza, SinglePrefecture } from '../data.js';
import { HeaderRow } from '../address_data.js';
import { makeMeta, readBuildMeta } from '../lib/build_meta.js';
import { loadManifest, type ManifestFile } from '../lib/manifest.js';
import { runInWorkerPool } from '../lib/worker_pool.js';
import { stdoutProgressOutput, TaskProgress } from '../lib/progress.js';
import { lgCodeMatch, loadSettings, type ParsedSettings } from '../lib/settings.js';
import { computeSourceVersion, selectCitySourceFiles } from '../lib/source_version.js';

function readUntilHeaderEnd(path: string): Promise<Buffer> {
  const HEADER_END = Buffer.from('=END=\n', 'utf8');
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(path);
    const chunks: Buffer[] = [];
    let foundEnd = false;
    readStream.on('data', (data) => {
      if (foundEnd) {
        return;
      }
      // encoding を指定していないので、チャンクは常に Buffer で来る
      const chunk = data as Buffer;
      const headerEndPos = chunk.indexOf(HEADER_END);
      if (headerEndPos !== -1) {
        foundEnd = true;
        readStream.close();
        chunks.push(chunk.subarray(0, headerEndPos));
      } else {
        chunks.push(chunk);
      }
    });
    readStream.on('close', () => {
      resolve(Buffer.concat(chunks));
    });
    readStream.on('error', (err) => {
      reject(err);
    });
  });
}

export async function getRangesFromCSV(path: string): Promise<undefined | HeaderRow[]> {
  try {
    const headerData = await readUntilHeaderEnd(path);
    const headerStream = csvParse(headerData);
    const rows: HeaderRow[] = [];
    for await (const line_ of headerStream) {
      const line = line_ as [string, string, string];
      if (line[0] === '=END=') {
        break;
      }
      const [name, start, length] = line;
      rows.push({
        name,
        offset: parseInt(start),
        length: parseInt(length),
      });
    }
    return rows;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}

// 町字を名前で引く。同じ名前の町字が複数あれば最初のものを使う(以前の find と同じ)
export function indexMachiAzaByName(data: SingleMachiAza[]): Map<string, SingleMachiAza> {
  const index = new Map<string, SingleMachiAza>();
  for (const ma of data) {
    const name = machiAzaName(ma);
    if (!index.has(name)) {
      index.set(name, ma);
    }
  }
  return index;
}

export type RefreshPrefTask = {
  pref: SinglePrefecture;
  apiDir: string;
  buildMeta: Awaited<ReturnType<typeof readBuildMeta>>;
  manifestFiles: ManifestFile[];
};

// 市区町村 1 つ分の JSON に、-地番.txt と -住居表示.txt の CSV レンジと meta を書き込む
async function refreshCity(pref: SinglePrefecture, city: SingleCity, task: RefreshPrefTask, settings: ParsedSettings): Promise<void> {
  const { apiDir, buildMeta } = task;
  const manifest = { files: task.manifestFiles };
  const lgCode = city.code.toString().padStart(6, '0');
  // 絞り込みの対象外の市区町村は何も読まず、JSON も触らない
  if (!lgCodeMatch(settings, lgCode)) {
    return;
  }
  const cityPrefix = path.join(apiDir, 'ja', prefectureName(pref), cityName(city));
  const [
    chibanHeader,
    rsdtHeader,
  ] = await Promise.all([
    getRangesFromCSV(`${cityPrefix}-地番.txt`),
    getRangesFromCSV(`${cityPrefix}-住居表示.txt`),
  ]);

  let maData: MachiAzaApi;
  try {
    maData = JSON.parse(await fs.promises.readFile(`${cityPrefix}.json`, 'utf8')) as MachiAzaApi;
  } catch (err) {
    // 02 が出力していない市区町村は飛ばす
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw err;
  }
  // 市区町村の元データの版。.txt があるものだけ対象に含める
  const sourceFiles = selectCitySourceFiles(manifest.files, lgCode, {
    hasRsdt: rsdtHeader !== undefined,
    hasChiban: chibanHeader !== undefined,
  });
  maData.meta = makeMeta(buildMeta, computeSourceVersion(sourceFiles));
  // CSVレンジを一旦全クリア
  for (const ma of maData.data) {
    ma.csv_ranges = undefined;
  }
  const machiAzaByName = indexMachiAzaByName(maData.data);
  for (const headerRow of chibanHeader || []) {
    const ma = machiAzaByName.get(headerRow.name);
    if (ma) {
      ma.csv_ranges = ma.csv_ranges || {};
      ma.csv_ranges['地番'] = { start: headerRow.offset, length: headerRow.length };
    }
  }
  for (const headerRow of rsdtHeader || []) {
    const ma = machiAzaByName.get(headerRow.name);
    if (ma) {
      ma.csv_ranges = ma.csv_ranges || {};
      ma.csv_ranges['住居表示'] = { start: headerRow.offset, length: headerRow.length };
    }
  }

  await fs.promises.writeFile(`${cityPrefix}.json`, JSON.stringify(maData));

}

// 都道府県 1 つ分の市区町村を順に処理する(ワーカーで動く)
export async function refreshPref(task: RefreshPrefTask): Promise<void> {
  const settings = await loadSettings();
  for (const city of task.pref.cities) {
    await refreshCity(task.pref, city, task, settings);
  }
}

async function main(argv: string[]) {
  const apiDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  const jaFile = path.join(apiDir, 'ja.json');
  const manifest = await loadManifest();
  const buildMeta = await readBuildMeta(apiDir, manifest);
  const api = JSON.parse(fs.readFileSync(jaFile, 'utf-8')) as PrefectureApi;

  const tasks: RefreshPrefTask[] = api.data.map((pref) => ({ pref, apiDir, buildMeta, manifestFiles: manifest.files }));
  // 都道府県で数え、割合と残り時間は市区町村の数で見積もる
  const progress = new TaskProgress(tasks.map((task) => task.pref.cities.length), '都道府県', stdoutProgressOutput());
  let summary: string;
  try {
    await runInWorkerPool<RefreshPrefTask, void>(
      new URL('./10_refresh_csv_ranges_worker.ts', import.meta.url),
      tasks,
      { onSettled: (_, task) => progress.taskDone(task.pref.cities.length, prefectureName(task.pref)) },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`CSV レンジと meta を書き込みました (${summary})`);
}

export default main;
