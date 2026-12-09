import assert from 'node:assert';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { writeFileAtomic } from './write_file_atomic.js';

await test.describe('writeFileAtomic', async () => {
  await test('内容を書き、一時ファイルを残さない', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'write-file-atomic-'));
    try {
      const file = path.join(dir, 'a.json');
      await fs.writeFile(file, 'old');
      await writeFileAtomic(file, 'new');
      assert.strictEqual(await fs.readFile(file, 'utf8'), 'new');
      assert.deepStrictEqual(await fs.readdir(dir), ['a.json']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await test('書き込みに失敗したら元のファイルは変えず、一時ファイルも残さない', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'write-file-atomic-'));
    try {
      // 置き換え先がディレクトリなので rename が失敗する
      const target = path.join(dir, 'target');
      await fs.mkdir(target);
      await fs.writeFile(path.join(target, 'keep'), 'x');
      await assert.rejects(writeFileAtomic(target, 'new'));
      assert.deepStrictEqual(await fs.readdir(dir), ['target']);
      assert.strictEqual(await fs.readFile(path.join(target, 'keep'), 'utf8'), 'x');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
