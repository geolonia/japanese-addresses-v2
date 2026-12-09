import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 同じディレクトリの一時ファイルに全部書いてから rename で置き換えます。
 * 途中でプロセスが落ちても、書きかけのファイルが file の名前で残ることはありません。
 */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, file);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true });
    throw e;
  }
}
