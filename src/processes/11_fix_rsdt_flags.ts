import fs from 'node:fs';
import path from 'node:path';

import { cityName, MachiAzaApi, machiAzaName, PrefectureApi, prefectureName, SingleCity, SinglePrefecture } from '../data.js';
import { getRangesFromCSV } from './10_refresh_csv_ranges.js';
import { correctRsdtFlagWithAmbiguity, countMachiAzaNames } from './11_rsdt_flags.js';
import { runInWorkerPool } from '../lib/worker_pool.js';

export type FixRsdtFlagsTask = {
  pref: SinglePrefecture;
  apiDir: string;
};

export type FixRsdtFlagsResult = {
  toTrue: number;
  toFalse: number;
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
      return { toTrue: 0, toFalse: 0 };
    }
    throw e;
  }

  const nameCounts = countMachiAzaNames(maData.data.map((ma) => machiAzaName(ma)));

  let toTrue = 0;
  let toFalse = 0;
  for (const ma of maData.data) {
    const name = machiAzaName(ma);
    const hasRsdtData = rsdtNames.has(name);
    const isAmbiguousName = (nameCounts.get(name) || 0) > 1;
    const result = correctRsdtFlagWithAmbiguity(hasRsdtData, ma.rsdt, isAmbiguousName);
    if (result.correction === 'to_true') {
      toTrue++;
    } else if (result.correction === 'to_false') {
      toFalse++;
    }
    ma.rsdt = result.rsdt;
  }

  if (toTrue > 0 || toFalse > 0) {
    await fs.promises.writeFile(`${cityPrefix}.json`, JSON.stringify(maData));
  }

  console.log(`${prefName.padEnd(4, '　')} ${cName.padEnd(10, '　')}: true化 ${toTrue} 件 / false化 ${toFalse} 件`);
  return { toTrue, toFalse };
}

// 都道府県 1 つ分の市区町村を順に補正する(ワーカーで動く)
export async function fixPref({ pref, apiDir }: FixRsdtFlagsTask): Promise<FixRsdtFlagsResult> {
  const total: FixRsdtFlagsResult = { toTrue: 0, toFalse: 0 };
  for (const city of pref.cities) {
    const { toTrue, toFalse } = await fixCity(pref, city, apiDir);
    total.toTrue += toTrue;
    total.toFalse += toFalse;
  }
  return total;
}

async function main(argv: string[]) {
  const apiDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  const jaFile = path.join(apiDir, 'ja.json');
  const api = JSON.parse(fs.readFileSync(jaFile, 'utf-8')) as PrefectureApi;

  const results = await runInWorkerPool<FixRsdtFlagsTask, FixRsdtFlagsResult>(
    new URL('./11_fix_rsdt_flags_worker.ts', import.meta.url),
    api.data.map((pref) => ({ pref, apiDir })),
  );
  const totalToTrue = results.reduce((sum, r) => sum + r.toTrue, 0);
  const totalToFalse = results.reduce((sum, r) => sum + r.toFalse, 0);

  console.log(`全国: true化 ${totalToTrue} 件 / false化 ${totalToFalse} 件`);
}

export default main;
