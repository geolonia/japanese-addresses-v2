import { createHash } from 'node:crypto';
import type { SourceVersion } from '../data.js';
import type { ManifestFile } from './manifest.js';

const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// 元データの zip の版を計算する。
// last_modified は最大値、digest は「path\t更新時刻(epoch 秒)\n」をパスの昇順に連結した sha256
export function computeSourceVersion(files: ReadonlyArray<{ path: string; last_modified: string }>): SourceVersion {
  if (files.length === 0) {
    throw new Error('元データの zip が 1 件もないため、版を計算できません');
  }
  let maxMs = -Infinity;
  const lines: { path: string; line: string }[] = [];
  for (const file of files) {
    const ms = Date.parse(file.last_modified);
    if (Number.isNaN(ms)) {
      throw new Error(`${file.path} の last_modified を日時として読めません: ${file.last_modified}`);
    }
    maxMs = Math.max(maxMs, ms);
    lines.push({ path: file.path, line: `${file.path}\t${Math.floor(ms / 1000)}\n` });
  }
  lines.sort(byPath);
  const digest = createHash('sha256')
    .update(lines.map((l) => l.line).join(''), 'utf8')
    .digest('hex');
  return { last_modified: new Date(maxMs).toISOString(), digest };
}

// 1 つの市区町村の出力に関わる zip を選ぶ(全国単位は含めない)。パスの昇順で返す
export function selectCitySourceFiles(
  files: ReadonlyArray<ManifestFile>,
  lgCode: string,
  outputs: { hasRsdt: boolean; hasChiban: boolean },
): ManifestFile[] {
  const prefCode = lgCode.slice(0, 2);
  const find = (key: ManifestFile['key']): ManifestFile | undefined =>
    files.find((f) => f.key === key && (f.lg_code !== undefined ? f.lg_code === lgCode : f.pref_code === prefCode));
  const require = (key: ManifestFile['key']): ManifestFile => {
    const file = find(key);
    if (!file) throw new Error(`${lgCode} の ${key} がマニフェストにありません(前のビルドの .txt が残っている場合は削除してください)`);
    return file;
  };

  const selected = [require('town'), require('town_pos')];
  // -住居表示.txt は住居と街区の両方から作る
  if (outputs.hasRsdt) selected.push(require('rsdt'), require('rsdt_pos'), require('blk'), require('blk_pos'));
  if (outputs.hasChiban) {
    selected.push(require('parcel'));
    // 地番の位置参照は市区町村によってはないので、あれば加える
    const pos = find('parcel_pos');
    if (pos) selected.push(pos);
  }
  return selected.sort(byPath);
}

// meta の updated(epoch 秒)と built(ISO 8601)。同じ時刻から作る
export function buildTime(nowMs: number = Date.now()): { updated: number; built: string } {
  const updated = Math.floor(nowMs / 1000);
  return { updated, built: new Date(updated * 1000).toISOString() };
}
