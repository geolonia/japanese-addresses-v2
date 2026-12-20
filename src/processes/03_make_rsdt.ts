import fs from 'node:fs';
import path from 'node:path';
import { parseCSVForKey, streamCSVForKey } from '../lib/abr_reader.js';
import { mergeRsdtdspRsdtData, RSDT_COLUMNS, RSDT_POS_COLUMNS, RsdtdspRsdtColumns, RsdtdspRsdtPosColumns } from '../lib/abr_data/rsdtdsp_rsdt.js';
import { BLK_COLUMNS, BLK_POS_COLUMNS, BlkOrRsdtRow, mergeBlkAndRsdtRows, mergeRsdtdspBlkData, RsdtdspBlkColumns, RsdtdspBlkPosColumns } from '../lib/abr_data/rsdtdsp_blk.js';
import { machiAzaName, RsdtApi, SingleRsdt } from '../data.js';
import { projectABRData } from '../lib/proj.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { rawToMachiAza } from './02_machi_aza.js';
import { orderTasksBySize, runInWorkerPool } from '../lib/worker_pool.js';
import { writeFileAtomic } from '../lib/atomic_write.js';
import { cachedFilePath } from '../lib/abr_cache.js';
import { findManifestFile, loadManifest, prefCodesInManifest } from '../lib/manifest.js';
import { emptyWorkerLog, stdoutProgressOutput, TaskProgress, type WorkerLog } from '../lib/progress.js';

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
      lines.push(`${rsdt.blk_num || ''},${rsdt.rsdt_num || ''},${rsdt.rsdt_num2 || ''},${rsdt.point?.[0] || ''},${rsdt.point?.[1] || ''}`);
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
  await writeFileAtomic(outFileTXT, txt.data);

  // const outFilePbf = path.join(outDir, 'ja', outFilename + '.pbf');
  // fs.writeFileSync(outFilePbf, serializeApiDataPbf(apiData));

  return `${outFilename}-住居表示: ${apiData.length.toString(10).padEnd(4, ' ')} 件の町字の住居表示を出力した`;
}

export type RsdtPrefTask = {
  prefCode: string;
  outDir: string;
};

/** ワーカーが市区町村の -住居表示.txt を 1 つ書くたびに本体へ送るもの */
export type RsdtCityDone = {
  lgCode: string;
  /** 進捗行に添える名前。例: 東京都文京区 */
  name: string;
  /** 出力した旨の 1 行 */
  line: string;
};

// 都道府県 1 つ分の住居表示と位置参照を結合した行
export function streamRsdtRows(prefCode: string) {
  const mainStream = streamCSVForKey<RsdtdspRsdtColumns>('rsdt', { prefCode }, RSDT_COLUMNS);
  const posStream = streamCSVForKey<RsdtdspRsdtPosColumns>('rsdt_pos', { prefCode }, RSDT_POS_COLUMNS);
  return mergeRsdtdspRsdtData(mainStream, posStream);
}

// 都道府県 1 つ分の街区と位置参照を結合した行
export function streamBlkRows(prefCode: string) {
  const mainStream = streamCSVForKey<RsdtdspBlkColumns>('blk', { prefCode }, BLK_COLUMNS);
  const posStream = streamCSVForKey<RsdtdspBlkPosColumns>('blk_pos', { prefCode }, BLK_POS_COLUMNS);
  return mergeRsdtdspBlkData(mainStream, posStream);
}

// 突き合わせた 1 行を SingleRsdt にする。街区行は住居番号を省略し、代表点は街区の代表点。
// 街区符号の無い街区(道路方式の町字。全国で 5 件)は照合に使えないので書かない(undefined)
export function toSingleRsdt({ kind, row }: BlkOrRsdtRow): SingleRsdt | undefined {
  if (kind === 'blk' && row.blk_num === '') {
    return undefined;
  }
  const point = 'rep_srid' in row ? projectABRData(row) : undefined;
  if (kind === 'blk') {
    return { blk_num: row.blk_num, point };
  }
  return {
    blk_num: row.blk_num === '' ? undefined : row.blk_num,
    rsdt_num: row.rsdt_num,
    rsdt_num2: row.rsdt_num2 === '' ? undefined : row.rsdt_num2,
    point,
  };
}

// 都道府県 1 つ分の住居表示を、市区町村ごとの -住居表示.txt に書き出す。
// 街区を軸に住居を突き合わせ、各街区の街区行のあとにその街区の住居行を書く。
// 町字はその都道府県の町字マスター(lgCodes で絞った行)から引く。
// 市区町村を 1 つ書くたびに onCity を呼ぶ(ワーカーでは本体に送り、本体が進捗と行を出す)。
// 警告は進捗行に割り込まないよう、返して本体に出させる
export async function processRsdtPref(
  { prefCode, outDir }: RsdtPrefTask,
  onCity: (done: RsdtCityDone) => void = () => {},
): Promise<WorkerLog> {
  const log = emptyWorkerLog();
  const machiAzaRows = await parseCSVForKey<MachiAzaData>('town', { prefCode });
  if (machiAzaRows.length === 0) {
    return log;
  }
  const machiAzaDataByCode = new Map(machiAzaRows.map((city) => [
    `${city.lg_code}|${city.machiaza_id}`,
    city
  ]));

  let orphanRsdtCount = 0;
  const rawData = mergeBlkAndRsdtRows(streamBlkRows(prefCode), streamRsdtRows(prefCode), () => { orphanRsdtCount++; });

  let lastOutPath: string | undefined = undefined;
  let lastMachiAza: MachiAzaData | undefined = undefined;
  const flush = async (ma: MachiAzaData, outPath: string, data: RsdtApi) => {
    const line = await outputRsdtData(outDir, outPath, data);
    onCity({ lgCode: ma.lg_code, name: `${ma.pref}${ma.county}${ma.city}${ma.ward}`, line });
  };

  let apiData: RsdtApi = [];
  let currentRsdtList: SingleRsdt[] = [];
  let currentMachiAza: MachiAzaData | undefined = undefined;
  for await (const merged of rawData) {
    const rsdt = toSingleRsdt(merged);
    if (!rsdt) {
      continue;
    }
    const raw = merged.row;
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
      await flush(lastMachiAza!, lastOutPath, apiData);
      apiData = [];
    }
    if (lastOutPath !== thisOutPath) {
      lastOutPath = thisOutPath;
      lastMachiAza = ma;
    }
    if (!currentMachiAza) {
      currentMachiAza = ma;
    }

    currentRsdtList.push(rsdt);
  }
  if (currentMachiAza && currentRsdtList.length > 0) {
    apiData.push({
      machiAza: rawToMachiAza(currentMachiAza),
      rsdts: currentRsdtList,
    });
  }
  if (lastOutPath) {
    await flush(lastMachiAza!, lastOutPath, apiData);
  }
  if (orphanRsdtCount > 0) {
    log.warnings.push(`都道府県 ${prefCode}: 街区マスターに無い街区の住居 ${orphanRsdtCount} 件を、住居行だけで出力した`);
  }
  return log;
}

// 住居表示の .txt が出ると見込む市区町村。住居表示フラグ(rsdt_addr_flg)が 0 でない町字を持つ市区町村。
// フラグとデータは食い違うことがあるので、進捗の分母の見込みにだけ使う
async function expectedRsdtCities(prefCode: string): Promise<Set<string>> {
  const cities = new Set<string>();
  for await (const ma of streamCSVForKey<MachiAzaData>('town', { prefCode }, ['lg_code', 'rsdt_addr_flg'])) {
    if (ma.rsdt_addr_flg !== '0' && ma.rsdt_addr_flg !== '') {
      cities.add(ma.lg_code);
    }
  }
  return cities;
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

  // 進捗は市区町村で数える。都道府県の zip のサイズを、見込んだ市区町村で等分して重みにする
  console.log('事前準備: 町字データを取得中...');
  const plans = new Map<RsdtPrefTask, { expected: Set<string>; cityWeight: number; seen: Set<string> }>();
  const weights: number[] = [];
  for (const task of orderedTasks) {
    const expected = await expectedRsdtCities(task.prefCode);
    const cityWeight = expected.size === 0 ? 0 : zipSize(task) / expected.size;
    plans.set(task, { expected, cityWeight, seen: new Set() });
    for (let i = 0; i < expected.size; i++) weights.push(cityWeight);
  }
  console.log(`事前準備: 町字データを取得しました (${orderedTasks.length} 都道府県)`);

  const progress = new TaskProgress(weights, '市区町村', stdoutProgressOutput());
  let summary: string;
  try {
    await runInWorkerPool<RsdtPrefTask, WorkerLog, RsdtCityDone>(
      new URL('./03_rsdt_worker.ts', import.meta.url),
      orderedTasks,
      {
        onMessage: ({ lgCode, name, line }, task) => {
          const plan = plans.get(task)!;
          plan.seen.add(lgCode);
          progress.log(line);
          if (plan.expected.has(lgCode)) {
            progress.taskDone(plan.cityWeight, name);
          } else {
            // フラグからは見込めなかった市区町村
            progress.extend(1, 0);
            progress.taskDone(0, name);
          }
        },
        // ワーカーの警告を出し、見込んだのに .txt が出なかった市区町村を、都道府県が終わった時点で済みにする
        onSettled: (log, task) => {
          progress.print(log);
          const plan = plans.get(task)!;
          const missing = [...plan.expected].filter((lgCode) => !plan.seen.has(lgCode)).length;
          progress.skip(missing, missing * plan.cityWeight);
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
