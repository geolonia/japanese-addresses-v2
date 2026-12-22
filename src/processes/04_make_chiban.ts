#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

import { hasSourceFile, streamCSVForKey } from '../lib/abr_reader.js';
import { machiAzaName, SingleChiban, SingleMachiAza } from '../data.js';
import { projectABRData } from '../lib/proj.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { rawToMachiAza } from './02_machi_aza.js';
import { CHIBAN_COLUMNS, CHIBAN_POS_COLUMNS, ChibanColumns, ChibanPosColumns } from '../lib/abr_data/chiban.js';
import { mergeDataLeftJoin } from '../lib/abr_data/index.js';
import { orderTasksBySize, runInWorkerPool } from '../lib/worker_pool.js';
import { writeFileAtomic } from '../lib/atomic_write.js';
import { cachedFilePath } from '../lib/abr_cache.js';
import { findManifestFile, loadManifest, prefCodesInManifest } from '../lib/manifest.js';
import { emptyWorkerLog, stdoutProgressOutput, TaskProgress, type WorkerLog } from '../lib/progress.js';

const HEADER_CHUNK_SIZE = 50_000;
type ChibanApi = {
  machiAza: SingleMachiAza;
  chibans: SingleChiban[];
}[];

type HeaderRow = {
  name: string;
  offset: number;
  length: number;
}

function serializeApiDataTxt(apiData: ChibanApi): { headerIterations: number, headerData: HeaderRow[], data: Buffer } {
  const outSections: Buffer[] = [];
  for ( const { machiAza, chibans } of apiData ) {
    const lines: string[] = [
      `地番,${machiAzaName(machiAza)}`,
      `prc_num1,prc_num2,prc_num3,lng,lat`,
    ];
    for (const chiban of chibans) {
      lines.push(`${chiban.prc_num1},${chiban.prc_num2 || ''},${chiban.prc_num3 || ''},${chiban.point?.[0] || ''},${chiban.point?.[1] || ''}`);
    }
    outSections.push(Buffer.from(lines.join('\n') + '\n', 'utf8'));
  }

  const createHeader = (iterations = 1): { iterations: number, data: HeaderRow[], buffer: Buffer } => {
    let header = '';
    const headerMaxSize = HEADER_CHUNK_SIZE * iterations;
    let lastBytePos = headerMaxSize;
    const headerData: HeaderRow[] = [];
    for (const [index, section] of outSections.entries()) {
      const ma = apiData[index].machiAza;

      header += `${machiAzaName(ma)},${lastBytePos},${section.length}\n`;
      headerData.push({
        name: machiAzaName(ma),
        offset: lastBytePos,
        length: section.length,
      });

      lastBytePos += section.length;
    }
    const headerBuf = Buffer.from(header + '=END=\n', 'utf8');
    if (headerBuf.length > headerMaxSize) {
      return createHeader(iterations + 1);
    } else {
      const padding = Buffer.alloc(headerMaxSize - headerBuf.length);
      padding.fill(0x20);
      return {
        iterations,
        data: headerData,
        buffer: Buffer.concat([headerBuf, padding])
      };
    }
  };

  const header = createHeader();
  return {
    headerIterations: header.iterations,
    headerData: header.data,
    data: Buffer.concat([header.buffer, ...outSections]),
  };
}

// 書き出した .txt の 1 行の報告を返す。町字が 1 つもなければ書かずに undefined
async function outputChibanData(outDir: string, outFilename: string, apiData: ChibanApi): Promise<string | undefined> {
  if (apiData.length === 0) {
    return undefined;
  }

  const outFileTXT = path.join(outDir, 'ja', outFilename + '-地番.txt');
  const txt = serializeApiDataTxt(apiData);
  await writeFileAtomic(outFileTXT, txt.data);

  return `${outFilename}: ${apiData.length.toString(10).padEnd(4, ' ')} 件の町字の地番を出力した`;
}

// 市区町村 1 つ分の地番と位置参照を結合した行。位置参照拡張が無ければ地番だけ
export function streamChibanRows(lgCode: string, hasPos: boolean) {
  const mainStream = streamCSVForKey<ChibanColumns>('parcel', { lgCode }, CHIBAN_COLUMNS);
  const posStream = hasPos ?
    streamCSVForKey<ChibanPosColumns>('parcel_pos', { lgCode }, CHIBAN_POS_COLUMNS)
    :
    (async function*() {})();
  return mergeDataLeftJoin(mainStream, posStream, ['lg_code', 'machiaza_id', 'prc_id'], 'last');
}

export type ChibanCityTask = {
  lgCode: string;
  outDir: string;
  /** その市区町村の町字マスターの行だけ(元の順) */
  machiAzaRows: MachiAzaData[];
};

// 町字マスターの行を lg_code ごとに分ける。市区町村の順も、市区町村の中の行の順も元のまま
export function groupMachiAzaByLgCode(rows: MachiAzaData[]): Map<string, MachiAzaData[]> {
  const groups = new Map<string, MachiAzaData[]>();
  for (const ma of rows) {
    const group = groups.get(ma.lg_code);
    if (group) {
      group.push(ma);
    } else {
      groups.set(ma.lg_code, [ma]);
    }
  }
  return groups;
}

// 町字を (lg_code, machiaza_id) で引く。ABR の町字マスターには同じキーの行があり、後ろの行を使う
export function indexMachiAzaByCode(rows: MachiAzaData[]): Map<string, MachiAzaData> {
  return new Map(rows.map((ma) => [`${ma.lg_code}|${ma.machiaza_id}`, ma]));
}

// 市区町村 1 つ分の地番を -地番.txt に書き出す(ワーカーで動く)。出したい行は返して、本体が出す
export async function processChibanCity(task: ChibanCityTask): Promise<WorkerLog> {
  const log = emptyWorkerLog();
  const { outDir } = task;
  const ma = task.machiAzaRows[0];
  const machiAzaDataByCode = indexMachiAzaByCode(task.machiAzaRows);
  let area = `${ma.pref} ${ma.county}${ma.city}`;
  if (ma.ward !== '') {
    area += ma.ward;
  }
  const searchQuery = `${area} 地番マスター`;
  const lgCode = ma.lg_code;
  const hasChiban = await hasSourceFile('parcel', { lgCode });
  const hasChibanPos = await hasSourceFile('parcel_pos', { lgCode });

  if (!hasChiban) {
    // 地番マスター自体が無いとこの市区町村は丸ごと出力されない
    log.warnings.push(`Insufficient data found for ${searchQuery} (地番マスター)`);
    return log;
  }

  if (!hasChibanPos) {
    // 位置参照拡張が配信されていない市区町村もあるため、座標なしで続行する
    log.warnings.push(`「${area} 地番マスター位置参照拡張」は配信されていないため、座標なしで出力します`);
  }

  const rawData = streamChibanRows(lgCode, hasChibanPos);

  let currentMachiAza: MachiAzaData | undefined = undefined;
  const apiData: ChibanApi = [];
  let currentChibanList: SingleChiban[] = [];
  let readCount = 0;
  // 町字を引けずに出力しなかった行。別の市区町村の行と、町字マスターに無い machiaza_id の行に分けて数える。
  // lgCodes で絞ったときは、対象外の lg_code の行は streamCSVForKey が先に捨てるので、読んだ行にも入らない
  let otherCityCount = 0;
  const unknownMachiAza = new Map<string, number>();
  for await (const raw of rawData) {
    readCount++;
    const maEntry = machiAzaDataByCode.get(`${raw.lg_code}|${raw.machiaza_id}`);
    if (!maEntry) {
      if (raw.lg_code !== lgCode) {
        otherCityCount++;
      } else {
        unknownMachiAza.set(raw.machiaza_id, (unknownMachiAza.get(raw.machiaza_id) ?? 0) + 1);
      }
      continue;
    }
    if (currentMachiAza && (currentMachiAza.machiaza_id !== maEntry.machiaza_id || currentMachiAza.lg_code !== maEntry.lg_code)) {
      apiData.push({
        machiAza: rawToMachiAza(currentMachiAza),
        chibans: currentChibanList,
      });
      currentChibanList = [];
      currentMachiAza = maEntry;
    }
    if (!currentMachiAza) {
      currentMachiAza = maEntry;
    }

    currentChibanList.push({
      prc_num1: raw.prc_num1,
      prc_num2: raw.prc_num2 !== '' ? raw.prc_num2 : undefined,
      prc_num3: raw.prc_num3 !== '' ? raw.prc_num3 : undefined,
      point: 'rep_srid' in raw ? projectABRData(raw) : undefined,
    });
  }
  if (currentMachiAza && currentChibanList.length > 0) {
    apiData.push({
      machiAza: rawToMachiAza(currentMachiAza),
      chibans: currentChibanList,
    });
  }
  const unknownCount = [...unknownMachiAza.values()].reduce((a, b) => a + b, 0);
  const writtenCount = apiData.reduce((sum, { chibans }) => sum + chibans.length, 0);
  if (readCount !== writtenCount + otherCityCount + unknownCount) {
    throw new Error(
      `「${searchQuery}」の行数が合いません (読んだ行 ${readCount}、書く行 ${writtenCount}、飛ばした行 ${otherCityCount + unknownCount})`,
    );
  }
  if (otherCityCount > 0) {
    log.warnings.push(`「${searchQuery}」の ${readCount} 行のうち ${otherCityCount} 行は、別の市区町村の行のため出力していません`);
  }
  if (unknownCount > 0) {
    const examples = [...unknownMachiAza.keys()].slice(0, 3).join(', ');
    log.warnings.push(
      `「${searchQuery}」の ${readCount} 行のうち ${unknownCount} 行は、町字マスターに無い町字のため出力していません (町字ID ${unknownMachiAza.size} 件。例: ${examples})`,
    );
  }
  if (readCount > 0 && writtenCount === 0) {
    log.warnings.push(`「${searchQuery}」は出力できる行が無いため、-地番.txt を書きません(前のビルドの -地番.txt があれば、そのまま残ります)`);
  }

  const line = await outputChibanData(outDir, path.join(
    ma.pref,
    `${ma.county}${ma.city}${ma.ward}`,
  ), apiData);
  if (line !== undefined) log.lines.push(line);
  return log;
}

async function main(argv: string[]) {
  const outDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  fs.mkdirSync(outDir, { recursive: true });

  console.log('事前準備: 町字データを取得中...');
  // 00 が lgCodes から選んだ都道府県の町字マスターを、都道府県コードの順に読む
  const manifest = await loadManifest();
  const machiAzaData: MachiAzaData[] = [];
  for (const prefCode of prefCodesInManifest(manifest)) {
    for await (const ma of streamCSVForKey<MachiAzaData>('town', { prefCode })) {
      machiAzaData.push(ma);
    }
  }
  const tasks: ChibanCityTask[] = [...groupMachiAzaByLgCode(machiAzaData)].map(([lgCode, machiAzaRows]) => ({
    lgCode, outDir, machiAzaRows,
  }));
  // 地番の zip の大きい市区町村から配る。zip が無い市区町村は 0 として最後に回す
  const zipSize = (task: ChibanCityTask) => {
    const file = findManifestFile(manifest, 'parcel', { lgCode: task.lgCode });
    if (!file) { return 0; }
    try {
      return fs.statSync(cachedFilePath(file.path)).size;
    } catch {
      return 0;
    }
  };
  const orderedTasks = orderTasksBySize(tasks, zipSize);
  console.log(`事前準備: 町字データを取得しました (${orderedTasks.length} 市区町村)`);

  const weights = new Map(orderedTasks.map((task) => [task, zipSize(task)]));
  const progress = new TaskProgress([...weights.values()], '市区町村', stdoutProgressOutput());
  let summary: string;
  try {
    await runInWorkerPool<ChibanCityTask, WorkerLog>(
      new URL('./04_chiban_worker.ts', import.meta.url),
      orderedTasks,
      {
        onSettled: (log, task) => {
          progress.print(log);
          progress.taskDone(weights.get(task) ?? 0, cityLabel(task));
        },
      },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`地番を出力しました (${summary})`);
}

// 進捗行に添える市区町村名
function cityLabel(task: ChibanCityTask): string {
  const ma = task.machiAzaRows[0];
  return `${ma.pref}${ma.county}${ma.city}${ma.ward}`;
}

export default main;
