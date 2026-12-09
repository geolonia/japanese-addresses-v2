import fs from 'node:fs';
import path from 'node:path';

import { cityName, MachiAzaApi, PrefectureApi, prefectureName } from '../data.js';
import { writeFileAtomic } from '../lib/write_file_atomic.js';
import { eStatAdminCode, loadEStatAdminCodes, matchEStatKeyCode, loadEStatBoundary } from '../lib/e_stat_boundary.js';

/**
 * 各町字に、e-Stat の区域のコード (e_stat_key_code) を付けます。同じ名前の区域があればそれを、無ければ代表点を含む区域を使います。
 * 02 で作った町字一覧 (api/ja/{都道府県名}/{市区町村名}.json) を読み、書き戻します。
 * 区域は geolonia/e-stat-boundary-2020 から市区町村ごとに取得します。
 */
async function main(argv: string[]) {
  const apiDir = argv[2] || path.join(import.meta.dirname, '..', '..', 'out', 'api');
  const api = JSON.parse(await fs.promises.readFile(path.join(apiDir, 'ja.json'), 'utf8')) as PrefectureApi;

  const available = await loadEStatAdminCodes();
  let totalTowns = 0;
  let totalKeyed = 0;
  const missingCities: string[] = [];

  for (const pref of api.data) {
    for (const city of pref.cities) {
      const prefName = prefectureName(pref);
      const cName = cityName(city);
      const file = path.join(apiDir, 'ja', prefName, `${cName}.json`);
      let original: string;
      try {
        original = await fs.promises.readFile(file, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw e;
      }

      const maData = JSON.parse(original) as MachiAzaApi;

      const adminCode = eStatAdminCode(city.code);
      // 一覧に無い市区町村 (2020年10月1日より後にできた市区町村など) は、どの町字にも付けない
      const boundary = available.has(adminCode) ? await loadEStatBoundary(adminCode) : undefined;
      if (!boundary) {
        missingCities.push(`${prefName}${cName}`);
      }

      let keyed = 0;
      for (const ma of maData.data) {
        const key = boundary ? matchEStatKeyCode(boundary, ma) : undefined;
        if (key) {
          ma.e_stat_key_code = key;
          keyed++;
        } else {
          delete ma.e_stat_key_code;
        }
      }
      const updated = JSON.stringify(maData);
      // 変わらないファイルは書き換えない
      if (updated !== original) {
        await writeFileAtomic(file, updated);
      }
      console.log(`${prefName.padEnd(4, '　')} ${cName.padEnd(10, '　')}: ${keyed} / ${maData.data.length} 件の町字に e-Stat の区域コードを付けた`);
      totalTowns += maData.data.length;
      totalKeyed += keyed;
    }
  }

  console.log(`全国: ${totalKeyed} / ${totalTowns} 件の町字に e-Stat の区域コードを付けた`);
  if (missingCities.length > 0) {
    console.log(`e-Stat の区域が無い市区町村 (${missingCities.length}): ${missingCities.join(', ')}`);
  }
}

export default main;
