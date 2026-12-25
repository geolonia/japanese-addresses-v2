import assert from 'node:assert';
import test from 'node:test';

import { rawToMachiAza } from './02_machi_aza.js';
import { MachiAzaData } from '../lib/abr_data/machi_aza.js';

const raw: MachiAzaData = {
  lg_code: '131041',
  machiaza_id: '0020003',
  machiaza_type: '2',
  pref: '東京都',
  pref_kana: 'トウキョウト',
  pref_roma: 'Tokyo',
  county: '',
  county_kana: '',
  county_roma: '',
  city: '新宿区',
  city_kana: 'シンジュクク',
  city_roma: 'Shinjuku-ku',
  ward: '',
  ward_kana: '',
  ward_roma: '',
  oaza_cho: '新宿',
  oaza_cho_kana: 'シンジュク',
  oaza_cho_roma: 'Shinjuku',
  chome: '３丁目',
  chome_kana: '３チョウメ',
  chome_number: '3',
  koaza: '',
  koaza_kana: '',
  koaza_roma: '',
  machiaza_dist: '',
  rsdt_addr_flg: '1',
  rsdt_addr_mtd_code: '1',
  oaza_cho_aka_flg: '0',
  koaza_aka_code: '0',
  oaza_cho_gsi_uncmn: '0',
  koaza_gsi_uncmn: '0',
  status_flg: '1',
  wake_num_flg: '1',
  efct_date: '1947-04-17',
  ablt_date: '',
  src_code: '0',
  post_code: '',
  remarks: '',
};

await test('rawToMachiAza は chome を ABR の表記のまま出す', () => {
  for (const chome of ['３丁目', '１０丁目', '3丁目', '49丁目', '３丁', '10丁', '三丁目', '四十九丁目', '三丁']) {
    const result = rawToMachiAza({ ...raw, chome });
    assert.strictEqual(result.chome, chome);
    // chome_n は chome_number から作るので、chome の表記に左右されない
    assert.strictEqual(result.chome_n, 3);
  }
});

await test('rawToMachiAza は chome が空なら省略する', () => {
  assert.strictEqual(rawToMachiAza({ ...raw, chome: '', chome_number: '' }).chome, undefined);
});

await test('rawToMachiAza maps rsdt_addr_flg 1 to rsdt 1', () => {
  assert.strictEqual(rawToMachiAza({ ...raw, rsdt_addr_flg: '1' }).rsdt, 1);
});

await test('rawToMachiAza maps rsdt_addr_flg 2 (mixed) to rsdt 2', () => {
  assert.strictEqual(rawToMachiAza({ ...raw, rsdt_addr_flg: '2' }).rsdt, 2);
});

await test('rawToMachiAza omits rsdt when rsdt_addr_flg is 0', () => {
  const result = rawToMachiAza({ ...raw, rsdt_addr_flg: '0' });
  assert.strictEqual(result.rsdt, undefined);
  assert.ok(!('rsdt' in JSON.parse(JSON.stringify(result))));
});
