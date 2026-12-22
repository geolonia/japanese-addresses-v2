import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { writeFileAtomic } from './atomic_write.js';

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

await test('ディレクトリを作って書き、一時ファイルを残さない', async (t) => {
  const file = path.join(tempDir(t), 'ja', '東京都', '文京区-地番.txt');
  await writeFileAtomic(file, Buffer.from('新しい'));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '新しい');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['文京区-地番.txt']);
});

await test('書き終わるまで、前のファイルの中身を変えない', async (t) => {
  const file = path.join(tempDir(t), 'a.txt');
  fs.writeFileSync(file, '前の中身');
  let before: string | undefined = undefined;
  const rename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    before = fs.readFileSync(file, 'utf8');
    await rename(from, to);
  });
  await writeFileAtomic(file, '新しい中身');
  assert.strictEqual(before, '前の中身');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '新しい中身');
});

await test('失敗したら前のファイルを残し、一時ファイルを消す', async (t) => {
  const file = path.join(tempDir(t), 'a.txt');
  fs.writeFileSync(file, '前の中身');
  t.mock.method(fs.promises, 'rename', () => Promise.reject(new Error('rename failed')));
  await assert.rejects(writeFileAtomic(file, '新しい中身'), /rename failed/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '前の中身');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['a.txt']);
});

await test('強制終了で残った一時ファイルは、次に書くときに消える', async (t) => {
  const file = path.join(tempDir(t), 'a.txt');
  fs.writeFileSync(`${file}.tmp`, '書きかけの長い中身');
  await writeFileAtomic(file, '新');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '新');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['a.txt']);
});
