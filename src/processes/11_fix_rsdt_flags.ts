import fs from 'node:fs';
import path from 'node:path';

import { cityName, MachiAzaApi, machiAzaName, PrefectureApi, prefectureName, SingleCity, SinglePrefecture } from '../data.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { correctRsdtFlagWithAmbiguity, countMachiAzaNames } from './11_rsdt_flags.js';
import { runInWorkerPool } from '../lib/worker_pool.js';
import { stdoutProgressOutput, TaskProgress } from '../lib/progress.js';

export type FixRsdtFlagsTask = {
  pref: SinglePrefecture;
  apiDir: string;
};

export type FixRsdtFlagsResult = {
  /** rsdt を 1 にした町字の数 */
  setTo1: number;
  /** rsdt のキーを消した町字の数 */
  removed: number;
  /** removed のうち、2(混在)を消した町字の数。町字マスターと住居表示のデータの食い違いの目安 */
  removedMixed: number;
};

/** ワーカーが市区町村を 1 つ補正するたびに本体へ送るもの */
export type FixRsdtFlagsCityDone = FixRsdtFlagsResult & {
  /** 進捗行に添える名前。例: 東京都港区 */
  name: string;
};

// 市区町村 1 つ分の町字の rsdt フラグを、-住居表示.txt の実データに合わせて補正する
async function fixCity(pref: SinglePrefecture, city: SingleCity, apiDir: string): Promise<FixRsdtFlagsResult> {
  const prefName = prefectureName(pref);
  const cName = cityName(city);
  const cityPrefix = path.join(apiDir, 'ja', prefName, cName);

  const rsdtHeader = await getRangesFromCSV(`${cityPrefix}-住居表示.txt`);
  const rsdtNames = new Set((rsdtHeader || []).map((h) => h.name));

  let maData: MachiAzaApi;
  try {
    maData = JSON.parse(await fs.promises.readFile(`${cityPrefix}.json`, 'utf8')) as MachiAzaApi;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { setTo1: 0, removed: 0, removedMixed: 0 };
    }
    throw e;
  }

  const nameCounts = countMachiAzaNames(maData.data.map((ma) => machiAzaName(ma)));

  let setTo1 = 0;
  let removed = 0;
  let removedMixed = 0;
  for (const ma of maData.data) {
    const name = machiAzaName(ma);
    const hasRsdtData = rsdtNames.has(name);
    const isAmbiguousName = (nameCounts.get(name) || 0) > 1;
    const result = correctRsdtFlagWithAmbiguity(hasRsdtData, ma.rsdt, isAmbiguousName);
    if (result.correction === 'set_1') {
      setTo1++;
    } else if (result.correction === 'remove') {
      removed++;
      if (ma.rsdt === 2) removedMixed++;
    }
    ma.rsdt = result.rsdt;
  }

  if (setTo1 > 0 || removed > 0) {
    await fs.promises.writeFile(`${cityPrefix}.json`, JSON.stringify(maData));
  }
  return { setTo1, removed, removedMixed };
}

// 都道府県 1 つ分の市区町村を順に補正する(ワーカーで動く)。
// 市区町村を 1 つ補正するたびに onCity を呼ぶ(ワーカーでは本体に送り、本体が進捗と行を出す)
export async function fixPref(
  { pref, apiDir }: FixRsdtFlagsTask,
  onCity: (done: FixRsdtFlagsCityDone) => void = () => {},
): Promise<void> {
  for (const city of pref.cities) {
    const result = await fixCity(pref, city, apiDir);
    onCity({ ...result, name: `${prefectureName(pref)}${cityName(city)}` });
  }
}

async function main(argv: string[]) {
  const apiDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  const jaFile = path.join(apiDir, 'ja.json');
  const api = JSON.parse(fs.readFileSync(jaFile, 'utf-8')) as PrefectureApi;

  const tasks: FixRsdtFlagsTask[] = api.data.map((pref) => ({ pref, apiDir }));
  // 市区町村で数える。ワーカーは ja.json の市区町村を 1 つずつ必ず知らせる
  const progress = new TaskProgress(tasks.flatMap((task) => task.pref.cities.map(() => 1)), '市区町村', stdoutProgressOutput());
  const total: FixRsdtFlagsResult = { setTo1: 0, removed: 0, removedMixed: 0 };
  const formatCounts = (r: FixRsdtFlagsResult) => `1 にした ${r.setTo1} 町字 / 消した ${r.removed} 町字 (うち 2 が ${r.removedMixed})`;
  let summary: string;
  try {
    await runInWorkerPool<FixRsdtFlagsTask, void, FixRsdtFlagsCityDone>(
      new URL('./11_fix_rsdt_flags_worker.ts', import.meta.url),
      tasks,
      {
        onMessage: ({ name, ...result }) => {
          const { setTo1, removed, removedMixed } = result;
          total.setTo1 += setTo1;
          total.removed += removed;
          total.removedMixed += removedMixed;
          // 補正の無い市区町村は行を出さない(全国で 1,900 行ほどになるため)
          if (setTo1 > 0 || removed > 0) {
            progress.log(`${name}: rsdt を ${formatCounts(result)}`);
          }
          progress.taskDone(1, name);
        },
      },
    );
  } finally {
    // 失敗しても進捗行を消してからエラーを出す
    summary = progress.finish();
  }
  console.log(`rsdt を補正しました (${formatCounts(total)} / ${summary})`);
}

export default main;
