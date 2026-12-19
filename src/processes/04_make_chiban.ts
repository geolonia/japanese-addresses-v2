#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

import cliProgress from 'cli-progress';

import { hasSourceFile, parseCSVForKey, streamCSVForKey } from '../lib/abr_reader.js';
import { machiAzaName, SingleChiban, SingleMachiAza } from '../data.js';
import { projectABRData } from '../lib/proj.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';
import { rawToMachiAza } from './02_machi_aza.js';
import { CHIBAN_COLUMNS, CHIBAN_POS_COLUMNS, ChibanColumns, ChibanPosColumns } from '../lib/abr_data/chiban.js';
import { mergeDataLeftJoin } from '../lib/abr_data/index.js';

const HEADER_CHUNK_SIZE = 50_000;
const DEFAULT_CONCURRENCY = 4;

// 不正値をそのまま使うと main 内の `executing.size >= CONCURRENCY` が常に false になり
// 同時実行数の上限が消えて、全市区町村の processCity が一斉に走ってしまう
// (8GB ヒープでも足りない)。0 や負値は逆に毎回待機して直列化する。
// parseInt は末尾の不正文字を切り捨てるため ('1000workers' → 1000、'1.5' → 1)、
// 全体が正の整数であることを正規表現で確かめてから Number で変換する。
// 桁数が多すぎる入力は Number が Infinity を返し (`'9'.repeat(400)` など)、
// `Infinity > 0` は真なので上限消滅と同じ結果になる。isSafeInteger で弾く。
export function resolveConcurrency(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? '';
  if (!/^\d+$/.test(trimmed)) {
    return DEFAULT_CONCURRENCY;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_CONCURRENCY;
}

const CONCURRENCY = resolveConcurrency(process.env.CHIBAN_CONCURRENCY);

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

async function outputChibanData(outDir: string, outFilename: string, apiData: ChibanApi) {
  if (apiData.length === 0) {
    return;
  }

  const outFileTXT = path.join(outDir, 'ja', outFilename + '-地番.txt');
  const txt = serializeApiDataTxt(apiData);
  await fs.promises.mkdir(path.dirname(outFileTXT), { recursive: true });
  await fs.promises.writeFile(outFileTXT, txt.data);

  console.log(`${outFilename}: ${apiData.length.toString(10).padEnd(4, ' ')} 件の町字の地番を出力した`);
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

async function processCity(
  ma: MachiAzaData,
  machiAzaDataByCode: Map<string, MachiAzaData>,
  outDir: string,
): Promise<void> {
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
    console.error(`Insufficient data found for ${searchQuery} (地番マスター)`);
    return;
  }

  if (!hasChibanPos) {
    // 位置参照拡張が配信されていない市区町村もあるため、座標なしで続行する
    console.warn(`「${area} 地番マスター位置参照拡張」は配信されていないため、座標なしで出力します`);
  }

  const rawData = streamChibanRows(lgCode, hasChibanPos);

  let currentMachiAza: MachiAzaData | undefined = undefined;
  const apiData: ChibanApi = [];
  let currentChibanList: SingleChiban[] = [];
  for await (const raw of rawData) {
    const maEntry = machiAzaDataByCode.get(`${raw.lg_code}|${raw.machiaza_id}`);
    if (!maEntry) {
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
  await outputChibanData(outDir, path.join(
    ma.pref,
    `${ma.county}${ma.city}${ma.ward}`,
  ), apiData);
}

// items を最大 concurrency 個まで並行して worker に流す。
// worker が reject したら、実行中の worker を待ってから最初の例外を投げ直す。
// ここで待たずに抜けると、呼び出し元 (src/04_make_chiban.ts) の process.exit(1) が
// 書き込み中の -地番.txt を切り捨て、ヘッダーだけが揃った壊れたファイルが残る。
// その状態で 10_refresh_csv_ranges を通すと実体の無い領域を指す csv_ranges ができる。
// 失敗以降の市区町村を起動しない (= 中断する) 方針は変えない。全国分が欠けたまま
// 完走するほうが気付きにくいため。
export async function runWithConcurrency<T>(
  items: Iterable<T>,
  concurrency: number,
  worker: (item: T) => Promise<void>,
  onSettled?: () => void,
): Promise<void> {
  const executing = new Set<Promise<void>>();
  try {
    for (const item of items) {
      const p: Promise<void> = worker(item)
        .finally(() => {
          executing.delete(p);
          onSettled?.();
        });
      executing.add(p);
      if (executing.size >= concurrency) {
        await Promise.race(executing);
      }
    }
    await Promise.all(executing);
  } catch (e) {
    // 失敗した worker は .finally で executing から外れているため、ここで待つのは
    // 実行中の残りだけ。allSettled は追加の失敗でも reject しないので、
    // 最初の例外をそのまま投げ直せる。
    await Promise.allSettled(executing);
    throw e;
  }
}

async function main(argv: string[]) {
  const outDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  fs.mkdirSync(outDir, { recursive: true });

  console.log('事前準備: 町字データを取得中...');
  const machiAzaData = await parseCSVForKey<MachiAzaData>('town_all'); // 市区町村 & 町字
  const machiAzaDataByCode = new Map(machiAzaData.map((ma) => [
    `${ma.lg_code}|${ma.machiaza_id}`,
    ma
  ]));

  // One representative entry per lg_code, in encounter order.
  const seenLgCodes = new Set<string>();
  const machiAzas: MachiAzaData[] = [];
  for (const ma of machiAzaData) {
    if (seenLgCodes.has(ma.lg_code)) continue;
    seenLgCodes.add(ma.lg_code);
    machiAzas.push(ma);
  }
  console.log('事前準備: 町字データを取得しました');

  const progress = new cliProgress.SingleBar({
    format: ' {bar} {percentage}% | ETA: {eta_formatted} | {value}/{total}',
    barCompleteChar: '█',
    barIncompleteChar: '░',
    etaBuffer: 30,
    fps: 2,
    // No-TTY output is required for CI/CD environments
    noTTYOutput: true,
  });
  progress.start(machiAzas.length, 0);
  try {
    await runWithConcurrency(
      machiAzas,
      CONCURRENCY,
      (ma) => processCity(ma, machiAzaDataByCode, outDir),
      () => progress.increment(),
    );
  } finally {
    progress.stop();
  }
}

export default main;
