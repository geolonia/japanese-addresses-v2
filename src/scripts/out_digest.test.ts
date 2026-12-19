import assert from 'node:assert';
import test from 'node:test';

import { normalizeForDigest } from './out_digest.js';

await test.describe('normalizeForDigest', async () => {
  await test('it ignores meta.updated and meta.built', () => {
    const a = normalizeForDigest('ja.json', Buffer.from('{"meta":{"updated":"a","built":"b","x":1},"data":[]}'));
    const b = normalizeForDigest('ja.json', Buffer.from('{"meta":{"updated":"c","built":"d","x":1},"data":[]}'));
    assert(a.equals(b));
  });

  await test('it keeps the other meta fields', () => {
    const a = normalizeForDigest('ja.json', Buffer.from('{"meta":{"updated":"a","built":"b","x":1},"data":[]}'));
    const b = normalizeForDigest('ja.json', Buffer.from('{"meta":{"updated":"a","built":"b","x":2},"data":[]}'));
    assert(!a.equals(b));
  });

  await test('it returns .txt content as is', () => {
    const content = Buffer.from('{"meta":{"updated":"a"}}');
    assert(normalizeForDigest('ja/東京都/千代田区-住居表示.txt', content).equals(content));
  });
});
