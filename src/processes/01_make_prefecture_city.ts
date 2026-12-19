import fs from 'node:fs';
import path from 'node:path';

import { parseCSVForKey } from '../lib/abr_reader.js';
import { CityApi, PrefectureApi, SingleCity, SinglePrefecture, SourcesApi } from '../data.js';
import { loadManifest } from '../lib/manifest.js';
import { buildTime, computeSourceVersion } from '../lib/source_version.js';
import { makeMeta } from '../lib/build_meta.js';
import { projectABRData } from '../lib/proj.js';
import { CityData, CityPosData, mergeCityData } from '../lib/abr_data/city.js';
import { mergePrefectureData, PrefData, PrefPosData } from '../lib/abr_data/prefecture.js';

function outputCityData(outDir: string, prefName: string, apiData: CityApi, prefectureApi: PrefectureApi) {
  // 政令都市の「区名」が無い場合は出力から除外する
  const filteredApiData = apiData.data.filter((city) => {
    return (
      // 区名がある場合はそのまま出力
      city.ward !== undefined ||
      // 区名が無い場合は、同じ市区町村名で区名があるデータが無いか確認（ある＝政令都市のため、出力しない。ない＝政令都市ではない）
      apiData.data.filter((c2) => c2.city === city.city).every((c2) => c2.ward === undefined)
    );
  });
  apiData.data = filteredApiData;

  prefectureApi.data.find((pref) => pref.pref === prefName)!.cities = filteredApiData;

  const outFile = path.join(outDir, 'ja', `${prefName}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(apiData));
  console.log(`${prefName.padEnd(4, '　')}: ${filteredApiData.length.toString(10).padEnd(3, ' ')} 件の市区町村を出力した`);
}

async function main(argv: string[]) {
  // ビルド時刻と元データの版は最初に一度だけ決め、書き出す全ファイルで同じ meta を使う
  const manifest = await loadManifest();
  const meta = makeMeta(buildTime(), computeSourceVersion(manifest.files));
  const outDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  fs.mkdirSync(outDir, { recursive: true });

  const [
    prefMain,
    prefPos,

    main,
    pos,
  ] = await Promise.all([
    parseCSVForKey<PrefData>('pref'), // 全国 都道府県マスター
    parseCSVForKey<PrefPosData>('pref_pos'), // 全国 都道府県マスター位置参照拡張

    parseCSVForKey<CityData>('city'), // 全国 市区町村マスター
    parseCSVForKey<CityPosData>('city_pos'), // 全国 市区町村マスター位置参照拡張
  ]);
  const rawData = mergeCityData(main, pos);

  const prefApiData: SinglePrefecture[] = [];
  const rawPrefData = mergePrefectureData(prefMain, prefPos);

  for (const raw of rawPrefData) {
    prefApiData.push({
      code: parseInt(raw.lg_code),
      pref: raw.pref,
      pref_k: raw.pref_kana,
      pref_r: raw.pref_roma,
      point: projectABRData(raw),
      cities: [],
    });
  }

  const prefApi: PrefectureApi = {
    meta,
    data: prefApiData,
  };

  let lastPref: string | undefined = undefined;
  let allCount = 0;
  const processedLgCodes: Set<string> = new Set();
  let apiData: SingleCity[] = [];
  for (const raw of rawData) {
    allCount++;
    if (lastPref !== raw.pref && lastPref !== undefined) {
      const api: CityApi = {
        meta,
        data: apiData,
      };
      outputCityData(outDir, lastPref, api, prefApi);
      apiData = [];
    }
    if (lastPref !== raw.pref) {
      lastPref = raw.pref;
    }
    apiData.push({
      code: parseInt(raw.lg_code),
      county: raw.county === '' ? undefined : raw.county,
      county_k: raw.county_kana === '' ? undefined : raw.county_kana,
      county_r: raw.county_roma === '' ? undefined : raw.county_roma,
      city: raw.city,
      city_k: raw.city_kana,
      city_r: raw.city_roma,
      ward: raw.ward === '' ? undefined : raw.ward,
      ward_k: raw.ward_kana === '' ? undefined : raw.ward_kana,
      ward_r: raw.ward_roma === '' ? undefined : raw.ward_roma,
      point: projectABRData(raw),
    });
    processedLgCodes.add(raw.lg_code);
  }
  if (lastPref) {
    const api: CityApi = {
      meta,
      data: apiData,
    };
    outputCityData(outDir, lastPref, api, prefApi);
  }

  const outFile = path.join(outDir, 'ja.json');
  fs.writeFileSync(outFile, JSON.stringify(prefApi));

  // 使った zip の一覧。パスの昇順に並べる
  const sourcesApi: SourcesApi = {
    meta,
    data: [...manifest.files]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map(({ path, title, last_modified }) => ({ path, title, last_modified })),
  };
  fs.writeFileSync(path.join(outDir, 'sources.json'), JSON.stringify(sourcesApi));

  console.log(`全国: ${allCount} ${processedLgCodes.size} 件の市区町村を出力した`);
}

export default main;
