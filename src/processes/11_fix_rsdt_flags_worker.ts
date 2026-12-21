// 11 のワーカー: 都道府県 1 つ分の町字の rsdt フラグを補正し、市区町村ごとに本体へ知らせる
import { withPort } from '../lib/worker_pool.js';
import { fixPref } from './11_fix_rsdt_flags.js';

export default withPort(fixPref);
