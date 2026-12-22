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

// mergeDataLeftJoin は第2引数(pos)側のフィールドで第1引数(main)側の
// 同名フィールドを無条件に上書きする。MachiAzaData と MachiAzaPosData は両方とも rsdt_addr_flg を
// 持つため、このヘルパーを挟まないと pos 側の生の(main側と食い違うことが
// ある)フラグが、main 側で dedup 時に正しくOR結合済みのフラグを黙って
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

async function outputMachiAzaData(
  outDir: string,
  prefName: string,
  cityName: string,
  api: MachiAzaApi,
): Promise<number> {
  const outFile = path.join(outDir, 'ja', prefName, `${cityName}.json`);
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  await fs.promises.writeFile(outFile, JSON.stringify(api));
  console.log(`${prefName.padEnd(4, '　')} ${cityName.padEnd(10, '　')}: ${api.data.length.toString(10).padEnd(4, ' ')} 件の町字を出力した`);
  return api.data.length;
}

export type MachiAzaPrefTask = {
  prefName: string;
  prefCode: string;
  outDir: string;
  meta: ReturnType<typeof makeMeta>;
};

// 都道府県 1 つ分の町字を、市区町村ごとの JSON に書き出す(ワーカーで動く)。出力した町字の件数を返す
export async function processMachiAzaPref({ prefName, prefCode, outDir, meta }: MachiAzaPrefTask): Promise<number> {
  let count = 0;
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
      const api: MachiAzaApi = { meta, data: apiData };
      count += await outputMachiAzaData(outDir, prefName, lastCityName!, api);
      apiData = [];
    }
    if (lastLGCode !== raw.lg_code) {
      lastLGCode = raw.lg_code;
      lastCityName = `${raw.county}${raw.city}${raw.ward}`;
    }
    apiData.push(rawToMachiAza(raw));
  }
  if (lastLGCode) {
    const api: MachiAzaApi = { meta, data: apiData };
    count += await outputMachiAzaData(outDir, prefName, lastCityName!, api);
  }
  return count;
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

  const counts = await runInWorkerPool<MachiAzaPrefTask, number>(
    new URL('./02_machi_aza_worker.ts', import.meta.url),
    tasks,
  );
  const allCount = counts.reduce((a, b) => a + b, 0);
  console.log(`全国: ${allCount} 件の町字を出力した`);
}

export default main;
