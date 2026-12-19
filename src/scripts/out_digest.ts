// out/api などの出力ディレクトリの全ファイルについて、`<相対パス>\t<sha256>` をパス順に出す。
// ビルドごとに変わる meta.updated / meta.built は除いてからハッシュを取るので、
// 新旧の出力を `diff` で比べるとファイル単位の差分だけが出る。
//
// 使い方: npx tsx src/scripts/out_digest.ts <dir> > digest.tsv

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function normalizeForDigest(relPath: string, content: Buffer): Buffer {
  if (!relPath.endsWith('.json')) {
    return content;
  }
  const json = JSON.parse(content.toString('utf8')) as unknown;
  if (typeof json !== 'object' || json === null || !('meta' in json)) {
    return content;
  }
  const meta = (json as { meta: unknown }).meta;
  if (typeof meta !== 'object' || meta === null) {
    return content;
  }
  delete (meta as Record<string, unknown>).updated;
  delete (meta as Record<string, unknown>).built;
  return Buffer.from(JSON.stringify(json), 'utf8');
}

async function main(dir: string) {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  const relPaths = entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
  for (const relPath of relPaths) {
    const content = await fs.readFile(path.join(dir, relPath));
    const hash = crypto.createHash('sha256').update(normalizeForDigest(relPath, content)).digest('hex');
    process.stdout.write(`${relPath}\t${hash}\n`);
  }
}

if (import.meta.filename === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('使い方: npx tsx src/scripts/out_digest.ts <dir>');
    process.exit(1);
  }
  await main(dir);
}
