import fs from 'node:fs';
import path from 'node:path';
import type { Meta, PrefectureApi, SourceVersion } from '../data.js';
import type { Manifest } from './manifest.js';
import { computeSourceVersion } from './source_version.js';

// 01 が ja.json に書いた meta を読み、今のマニフェストと照合する。
// 02 と 10 は、01 と違う元データで出力を作らないようにこれを通す
export async function readBuildMeta(
  outDir: string,
  manifest: Manifest,
): Promise<{ updated: number; built: string; source: SourceVersion }> {
  const jaPath = path.join(outDir, 'ja.json');
  let raw: string;
  try {
    raw = await fs.promises.readFile(jaPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`${jaPath} に meta がありません。01 を先に実行してください`, { cause: err });
    }
    throw err;
  }
  let parsed: Partial<PrefectureApi>;
  try {
    parsed = JSON.parse(raw) as Partial<PrefectureApi>;
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new Error(`${jaPath} を読めません(JSON として壊れています)。01 を先に実行してください`, { cause: err });
    }
    throw err;
  }
  const meta = parsed.meta;
  if (meta?.updated === undefined || meta.built === undefined || meta.source === undefined) {
    throw new Error(`${jaPath} の meta に updated・built・source がそろっていません。01 を先に実行してください`);
  }
  if (computeSourceVersion(manifest.files).digest !== meta.source.digest) {
    throw new Error('マニフェストが 01 の実行後に変わっています。01 からやり直してください');
  }
  // code を数値で書いていた前の版の ja.json を、後の工程で分かりにくいエラーになる前に止める
  const isLgCode = (code: unknown) => typeof code === 'string' && /^\d{6}$/.test(code);
  if (!(parsed.data ?? []).every((pref) => isLgCode(pref.code) && (pref.cities ?? []).every((city) => isLgCode(city.code)))) {
    throw new Error(`${jaPath} の code が 6 桁の文字列ではありません(古い形式です)。01 からやり直してください`);
  }
  return { updated: meta.updated, built: meta.built, source: meta.source };
}

// meta をキーの順(updated, built, source)に組み立てる。source がなければキーごと省く
export function makeMeta(time: { updated: number; built: string }, source?: SourceVersion): Meta {
  const meta: Meta = { updated: time.updated, built: time.built };
  if (source) {
    meta.source = { last_modified: source.last_modified, digest: source.digest };
  }
  return meta;
}
