// worker_pool.test.ts から使うテスト用のワーカー
import fs from 'node:fs/promises';
import { getCacheDir } from './abr_cache.js';

export type EchoTask = {
  value: number;
  delayMs?: number;
  /** 指定すると、待ってからこのファイルに value を書く */
  file?: string;
  /** 指定すると、待ってから例外を投げる */
  fail?: boolean;
  /** 指定すると、上限を超えるまでヒープを使う */
  fillHeap?: boolean;
};

export type EchoResult = {
  value: number;
  cacheDir: string | undefined;
  /** ワーカーの中で getCacheDir() が返した値 */
  resolvedCacheDir: string;
};

export default async function echo(task: EchoTask): Promise<EchoResult> {
  if (task.delayMs) {
    await new Promise((resolve) => setTimeout(resolve, task.delayMs));
  }
  if (task.fail) {
    throw new Error(`task ${task.value} failed`);
  }
  if (task.file) {
    await fs.writeFile(task.file, String(task.value));
  }
  if (task.fillHeap) {
    const chunks: number[][] = [];
    for (;;) { chunks.push(Array.from({ length: 1e5 }, (_, i) => i + 0.5)); }
  }
  return { value: task.value, cacheDir: process.env.CACHE_DIR, resolvedCacheDir: getCacheDir() };
}
