import fs from 'node:fs';
import path from 'node:path';
import { cityName, MachiAzaApi, PrefectureApi, prefectureName, SinglePrefecture } from '../data.js';
import { runInWorkerPool } from '../lib/worker_pool.js';

type Stats = {
  prefCount: number;
  lgCount: number;
  machiAzaCount: number;
  machiAzaWithChibanCount: number;
  machiAzaWithRsdtCount: number;
  machiAzaWithChibanAndRsdtCount: number;
  rsdtCount: number;
  rsdtWithPosCount: number;
  chibanCount: number;
  chibanWithPosCount: number;
}

const LF = 0x0a;
const COMMA = 0x2c;

// .txt の町字の区間 [start, start + length) の行数を数える。区間の先頭 2 行
// (`住居表示,<町字名>` や `地番,<町字名>` と、列の見出し)は数えない。
// 戻り値は [行数, lng(4 列目)と lat(5 列目)がともに空でない行数]。
export function countRowsInRange(buf: Buffer, start: number, length: number): [number, number] {
  const end = Math.min(start + length, buf.length);
  let count = 0;
  let countWithPos = 0;
  let lineNo = 0;
  let pos = start;
  while (pos < end) {
    let lineEnd = buf.indexOf(LF, pos);
    if (lineEnd === -1 || lineEnd > end) { lineEnd = end; }
    lineNo++;
    if (lineNo > 2 && lineEnd > pos) {
      count++;
      // 3 つ目と 4 つ目の `,` の位置から lng と lat が空かを見る
      let commas = 0;
      let lngStart = -1;
      let latStart = -1;
      for (let i = pos; i < lineEnd; i++) {
        if (buf[i] !== COMMA) { continue; }
        commas++;
        if (commas === 3) { lngStart = i + 1; }
        if (commas === 4) { latStart = i + 1; break; }
      }
      if (latStart !== -1 && latStart - 1 > lngStart && lineEnd > latStart) {
        countWithPos++;
      }
    }
    pos = lineEnd + 1;
  }
  return [count, countWithPos];
}

// ファイルを読む。無ければ undefined
async function readIfExists(file: string): Promise<Buffer | undefined> {
  try {
    return await fs.promises.readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw e;
  }
}

function countInRange(buf: Buffer | undefined, range?: { start: number, length: number }): [number, number] {
  if (!buf || !range) { return [0, 0]; }
  return countRowsInRange(buf, range.start, range.length);
}

export type PrefStats = Omit<Stats, 'prefCount' | 'lgCount'>;

export type StatsPrefTask = {
  pref: SinglePrefecture;
  dataDir: string;
};

// 都道府県 1 つ分の件数を数える(ワーカーで動く)
export async function statsForPref({ pref, dataDir }: StatsPrefTask): Promise<PrefStats> {
  const stats: PrefStats = {
    machiAzaCount: 0,
    machiAzaWithRsdtCount: 0,
    machiAzaWithChibanCount: 0,
    machiAzaWithChibanAndRsdtCount: 0,
    rsdtCount: 0,
    rsdtWithPosCount: 0,
    chibanCount: 0,
    chibanWithPosCount: 0,
  };
  for (const lg of pref.cities) {
    const machiAzaPath = path.join(
      dataDir, 'ja', prefectureName(pref), `${cityName(lg)}.json`
    );
    let machiAzaJSON: string;
    try {
      machiAzaJSON = await fs.promises.readFile(machiAzaPath, 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        console.warn(`町字データなし: ${prefectureName(pref)} ${cityName(lg)} (${lg.code}) — skip`);
        continue;
      }
      throw e;
    }
    const machiAza = JSON.parse(machiAzaJSON) as MachiAzaApi;
    stats.machiAzaCount += machiAza.data.length;

    const chibanTxt = await readIfExists(path.join(dataDir, 'ja', prefectureName(pref), `${cityName(lg)}-地番.txt`));
    const rsdtTxt = await readIfExists(path.join(dataDir, 'ja', prefectureName(pref), `${cityName(lg)}-住居表示.txt`));

    for (const ma of machiAza.data) {
      if ((ma.csv_ranges || {})['地番']) {
        stats.machiAzaWithChibanCount++;
      }
      if ((ma.csv_ranges || {})['住居表示']) {
        stats.machiAzaWithRsdtCount++;
      }
      if ((ma.csv_ranges || {})['地番'] && (ma.csv_ranges || {})['住居表示']) {
        stats.machiAzaWithChibanAndRsdtCount++;
      }

      const [ chibanCount, chibanWithPosCount ] = countInRange(chibanTxt, (ma.csv_ranges || {})['地番']);
      stats.chibanCount += chibanCount;
      stats.chibanWithPosCount += chibanWithPosCount;

      const [ rsdtCount, rsdtWithPosCount] = countInRange(rsdtTxt, (ma.csv_ranges || {})['住居表示']);
      stats.rsdtCount += rsdtCount;
      stats.rsdtWithPosCount += rsdtWithPosCount;
    }
  }
  return stats;
}

async function main(argv: string[]) {
  const dataDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');

  const jaJSON = await fs.promises.readFile(path.join(dataDir, 'ja.json'), 'utf8');
  const ja = JSON.parse(jaJSON) as PrefectureApi;

  const stats: Stats = {
    prefCount: ja.data.length,
    lgCount: ja.data.reduce((acc, pref) => acc + pref.cities.length, 0),
    machiAzaCount: 0,
    machiAzaWithRsdtCount: 0,
    machiAzaWithChibanCount: 0,
    machiAzaWithChibanAndRsdtCount: 0,
    rsdtCount: 0,
    rsdtWithPosCount: 0,
    chibanCount: 0,
    chibanWithPosCount: 0,
  };

  const results = await runInWorkerPool<StatsPrefTask, PrefStats>(
    new URL('./99_create_stats_worker.ts', import.meta.url),
    ja.data.map((pref) => ({ pref, dataDir })),
  );
  for (const result of results) {
    for (const key of Object.keys(result) as (keyof PrefStats)[]) {
      stats[key] += result[key];
    }
  }

  await fs.promises.writeFile(path.join(dataDir, 'stats.json'), JSON.stringify(stats, null, 2));
}

export default main;
