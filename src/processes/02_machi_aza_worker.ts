// 02 のワーカー: 都道府県 1 つ分の町字を書き出し、市区町村ごとに本体へ知らせる
import { withPort } from '../lib/worker_pool.js';
import { processMachiAzaPref } from './02_make_machi_aza.js';

export default withPort(processMachiAzaPref);
