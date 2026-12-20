// 03 のワーカー: 都道府県 1 つ分の住居表示を書き出し、市区町村ごとに本体へ知らせる
import { withPort } from '../lib/worker_pool.js';
import { processRsdtPref } from './03_make_rsdt.js';

export default withPort(processRsdtPref);
