import assert from 'node:assert';
import test, { describe } from 'node:test';

import * as index from './index.js';

// mergeDataLeftJoin は mode 引数で、右側に同じキーが複数あるときの扱いが変わる。
//   'all'  → 一致する右側の行それぞれについて 1 行ずつ出す(以前の SQLite の LEFT JOIN と同じ。02/03 が使う)
//   'last' → 右側の後の行だけを使う(04 が使う)
//   'first' → 右側の最初の行だけを使う(03 の街区の位置参照が使う)
// 右側のキーが一意なら結果は同じなので、同じケースを両方で検証する。
const JOIN_PATHS = [
  { label: "mode 'all'", memory: 'all' },
  { label: "mode 'last'", memory: 'last' },
  { label: "mode 'first'", memory: 'first' },
] as const;

await describe('abr_data/index', async () => {
  await describe('joinAsyncIterators', async () => {
    for (const { label, memory } of JOIN_PATHS) {
      await describe(label, async () => {
        await test('it correctly joins two async iterators when they are ordered', async () => {
          const one = async function*(){
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[
              { id: 100, name: 'Alice' },
              { id: 101, name: 'Bob' }
            ];
          };
          const two = async function*(){
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[
              { id: 100, age: 500 },
              { id: 101, age: 501 }
            ];
          };

          const res = await Array.fromAsync(
            index.mergeDataLeftJoin(one(), two(), ['id'], memory)
          );

          assert.deepStrictEqual(res, [
            { id: 100, name: 'Alice', age: 500 },
            { id: 101, name: 'Bob', age: 501 },
          ]);
        });

        await test('it correctly joins two async iterators when they are out of order', async () => {
          const one = async function *() {
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }, { id: 3, name: 'Charlie' }];
          };
          const two = async function *() {
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[{ id: 2, age: 30 }, { id: 1, age: 25 }, { id: 4, age: 35 }];
          };

          const res = await Array.fromAsync(
            index.mergeDataLeftJoin(one(), two(), ['id'], memory)
          );

          assert.deepStrictEqual(res, [
            { id: 1, name: 'Alice', age: 25 },
            { id: 2, name: 'Bob', age: 30 },
            { id: 3, name: 'Charlie' },
          ]);
        });

        // 02_make_machi_aza などは lg_code が連続していることを前提に市区町村ごとの
        // 出力ファイルを確定する。結合結果がキー順に並び替えられると、同じ市区町村を
        // 複数回出力して後続の断片が先行ファイルを上書きしてしまう。
        await test('it preserves the order of the left iterator', async () => {
          const one = async function *() {
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[
              { id: 3, name: 'Charlie' },
              { id: 1, name: 'Alice' },
              { id: 2, name: 'Bob' },
            ];
          };
          const two = async function *() {
            await new Promise((resolve) => setTimeout(resolve, 10));
            yield *[{ id: 1, age: 25 }, { id: 2, age: 30 }, { id: 3, age: 35 }];
          };

          const res = await Array.fromAsync(
            index.mergeDataLeftJoin(one(), two(), ['id'], memory)
          );

          assert.deepStrictEqual(res, [
            { id: 3, name: 'Charlie', age: 35 },
            { id: 1, name: 'Alice', age: 25 },
            { id: 2, name: 'Bob', age: 30 },
          ]);
        });

        // 複合キーは _createKey が '|' 連結する。先頭の lg_code だけが一致する行
        // (011002|0001 と 012025|0001 など) が誤って結合されないことを確認する。
        // なお値そのものに '|' が含まれるとキーが衝突し得るが、呼び出し元が渡すのは
        // ABR の数字コード項目のみなので現れない (_createKey のコメント参照)。
        await test('it joins on composite keys', async () => {
          const one = async function *() {
            await Promise.resolve();
            yield *[
              { lg_code: '011002', machiaza_id: '0001', name: 'A' },
              { lg_code: '011002', machiaza_id: '0002', name: 'B' },
              { lg_code: '012025', machiaza_id: '0001', name: 'C' },
            ];
          };
          const two = async function *() {
            await Promise.resolve();
            yield *[
              { lg_code: '012025', machiaza_id: '0001', lat: 43.0 },
              { lg_code: '011002', machiaza_id: '0002', lat: 43.1 },
            ];
          };

          const res = await Array.fromAsync(
            index.mergeDataLeftJoin(one(), two(), ['lg_code', 'machiaza_id'], memory)
          );

          assert.deepStrictEqual(res, [
            { lg_code: '011002', machiaza_id: '0001', name: 'A' },
            { lg_code: '011002', machiaza_id: '0002', name: 'B', lat: 43.1 },
            { lg_code: '012025', machiaza_id: '0001', name: 'C', lat: 43.0 },
          ]);
        });

        await test('it yields the left rows unchanged when the right side is empty', async () => {
          const one = async function *() {
            await Promise.resolve();
            yield *[{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }];
          };
          // 位置参照拡張データが存在しない市区町村では空のイテレータが渡される。
          const two = async function *(): AsyncIterableIterator<{ id: number, age: number }> {};

          const res = await Array.fromAsync(
            index.mergeDataLeftJoin(one(), two(), ['id'], memory)
          );

          assert.deepStrictEqual(res, [
            { id: 1, name: 'Alice' },
            { id: 2, name: 'Bob' },
          ]);
        });
      });
    }

    // 以下は mode で挙動が異なる箇所と、以前の SQLite の json_patch と揃える必要がある箇所。
    await describe('duplicate keys and field order', async () => {
      const left = async function *() {
        await Promise.resolve();
        yield *[{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }];
      };
      // id: 1 が 2 件(間に別のキーを挟む)
      const right = async function *() {
        await Promise.resolve();
        yield *[{ id: 1, age: 10 }, { id: 2, age: 30 }, { id: 1, age: 20 }];
      };

      await test("mode 'all' yields one row per matching right row, in insertion order", async () => {
        const res = await Array.fromAsync(index.mergeDataLeftJoin(left(), right(), ['id'], 'all'));
        assert.deepStrictEqual(res, [
          { id: 1, name: 'Alice', age: 10 },
          { id: 1, name: 'Alice', age: 20 },
          { id: 2, name: 'Bob', age: 30 },
        ]);
      });

      await test("mode 'last' uses the last matching right row", async () => {
        const res = await Array.fromAsync(index.mergeDataLeftJoin(left(), right(), ['id'], 'last'));
        assert.deepStrictEqual(res, [
          { id: 1, name: 'Alice', age: 20 },
          { id: 2, name: 'Bob', age: 30 },
        ]);
      });

      await test("mode 'first' uses the first matching right row", async () => {
        const res = await Array.fromAsync(index.mergeDataLeftJoin(left(), right(), ['id'], 'first'));
        assert.deepStrictEqual(res, [
          { id: 1, name: 'Alice', age: 10 },
          { id: 2, name: 'Bob', age: 30 },
        ]);
      });

      // json_patch(l, r) と同じく、同名の列は右側の値で上書きされるが位置は左側のまま、
      // 右側にしかない列は後ろに付く
      await test("mode 'all' overrides same-named fields with the right value and keeps the left field order", async () => {
        const l = async function *() {
          await Promise.resolve();
          yield *[{ id: '1', flg: '0', name: 'Alice' }];
        };
        const r = async function *() {
          await Promise.resolve();
          yield *[{ lon: '139.7', id: '1', flg: '1' }];
        };
        const res = await Array.fromAsync(index.mergeDataLeftJoin(l(), r(), ['id'], 'all'));
        assert.deepStrictEqual(res, [{ id: '1', flg: '1', name: 'Alice', lon: '139.7' }]);
        assert.deepStrictEqual(Object.keys(res[0]), ['id', 'flg', 'name', 'lon']);
      });
    });
  });
});
