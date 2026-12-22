import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// npm に公開するのは dist/ の型定義だけ。データ変換に使うライブラリを dependencies に入れると、
// 型だけを使う利用者にまでインストールされる
await test('package.json has no runtime dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  assert.deepStrictEqual(Object.keys(pkg.dependencies ?? {}), []);
});
