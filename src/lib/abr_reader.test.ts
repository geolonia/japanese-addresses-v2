import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { extractCSVRecords } from './abr_reader.js';

const FIXTURE = path.join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'abr_reader', 'sample.csv.zip');

await test('zip の CSV を、1 行目を見出しにしたオブジェクトとして読む', async () => {
  const records = await Array.fromAsync(extractCSVRecords<Record<string, string>>(fs.readFileSync(FIXTURE)));
  assert.deepEqual(records, [
    { lg_code: '131016', name: '千代田区' },
    // quote: false なので、引用符はそのまま値に残る(hub.ts の downloadAndExtract と同じ)
    { lg_code: '131059', name: '"文京区"' },
  ]);
});
