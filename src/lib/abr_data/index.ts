// 結合キーを '|' 連結した文字列にする。値そのものに '|' が含まれると
// ('a|b', 'c') と ('a', 'b|c') が同じキーになってしまうが、呼び出し元が渡すのは
// lg_code / machiaza_id / prc_id / blk_id / rsdt_id / rsdt2_id といった
// ABR の数字コード項目のみなので '|' は現れない。
// キー項目に自由記述の文字列を追加する場合は曖昧さのない符号化に変えること。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function _createKey(data: any, keys: string[]): string {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
  return keys.map((key) => `${data[key]}`).join("|");
}

// left の各行に、keys が一致する right の行を結合して返す(LEFT JOIN)。出力は left の順。
// 同名の列は right の値で上書きする(位置は left の列のまま、right にしかない列は後ろに付く)。
// right に同じキーが複数あるとき:
//   'all'  → 一致する行それぞれについて 1 行ずつ、right の出現順で出す(02/03。以前の SQLite の LEFT JOIN と同じ結果)
//   'last' → right の後の行だけを使う(04)
//   'first' → right の最初の行だけを使う(03 の街区。位置参照に同じ街区の代表点が複数ある)
export async function *mergeDataLeftJoin<T, U>(
  left: AsyncIterableIterator<T>,
  right: AsyncIterableIterator<U>,
  keys: string[],
  mode: 'all' | 'last' | 'first',
): AsyncIterableIterator<(T | T & U)> {
  if (mode === 'last' || mode === 'first') {
    const rightMap = new Map<string, U>();
    for await (const data of right) {
      const key = _createKey(data, keys);
      if (mode === 'first' && rightMap.has(key)) {
        continue;
      }
      rightMap.set(key, data);
    }
    for await (const data of left) {
      const rightData = rightMap.get(_createKey(data, keys));
      yield (rightData !== undefined
        ? Object.assign({}, data, rightData)
        : data);
    }
    return;
  }

  const rightMap = new Map<string, U[]>();
  for await (const data of right) {
    const key = _createKey(data, keys);
    const rows = rightMap.get(key);
    if (rows) {
      rows.push(data);
    } else {
      rightMap.set(key, [data]);
    }
  }
  for await (const data of left) {
    const rows = rightMap.get(_createKey(data, keys));
    if (rows === undefined) {
      yield data;
      continue;
    }
    for (const rightData of rows) {
      yield Object.assign({}, data, rightData);
    }
  }
}
