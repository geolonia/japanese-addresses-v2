// worker_pool.test.ts から使うテスト用のワーカー
import fs from 'node:fs/promises';

export type EchoTask = {
  value: number;
  delayMs?: number;
  /** 指定すると、待ってからこのファイルに value を書く */
  file?: string;
  /** 指定すると、待ってから例外を投げる */
  fail?: boolean;
};

export type EchoResult = {
  value: number;
  cacheDir: string | undefined;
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
  return { value: task.value, cacheDir: process.env.CACHE_DIR };
}
