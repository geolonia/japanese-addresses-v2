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
  blkCount: number;
  blkWithPosCount: number;
  chibanCount: number;
  chibanWithPosCount: number;
}

const LF = 0x0a;
const COMMA = 0x2c;

// .txt の町字の区間 [start, start + length) のデータ行を、先頭から順に [行頭, 行末) で呼ぶ。
// 区間の先頭 2 行(`住居表示,<町字名>` や `地番,<町字名>` と、列の見出し)と空行は飛ばす。
function forEachDataLine(buf: Buffer, start: number, length: number, fn: (lineStart: number, lineEnd: number) => void): void {
  const end = Math.min(start + length, buf.length);
  let lineNo = 0;
  let pos = start;
  while (pos < end) {
    let lineEnd = buf.indexOf(LF, pos);
    if (lineEnd === -1 || lineEnd > end) { lineEnd = end; }
    lineNo++;
    if (lineNo > 2 && lineEnd > pos) {
      fn(pos, lineEnd);
    }
    pos = lineEnd + 1;
  }
}

// 行の n 個目(1 始まり)の `,` の位置を、n = 1..4 について返す。無ければ -1
function commaPositions(buf: Buffer, lineStart: number, lineEnd: number): number[] {
  const commas = [-1, -1, -1, -1];
  let n = 0;
  for (let i = lineStart; i < lineEnd && n < 4; i++) {
    if (buf[i] === COMMA) { commas[n++] = i; }
  }
  return commas;
}

// lng(4 列目)と lat(5 列目)がともに空でないか
function hasPos(commas: number[], lineEnd: number): boolean {
  const [, , c3, c4] = commas;
  return c3 !== -1 && c4 !== -1 && c4 - 1 > c3 && lineEnd > c4 + 1;
}

// .txt の町字の区間 [start, start + length) の行数を数える。区間の先頭 2 行は数えない。
// 戻り値は [行数, lng(4 列目)と lat(5 列目)がともに空でない行数]。
export function countRowsInRange(buf: Buffer, start: number, length: number): [number, number] {
  let count = 0;
  let countWithPos = 0;
  forEachDataLine(buf, start, length, (lineStart, lineEnd) => {
    count++;
    if (hasPos(commaPositions(buf, lineStart, lineEnd), lineEnd)) { countWithPos++; }
  });
  return [count, countWithPos];
}

// -住居表示.txt の町字の区間を、住居行と街区行(rsdt_num = 2 列目が空の行)に分けて数える。
export function countRsdtRowsInRange(
  buf: Buffer, start: number, length: number,
): { rsdt: number; rsdtWithPos: number; blk: number; blkWithPos: number } {
  const counts = { rsdt: 0, rsdtWithPos: 0, blk: 0, blkWithPos: 0 };
  forEachDataLine(buf, start, length, (lineStart, lineEnd) => {
    const commas = commaPositions(buf, lineStart, lineEnd);
    const isBlk = commas[0] !== -1 && commas[1] === commas[0] + 1;
    const withPos = hasPos(commas, lineEnd);
    if (isBlk) {
      counts.blk++;
      if (withPos) { counts.blkWithPos++; }
    } else {
      counts.rsdt++;
      if (withPos) { counts.rsdtWithPos++; }
    }
  });
  return counts;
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
    blkCount: 0,
    blkWithPosCount: 0,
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

      const rsdtRange = (ma.csv_ranges || {})['住居表示'];
      if (rsdtTxt && rsdtRange) {
        const counts = countRsdtRowsInRange(rsdtTxt, rsdtRange.start, rsdtRange.length);
        stats.rsdtCount += counts.rsdt;
        stats.rsdtWithPosCount += counts.rsdtWithPos;
        stats.blkCount += counts.blk;
        stats.blkWithPosCount += counts.blkWithPos;
      }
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
    blkCount: 0,
    blkWithPosCount: 0,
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
