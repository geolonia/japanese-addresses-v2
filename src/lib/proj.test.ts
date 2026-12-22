import assert from 'node:assert';
import test from 'node:test';

import proj, { projectABRData } from './proj.js';

await test.describe('proj', async () => {
  await test('should project coordinates from EPSG:6668 to EPSG:4326', () => {
    const coords = [139.6917, 35.6895];
    const projected = proj('EPSG:6668', 'EPSG:4326', coords);
    assert.deepStrictEqual(projected, [139.6917, 35.6895]);
  });

  // ABR の位置参照に出てくる SRID(東京都・北海道の全位置参照で実測: EPSG:6668 と、町字の EPSG:4612)
  for (const srid of ['EPSG:6668', 'EPSG:4612']) {
    await test(`projectABRData gives the same result as proj4 for ${srid}`, () => {
      const samples = [['139.753692', '35.694003'], ['141.354376', '43.062096'], ['142.1', '26.6'], ['153.98', '24.28']];
      for (const [lon, lat] of samples) {
        // 2 回目は変換器を使い回したときの結果
        for (let i = 0; i < 2; i++) {
          assert.deepStrictEqual(
            projectABRData({ rep_lon: lon, rep_lat: lat, rep_srid: srid }),
            proj(srid, 'EPSG:4326', [parseFloat(lon), parseFloat(lat)]),
          );
        }
      }
    });
  }
});
