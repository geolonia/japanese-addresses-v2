import test, { after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeMeta, readBuildMeta } from './build_meta.js';
import { computeSourceVersion } from './source_version.js';
import type { Manifest } from './manifest.js';

const tmpDirs: string[] = [];
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const makeOutDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-meta-test-'));
  tmpDirs.push(dir);
  return dir;
};

const manifestOf = (lastModified: string): Manifest => ({
  feed_fetched_at: '2026-12-19T00:00:00.000Z',
  lg_codes: [],
  files: [
    { key: 'town', path: 'a/town.zip', title: 't', last_modified: lastModified, pref_code: '01' },
    { key: 'town_pos', path: 'a/town_pos.zip', title: 'p', last_modified: '2026-01-01T00:00:00.000Z', pref_code: '01' },
  ],
});

await test('ja.json の meta を返す', async () => {
  const outDir = makeOutDir();
  const manifest = manifestOf('2026-02-03T04:05:06.000Z');
  const source = computeSourceVersion(manifest.files);
  fs.writeFileSync(
    path.join(outDir, 'ja.json'),
    JSON.stringify({ meta: { updated: 1, built: '1970-01-01T00:00:01.000Z', source }, data: [] }),
  );
  assert.deepStrictEqual(await readBuildMeta(outDir, manifest), {
    updated: 1,
    built: '1970-01-01T00:00:01.000Z',
    source,
  });
});

await test('ja.json がないと、01 を案内するエラーになる', async () => {
  const outDir = makeOutDir();
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-02-03T04:05:06.000Z')),
    new Error(`${path.join(outDir, 'ja.json')} に meta がありません。01 を先に実行してください`),
  );
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-02-03T04:05:06.000Z')),
    (err: Error) => (err.cause as NodeJS.ErrnoException)?.code === 'ENOENT',
  );
});

await test('meta に source がないと、01 を案内するエラーになる', async () => {
  const outDir = makeOutDir();
  fs.writeFileSync(path.join(outDir, 'ja.json'), JSON.stringify({ meta: { updated: 1 }, data: [] }));
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-02-03T04:05:06.000Z')),
    /meta に updated・built・source がそろっていません。01 を先に実行してください/,
  );
});

await test('ja.json が壊れていると、読めないことと 01 を案内するエラーになる', async () => {
  const outDir = makeOutDir();
  fs.writeFileSync(path.join(outDir, 'ja.json'), '{ broken');
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-02-03T04:05:06.000Z')),
    /を読めません.*01 を先に実行してください$/,
  );
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-02-03T04:05:06.000Z')),
    (err: Error) => err.cause instanceof SyntaxError,
  );
});

await test('マニフェストの digest が ja.json と違うと、01 からのやり直しを案内するエラーになる', async () => {
  const outDir = makeOutDir();
  const source = computeSourceVersion(manifestOf('2026-02-03T04:05:06.000Z').files);
  fs.writeFileSync(
    path.join(outDir, 'ja.json'),
    JSON.stringify({ meta: { updated: 1, built: 'b', source }, data: [] }),
  );
  await assert.rejects(
    readBuildMeta(outDir, manifestOf('2026-09-09T00:00:00.000Z')),
    new Error('マニフェストが 01 の実行後に変わっています。01 からやり直してください'),
  );
});

// 都道府県 1 件・市区町村 1 件の ja.json を書く(code 以外は最小限)
const writeJaWithCodes = (outDir: string, manifest: Manifest, prefCode: unknown, cityCode: unknown) => {
  const source = computeSourceVersion(manifest.files);
  const data = [{ code: prefCode, pref: '北海道', cities: [{ code: cityCode, city: '札幌市', ward: '中央区' }] }];
  fs.writeFileSync(path.join(outDir, 'ja.json'), JSON.stringify({ meta: { updated: 1, built: 'b', source }, data }));
};

await test('code が 6 桁の文字列なら、そのまま meta を返す', async () => {
  const outDir = makeOutDir();
  const manifest = manifestOf('2026-02-03T04:05:06.000Z');
  writeJaWithCodes(outDir, manifest, '010006', '011011');
  assert.equal((await readBuildMeta(outDir, manifest)).updated, 1);
});

await test('都道府県の code が数値(古い形式)だと、01 からのやり直しを案内するエラーになる', async () => {
  const outDir = makeOutDir();
  const manifest = manifestOf('2026-02-03T04:05:06.000Z');
  writeJaWithCodes(outDir, manifest, 10006, '011011');
  await assert.rejects(
    readBuildMeta(outDir, manifest),
    new Error(`${path.join(outDir, 'ja.json')} の code が 6 桁の文字列ではありません(古い形式です)。01 からやり直してください`),
  );
});

await test('市区町村の code が数値(古い形式)だと、01 からのやり直しを案内するエラーになる', async () => {
  const outDir = makeOutDir();
  const manifest = manifestOf('2026-02-03T04:05:06.000Z');
  writeJaWithCodes(outDir, manifest, '010006', 11011);
  await assert.rejects(
    readBuildMeta(outDir, manifest),
    new Error(`${path.join(outDir, 'ja.json')} の code が 6 桁の文字列ではありません(古い形式です)。01 からやり直してください`),
  );
});

await test('makeMeta はキーを決まった順に並べる', () => {
  assert.equal(
    JSON.stringify(makeMeta({ built: 'b', updated: 1 }, { digest: 'd', last_modified: 'l' })),
    '{"updated":1,"built":"b","source":{"last_modified":"l","digest":"d"}}',
  );
});

await test('makeMeta は source がないとき source のキーを出さない', () => {
  assert.equal(JSON.stringify(makeMeta({ built: 'b', updated: 1 })), '{"updated":1,"built":"b"}');
});
