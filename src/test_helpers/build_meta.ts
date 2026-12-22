import fs from 'node:fs';
import path from 'node:path';

import type { Manifest } from '../lib/manifest.js';
import { makeMeta } from '../lib/build_meta.js';
import { buildTime, computeSourceVersion } from '../lib/source_version.js';

// テスト用に、01 が書く ja.json(meta のみ)を outDir に作る。
// 元データの版は cacheDir/manifest.json から計算する
export function writeTestJaJson(outDir: string, cacheDir: string, updated: number): void {
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(cacheDir, 'manifest.json'), 'utf-8')) as Manifest;
  const meta = makeMeta(buildTime(updated * 1000), computeSourceVersion(manifest.files));
  fs.writeFileSync(path.join(outDir, 'ja.json'), JSON.stringify({ meta, data: [] }));
}
