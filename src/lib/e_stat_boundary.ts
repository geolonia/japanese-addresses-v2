import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Feature, FeatureCollection, Polygon } from 'geojson';

import type { SingleMachiAza } from '../data.js';

import { getCacheDir, USER_AGENT } from './fetch_tools.js';
import { fetchWithRetry } from './fetch_with_retry.js';
import { writeFileAtomic } from './write_file_atomic.js';

/** 配信元。E_STAT_BOUNDARY_BASE_URL で変えられる（手元で作った docs/ を http-server で配信して使うときなど）。 */
const DEFAULT_BASE_URL = 'https://cdn.geolonia.com/e-stat-boundary-2020';

/**
 * geolonia/e-stat-boundary-2020 が配信する、市区町村ごとの町丁・字の区域。
 * 出典は e-Stat の「令和2年国勢調査 小地域（町丁・字等別）境界データ」。
 * @see https://github.com/geolonia/e-stat-boundary-2020
 */
export type EStatAreaProperties = {
  /** 区域のコード。国勢調査の小地域集計の表と結び付けるキー */
  KEY_CODE: string;
  /** 町丁・字の名前。名前の無い区域は空文字 */
  S_NAME: string;
  /** 8101 は町丁・字、8154 は水面調査区 */
  HCODE: string;
};
export type EStatArea = Feature<Polygon, EStatAreaProperties>;
export type EStatBoundary = FeatureCollection<Polygon, EStatAreaProperties>;

/** 町丁・字を表す HCODE */
const HCODE_TOWN = '8101';

/**
 * KEY_CODE が小地域（町丁・字）まで表しているか。都道府県（2 桁）や市区町村（5 桁）までしか無い区域は、
 * どの町丁・字にも属さない部分（所属の決まっていない島など）で、同じ KEY_CODE が広い範囲に散らばる。
 */
function hasSmallArea(keyCode: string): boolean {
  return keyCode.length > 5;
}

/** 偶奇判定で、点がリングの内側にあるか。辺の上の点の扱いは決めていない。 */
function inRing([x, y]: [number, number], ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function inPolygon(point: [number, number], polygon: Polygon): boolean {
  const [outer, ...holes] = polygon.coordinates;
  return inRing(point, outer) && !holes.some((hole) => inRing(point, hole));
}

/**
 * 点を含む町丁・字の区域の KEY_CODE を返します。水面調査区と、小地域のコードが無い区域は対象にしません。
 * 名前 (S_NAME) が空の区域でも、小地域のコードがあれば対象にします。
 * どの区域にも入らなければ undefined を返します。
 * @param boundary 市区町村の町丁・字の区域
 * @param point 経度・緯度
 */
export function findEStatKeyCode(boundary: EStatBoundary, point: [number, number]): string | undefined {
  const hit = boundary.features.find((f) => isTownArea(f) && inPolygon(point, f.geometry));
  return hit?.properties.KEY_CODE;
}

/** 名前の比較用。全角・半角と、ヶ・ケ、ヵ・カの違いをそろえる */
function normalizeName(name: string): string {
  return name.normalize('NFKC').replace(/[ヶヵ]/g, (c) => (c === 'ヶ' ? 'ケ' : 'カ'));
}

function isTownArea(f: EStatArea): boolean {
  return f.properties.HCODE === HCODE_TOWN && hasSmallArea(f.properties.KEY_CODE);
}

/**
 * 町字に対応する町丁・字の区域の KEY_CODE を返します。
 *
 * 1. 同じ名前 (S_NAME) の区域があれば、そのコードを返します。名前は、大字・町と丁目と小字を続けたもので比べ、
 *    一致する区域が無く小字があれば、大字・町と丁目までで比べます。ただし、代表点がその名前で始まる区域
 *    （同じ大字・町の中のより細かい区域）にあれば、そちらを返します。
 *    同じ名前で別の KEY_CODE の区域が複数あれば、代表点を含むものを返します。
 * 2. 同じ名前の区域が無い（または複数あってどれも代表点を含まない）ときは、代表点を含む区域のコードを返します。
 *
 * 代表点だけで選ぶと、代表点が隣の区域（川の区域など）に落ちた町字に、隣の区域のコードが付くため、名前を優先します。
 * @param boundary 市区町村の町丁・字の区域
 * @param town 町字
 */
export function matchEStatKeyCode(
  boundary: EStatBoundary,
  town: Pick<SingleMachiAza, 'oaza_cho' | 'chome' | 'koaza' | 'point'>,
): string | undefined {
  const point = town.point;
  const byPoint = () => (point ? boundary.features.find((f) => isTownArea(f) && inPolygon(point, f.geometry)) : undefined);
  const base = normalizeName(`${town.oaza_cho || ''}${town.chome || ''}`);

  const names = town.koaza ? [base + normalizeName(town.koaza), base] : [base];
  for (const [i, name] of names.entries()) {
    if (name === '') {
      continue;
    }
    const same = boundary.features.filter((f) => isTownArea(f) && normalizeName(f.properties.S_NAME) === name);
    const keys = new Set(same.map((f) => f.properties.KEY_CODE));
    if (keys.size === 0) {
      continue;
    }
    // 小字の名前の区域が無く、代表点が同じ大字・町の中のより細かい区域（「大字昆布森村字伏古」など）にあれば、そちらを使う
    if (i > 0) {
      const hit = byPoint();
      if (hit && normalizeName(hit.properties.S_NAME).startsWith(name)) {
        return hit.properties.KEY_CODE;
      }
    }
    if (keys.size === 1) {
      return [...keys][0];
    }
    const hit = point && same.find((f) => inPolygon(point, f.geometry));
    if (hit) {
      return hit.properties.KEY_CODE;
    }
    break;
  }
  return byPoint()?.properties.KEY_CODE;
}

/**
 * 全国地方公共団体コード（6 桁、末尾は検査数字）から、e-Stat の市区町村コード（5 桁）を返します。
 * @param lgCode `SingleCity.code` などの数値
 */
export function eStatAdminCode(lgCode: number): string {
  return lgCode.toString().padStart(6, '0').slice(0, 5);
}

function baseUrl(): string {
  return process.env.E_STAT_BOUNDARY_BASE_URL || DEFAULT_BASE_URL;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetchWithRetry(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url}: HTTP ${res.status}: ${res.statusText}`);
  }
  return res.text();
}

/**
 * 区域のファイルがある市区町村コード (5 桁) の一覧を index.json から取得します。
 * 配信元の CDN は、無いファイルに 404 ではなく 403 を返すので、ファイルの有無はこの一覧で判断します。
 */
export async function loadEStatAdminCodes(): Promise<Set<string>> {
  const url = `${baseUrl()}/index.json`;
  const index = JSON.parse(await fetchText(url)) as { admins?: unknown };
  if (!Array.isArray(index.admins) || !index.admins.every((a) => typeof a === 'string')) {
    throw new Error(`${url}: index.json does not have an admins array of strings`);
  }
  return new Set(index.admins);
}

/**
 * 市区町村の町丁・字の区域を取得します。取得したファイルは CACHE_DIR に取得元ごとに保存し、次からはそこから読みます。
 * 取得に失敗したら例外にします。ファイルがあるかどうかは、先に loadEStatAdminCodes で確かめてください。
 * @param adminCode e-Stat の市区町村コード（5 桁）
 */
export async function loadEStatBoundary(adminCode: string): Promise<EStatBoundary> {
  // 取得元 (E_STAT_BOUNDARY_BASE_URL) を変えたときに、前の取得元のファイルを使わないよう、取得元ごとに分ける
  const source = crypto.createHash('sha256').update(baseUrl()).digest('hex').slice(0, 16);
  const cacheFile = path.join(getCacheDir(), 'e_stat_boundary', source, `${adminCode}.json`);
  if (fs.existsSync(cacheFile)) {
    return JSON.parse(await fs.promises.readFile(cacheFile, 'utf8')) as EStatBoundary;
  }
  const text = await fetchText(`${baseUrl()}/${adminCode.slice(0, 2)}/${adminCode}.json`);
  const boundary = JSON.parse(text) as EStatBoundary;
  await fs.promises.mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFileAtomic(cacheFile, text);
  return boundary;
}
