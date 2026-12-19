import { parse as csvParse } from 'csv-parse';
import { unzipAndExtractZipBuffer } from './zip_tools.js';

export type CSVParserIterator<T> = AsyncIterableIterator<T>;

// zip の中の CSV を読み、1 行目を見出しにしたオブジェクトを 1 行ずつ返す。
// ABR の CSV は引用符を使わない前提なので quote: false で読む(hub.ts の downloadAndExtract と同じ)。
export async function* extractCSVRecords<T>(zip: Buffer): CSVParserIterator<T> {
  for await (const entry of unzipAndExtractZipBuffer(zip)) {
    const csvParser = csvParse(entry, { quote: false });
    let header: string[] | undefined = undefined;
    for await (const r of csvParser) {
      const record = r as string[];
      if (typeof header === 'undefined') {
        header = record;
        continue;
      }
      yield record.reduce<Record<string, string>>((acc, value, index) => {
        acc[header![index]] = value;
        return acc;
      }, {}) as T;
    }
  }
}
