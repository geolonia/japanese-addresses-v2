import fs from 'node:fs';
import path from 'node:path';

import { streamCSVForKey } from '../lib/abr_reader.js';
import { MachiAzaApi, SingleMachiAza } from '../data.js';
import { MachiAzaData, MachiAzaPosData } from '../lib/abr_data/machi_aza.js';
import { mergeDataLeftJoin } from '../lib/abr_data/index.js';
import { dedupeAdjacentByKey, mergeMachiAzaMainRow, mergeMachiAzaPosRow } from '../lib/abr_data/machi_aza_dedup.js';
import { rawToMachiAza } from './02_machi_aza.js';
import { prefectureNameCodes } from '../lib/prefecture_name_codes.js';
import { makeMeta, readBuildMeta } from '../lib/build_meta.js';
import { loadManifest } from '../lib/manifest.js';
import { lgCodeMatch, loadSettings } from '../lib/settings.js';
import { runInWorkerPool } from '../lib/worker_pool.js';
import { stdoutProgressOutput, TaskProgress } from '../lib/progress.js';

// mergeDataLeftJoin は第2引数(pos)側のフィールドで第1引数(main)側の
// 同名フィールドを無条件に上書きする。MachiAzaData と MachiAzaPosData は両方とも rsdt_addr_flg を
// 持つため、このヘルパーを挟まないと pos 側の生の(main側と食い違うことが
// ある)フラグが、main 側で dedup 時に結合済みのフラグを黙って
// 上書きしてしまう。そのため JOIN前に pos の全行から rsdt_addr_flg を除去し、
// main 側の値を常に優先させる(重複行に限らず全行に適用する)。
async function* omitPosRsdtFlg(
  source: AsyncIterableIterator<MachiAzaPosData>,
): AsyncIterableIterator<Omit<MachiAzaPosData, 'rsdt_addr_flg'>> {
  for await (const row of source) {
    const { rsdt_addr_flg, ...rest } = row;
    void rsdt_addr_flg;
    yield rest;
  }
}

// 市区町村 1 つ分の JSON を書き、出力した旨の 1 行を返す
async function outputMachiAzaData(
  outDir: string,
  prefName: string,
  cityName: string,
  api: MachiAzaApi,
): Promise<string> {
  const outFile = path.join(outDir, 'ja', prefName, `${cityName}.json`);
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  await fs.promises.writeFile(outFile, JSON.stringify(api));
  return `${prefName}${cityName}: ${api.data.length} 件の町字を出力した`;
}

export type MachiAzaPrefTask = {
  prefName: string;
  prefCode: string;
  outDir: string;
  meta: ReturnType<typeof makeMeta>;
};

/** ワーカーが市区町村の JSON を 1 つ書くたびに本体へ送るもの */
export type MachiAzaCityDone = {
  /** 進捗行に添える名前。例: 宮崎県えびの市 */
  name: string;
  /** 出力した町字の件数 */
  count: number;
  /** 出力した旨の 1 行 */
  line: string;
};

// 都道府県 1 つ分の町字を、市区町村ごとの JSON に書き出す(ワーカーで動く)。
// 市区町村を 1 つ書くたびに onCity を呼ぶ(ワーカーでは本体に送り、本体が進捗と行を出す)
export async function processMachiAzaPref(
  { prefName, prefCode, outDir, meta }: MachiAzaPrefTask,
  onCity: (done: MachiAzaCityDone) => void = () => {},
): Promise<void> {
  const flush = async (cityName: string, data: SingleMachiAza[]) => {
    const line = await outputMachiAzaData(outDir, prefName, cityName, { meta, data });
    onCity({ name: `${prefName}${cityName}`, count: data.length, line });
  };
  const mainStream = dedupeAdjacentByKey(
    streamCSVForKey<MachiAzaData>('town', { prefCode }),
    ['lg_code', 'machiaza_id'],
    mergeMachiAzaMainRow,
    'main',
  );
  const posStream = dedupeAdjacentByKey(
    streamCSVForKey<MachiAzaPosData>('town_pos', { prefCode }),
    ['lg_code', 'machiaza_id'],
    mergeMachiAzaPosRow,
    'pos',
  );
  const rawData = mergeDataLeftJoin(mainStream, omitPosRsdtFlg(posStream), ['lg_code', 'machiaza_id'], 'all');

  let lastLGCode: string | undefined = undefined;
  let lastCityName: string | undefined = undefined;
  let apiData: SingleMachiAza[] = [];
  for await (const raw of rawData) {
    if (lastLGCode !== raw.lg_code && lastLGCode !== undefined) {
      await flush(lastCityName!, apiData);
      apiData = [];
    }
    if (lastLGCode !== raw.lg_code) {
      lastLGCode = raw.lg_code;
      lastCityName = `${raw.county}${raw.city}${raw.ward}`;
    }
    apiData.push(rawToMachiAza(raw));
  }
  if (lastLGCode) {
    await flush(lastCityName!, apiData);
  }
}

// 都道府県 1 つ分で出力すると見込む市区町村の数。町字マスターの lg_code の種類の数
async function expectedCityCount(prefCode: string): Promise<number> {
  const cities = new Set<string>();
  for await (const ma of streamCSVForKey<MachiAzaData>('town', { prefCode }, ['lg_code'])) {
    cities.add(ma.lg_code);
  }
  return cities.size;
}

async function main(argv: string[]) {
  const outDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  // ja.json(01 の出力)がなければ、または今のマニフェストと違えばここで止める
  const { updated, built } = await readBuildMeta(outDir, await loadManifest());
  const meta = makeMeta({ updated, built });
  fs.mkdirSync(outDir, { recursive: true });

  const settings = await loadSettings();
  const tasks: MachiAzaPrefTask[] = [];
  for (const prefName of Object.keys(prefectureNameCodes)) {
    const prefCode = prefectureNameCodes[prefName];
    // settings.lgCodes でフィルタが指定されている場合、該当しない都道府県の処理をスキップする
    if (!lgCodeMatch(settings, `${prefCode}000`)) {
      continue;
    }
    tasks.push({ prefName, prefCode, outDir, meta });
  }

  // 進捗は市区町村で数える。分母は町字マスターの市区町村の数
  const expected = new Map<MachiAzaPrefTask, number>();
  for (const task of tasks) {
    expected.set(task, await expectedCityCount(task.prefCode));
  }
  const seen = new Map<MachiAzaPrefTask, number>();
  const progress = new TaskProgress([...expected.values()].flatMap((n) => new Array<number>(n).fill(1)), '市区町村', stdoutProgressOutput());
  let allCount = 0;
  let summary: string;
  try {
    await runInWorkerPool<MachiAzaPrefTask, void, MachiAzaCityDone>(
      new URL('./02_machi_aza_worker.ts', import.meta.url),
      tasks,
      {
        onMessage: ({ name, count, line }, task) => {
          const n = (seen.get(task) ?? 0) + 1;
          seen.set(task, n);
          allCount += count;
          progress.log(line);
          // 見込みより多かった分は分母を増やす(数え方は同じなので、ふつうは起きない)
          if (n > (expected.get(task) ?? 0)) progress.extend(1, 1);
          progress.taskDone(1, name);
        },
        // 見込んだのに出なかった市区町村を、都道府県が終わった時点で済みにする
        onSettled: (_, task) => {
          const missing = (expected.get(task) ?? 0) - (seen.get(task) ?? 0);
          progress.skip(missing, missing);
        },
      },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`町字を出力しました (${allCount} 町字 / ${summary})`);
}

export default main;
