import fs from 'node:fs';
import path from 'node:path';

// 同じディレクトリの一時ファイルに書いてから rename する。途中で強制終了(SIGKILL など)されても、
// 正式な名前の書きかけのファイルは残らない。
// 一時ファイルの名前は固定にする。強制終了で残っても、次に同じファイルを書くときに上書きされて消える。
// そのため、同じファイルを同時に 2 か所から書いてはいけない(03・04 は 1 市区町村を 1 タスクで書く)
export async function writeFileAtomic(filePath: string, data: Buffer | string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fs.promises.writeFile(tmpPath, data);
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true });
    throw err;
  }
}
