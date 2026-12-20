import fs from 'node:fs';
import path from 'node:path';
import { parseCSVForKey, streamCSVForKey } from '../lib/abr_reader.js';
import { mergeRsdtdspRsdtData, RSDT_COLUMNS, RSDT_POS_COLUMNS, RsdtdspRsdtColumns, RsdtdspRsdtPosColumns } from '../lib/abr_data/rsdtdsp_rsdt.js';
import { machiAzaName, RsdtApi, SingleRsdt } from '../data.js';
import { projectABRData } from '../lib/proj.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { rawToMachiAza } from './02_machi_aza.js';
import { orderTasksBySize, runInWorkerPool } from '../lib/worker_pool.js';
import { cachedFilePath } from '../lib/abr_cache.js';
import { findManifestFile, loadManifest, prefCodesInManifest } from '../lib/manifest.js';
import { emptyWorkerLog, stdoutProgressOutput, TaskProgress, type WorkerLog } from '../lib/progress.js';
import { prefectureNameCodes } from '../lib/prefecture_name_codes.js';

const HEADER_CHUNK_SIZE = 50_000;
// const HEADER_PBF_CHUNK_SIZE = 8_192;

function getOutPath(ma: MachiAzaData) {
  return path.join(
    ma.pref,
    `${ma.county}${ma.city}${ma.ward}`,
  );
}

type HeaderRow = {
  name: string;
  offset: number;
  length: number;
}

function serializeApiDataTxt(apiData: RsdtApi): { headerIterations: number, headerData: HeaderRow[], data: Buffer } {
  const outSections: Buffer[] = [];
  for ( const { machiAza, rsdts } of apiData ) {
    const lines: string[] = [
      `住居表示,${machiAzaName(machiAza)}`,
      `blk_num,rsdt_num,rsdt_num2,lng,lat`,
    ];
    for (const rsdt of rsdts) {
      lines.push(`${rsdt.blk_num || ''},${rsdt.rsdt_num},${rsdt.rsdt_num2 || ''},${rsdt.point?.[0] || ''},${rsdt.point?.[1] || ''}`);
    }
    outSections.push(Buffer.from(lines.join('\n') + '\n', 'utf8'));
  }

  const createHeader = (iterations = 1) => {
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

// function _stringIfNotInteger(value: string | undefined) {
//   if (!value) { return undefined; }
//   return /^\d+$/.test(value) ? undefined : value;
// }

// function serializeApiDataPbf(apiData: RsdtApi): Buffer {
//   let outSections: Buffer[] = [];
//   for ( const { machiAza, rsdts } of apiData ) {
//     const section: AddrData.Section = {
//       kind: AddrData.Kind.RSDT,
//       name: machiAzaName(machiAza),
//       rsdtRows: [],
//       chibanRows: [],
//     }
//     for (const rsdt of rsdts) {
//       section.rsdtRows.push({
//         blkNum: rsdt.blk_num ? parseInt(rsdt.blk_num, 10) : undefined,
//         rsdtNum: parseInt(rsdt.rsdt_num, 10),
//         rsdtNum2: rsdt.rsdt_num2 ? parseInt(rsdt.rsdt_num2, 10) : undefined,
//         point: rsdt.point ? { lng: rsdt.point[0], lat: rsdt.point[1] } : undefined,
//         blkNumStr: _stringIfNotInteger(rsdt.blk_num),
//         rsdtNumStr: _stringIfNotInteger(rsdt.rsdt_num),
//         rsdtNum2Str: _stringIfNotInteger(rsdt.rsdt_num2),
//       });
//     }
//     const sectionBuf = Buffer.from(AddrData.Section.encode(section).finish());
//     outSections.push(sectionBuf);
//   }

//   const createHeader = (iterations = 1) => {
//     const header: AddrData.Header = {
//       kind: AddrData.Kind.RSDT,
//       rows: [],
//     };
//     const headerMaxSize = HEADER_PBF_CHUNK_SIZE * iterations;
//     let lastBytePos = headerMaxSize;
//     for (const [index, section] of outSections.entries()) {
//       const ma = apiData[index].machiAza;

//       header.rows.push({
//         name: machiAzaName(ma),
//         offset: lastBytePos,
//         length: section.length,
//       });
//       lastBytePos += section.length;
//     }
//     const headerBuf = Buffer.from(AddrData.Header.encode(header).finish());
//     if (headerBuf.length > headerMaxSize) {
//       return createHeader(iterations + 1);
//     } else {
//       const padding = Buffer.alloc(headerMaxSize - headerBuf.length);
//       padding.fill(0x00);
//       return Buffer.concat([headerBuf, padding]);
//     }
//   };

//   const header = createHeader();
//   return Buffer.concat([header, ...outSections]);
// }

// 書き出した .txt の 1 行の報告を返す
async function outputRsdtData(outDir: string, outFilename: string, apiData: RsdtApi): Promise<string> {
  // const machiAzaJSON = path.join(outDir, 'ja', outFilename + '.json');
  // fs.mkdirSync(path.dirname(machiAzaJSON), { recursive: true });
  // fs.writeFileSync(outFileJSON, JSON.stringify(apiData));

  const outFileTXT = path.join(outDir, 'ja', outFilename + '-住居表示.txt');
  const txt = serializeApiDataTxt(apiData);
  await fs.promises.mkdir(path.dirname(outFileTXT), { recursive: true });
  await fs.promises.writeFile(outFileTXT, txt.data);

  // const outFilePbf = path.join(outDir, 'ja', outFilename + '.pbf');
  // fs.writeFileSync(outFilePbf, serializeApiDataPbf(apiData));

  return `${outFilename}-住居表示: ${apiData.length.toString(10).padEnd(4, ' ')} 件の町字の住居表示を出力した`;
}

// 進捗行に添える都道府県名
function prefectureName(prefCode: string): string {
  return Object.keys(prefectureNameCodes).find((name) => prefectureNameCodes[name] === prefCode) ?? prefCode;
}

export type RsdtPrefTask = {
  prefCode: string;
  outDir: string;
};

// 都道府県 1 つ分の住居表示と位置参照を結合した行
export function streamRsdtRows(prefCode: string) {
  const mainStream = streamCSVForKey<RsdtdspRsdtColumns>('rsdt', { prefCode }, RSDT_COLUMNS);
  const posStream = streamCSVForKey<RsdtdspRsdtPosColumns>('rsdt_pos', { prefCode }, RSDT_POS_COLUMNS);
  return mergeRsdtdspRsdtData(mainStream, posStream);
}

// 都道府県 1 つ分の住居表示を、市区町村ごとの -住居表示.txt に書き出す
// 町字はその都道府県の町字マスター(lgCodes で絞った行)から引く。出したい行は返して、本体が出す
export async function processRsdtPref({ prefCode, outDir }: RsdtPrefTask): Promise<WorkerLog> {
  const log = emptyWorkerLog();
  const machiAzaRows = await parseCSVForKey<MachiAzaData>('town', { prefCode });
  if (machiAzaRows.length === 0) {
    return log;
  }
  const machiAzaDataByCode = new Map(machiAzaRows.map((city) => [
    `${city.lg_code}|${city.machiaza_id}`,
    city
  ]));

  const rawData = streamRsdtRows(prefCode);

  let lastOutPath: string | undefined = undefined;

  let apiData: RsdtApi = [];
  let currentRsdtList: SingleRsdt[] = [];
  let currentMachiAza: MachiAzaData | undefined = undefined;
  for await (const raw of rawData) {
    const ma = machiAzaDataByCode.get(`${raw.lg_code}|${raw.machiaza_id}`);
    if (!ma) {
      continue;
    }
    const thisOutPath = getOutPath(ma);
    if (currentMachiAza && (currentMachiAza.machiaza_id !== ma.machiaza_id || currentMachiAza.lg_code !== ma.lg_code)) {
      if (currentRsdtList.length > 0) {
        apiData.push({
          machiAza: rawToMachiAza(currentMachiAza),
          rsdts: currentRsdtList,
        });
      }
      currentMachiAza = ma;
      currentRsdtList = [];
    }
    if (lastOutPath !== thisOutPath && lastOutPath !== undefined) {
      log.lines.push(await outputRsdtData(outDir, lastOutPath, apiData));
      apiData = [];
    }
    if (lastOutPath !== thisOutPath) {
      lastOutPath = thisOutPath;
    }
    if (!currentMachiAza) {
      currentMachiAza = ma;
    }

    currentRsdtList.push({
      blk_num: raw.blk_num === '' ? undefined : raw.blk_num,
      rsdt_num: raw.rsdt_num,
      rsdt_num2: raw.rsdt_num2 === '' ? undefined : raw.rsdt_num2,
      point: 'rep_srid' in raw ? projectABRData(raw) : undefined,
    });
  }
  if (currentMachiAza && currentRsdtList.length > 0) {
    apiData.push({
      machiAza: rawToMachiAza(currentMachiAza),
      rsdts: currentRsdtList,
    });
  }
  if (lastOutPath) {
    log.lines.push(await outputRsdtData(outDir, lastOutPath, apiData));
  }
  return log;
}

async function main(argv: string[]) {
  const outDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  fs.mkdirSync(outDir, { recursive: true });

  // 00 が lgCodes から選んだ都道府県(マニフェストに町字マスターがある都道府県)を処理する。
  // 町字マスターは各ワーカーが都道府県ごとに読む
  const manifest = await loadManifest();
  const tasks: RsdtPrefTask[] = prefCodesInManifest(manifest).map((prefCode) => ({ prefCode, outDir }));
  // 住居表示の zip の大きい都道府県から配る
  const zipSize = (task: RsdtPrefTask) => {
    const file = findManifestFile(manifest, 'rsdt', { prefCode: task.prefCode });
    if (!file) { return 0; }
    try {
      return fs.statSync(cachedFilePath(file.path)).size;
    } catch {
      return 0;
    }
  };
  const orderedTasks = orderTasksBySize(tasks, zipSize);
  const weights = new Map(orderedTasks.map((task) => [task, zipSize(task)]));
  const progress = new TaskProgress([...weights.values()], '都道府県', stdoutProgressOutput());
  let summary: string;
  try {
    await runInWorkerPool<RsdtPrefTask, WorkerLog>(
      new URL('./03_rsdt_worker.ts', import.meta.url),
      orderedTasks,
      {
        onSettled: (log, task) => {
          progress.print(log);
          progress.taskDone(weights.get(task) ?? 0, prefectureName(task.prefCode));
        },
      },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`住居表示を出力しました (${summary})`);
}

export default main;
