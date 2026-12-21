import path from 'node:path';

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

// 行を消してカーソルを行頭に戻す
const CLEAR_LINE = '\r\x1b[2K';
const BAR_WIDTH = 20;
const SHORT_BAR_WIDTH = 10;

export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.round(bytes / KB)} KB`;
  if (bytes < 10 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes < GB) return `${Math.round(bytes / MB)} MB`;
  return `${(bytes / GB).toFixed(2)} GB`;
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// 終わった件数の平均時間から残りを見積もる。市区町村単位の zip はサイズの差が大きいので目安にとどまる
export function estimateRemainingMs(done: number, total: number, elapsedMs: number): number | undefined {
  if (done === 0 || done >= total) return undefined;
  return (elapsedMs / done) * (total - done);
}

// 端末での表示幅。ASCII の外は全角(2 桁)として数える
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0)! > 0xff ? 2 : 1;
  return w;
}

// 表示幅が maxWidth を超えないように末尾を切る
export function truncateToWidth(s: string, maxWidth: number): string {
  let w = 0;
  let out = '';
  for (const ch of s) {
    const cw = displayWidth(ch);
    if (w + cw > maxWidth) break;
    out += ch;
    w += cw;
  }
  return out;
}

export type ProgressSnapshot = {
  done: number;
  total: number;
  bytes: number;
  elapsedMs: number;
};

type ProgressParts = {
  count: string;
  bytes: string;
  speed?: string;
  elapsed: string;
  remaining?: string;
};

function progressParts({ done, total, bytes, elapsedMs }: ProgressSnapshot): ProgressParts {
  const percent = total === 0 ? 100 : Math.floor((done / total) * 100);
  const remaining = estimateRemainingMs(done, total, elapsedMs);
  return {
    count: `${done}/${total} 件 (${percent}%)`,
    bytes: formatBytes(bytes),
    speed: elapsedMs >= 1000 ? `${formatBytes(bytes / (elapsedMs / 1000))}/s` : undefined,
    elapsed: `経過 ${formatDuration(elapsedMs)}`,
    remaining: remaining === undefined ? undefined : `残り約 ${formatDuration(remaining)}`,
  };
}

const joinParts = (parts: (string | undefined)[]): string => parts.filter((p) => p !== undefined).join('  ');

export function formatProgressLine(snapshot: ProgressSnapshot): string {
  const { count, bytes, speed, elapsed, remaining } = progressParts(snapshot);
  return joinParts([count, bytes, speed, elapsed, remaining]);
}

// 東アジアの曖昧幅の文字(█ など)は端末によって幅が変わり、行が折り返すと書き換えが崩れるので ASCII で描く
function formatBar(done: number, total: number, width: number): string {
  const filled = total === 0 ? width : Math.floor((done / total) * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

/**
 * 進捗の出し先。
 * - tty: 1 行を書き換える(手元の端末)
 * - それ以外: 1 行ずつ足す(CI のログ)
 *
 * warnLine は警告の出し先。進捗とは分けて標準エラー出力に出す
 */
export type ProgressOutput =
  | { tty: true; write: (s: string) => void; columns: () => number; warnLine: (s: string) => void }
  | { tty: false; writeLine: (s: string) => void; warnLine: (s: string) => void };

export type DownloadProgressOptions = {
  now?: () => number;
  /** TTY でないとき、割合が変わらなくても 1 行出す間隔 */
  lineIntervalMs?: number;
  /** TTY で、件数が変わらないときに描き直す最短の間隔 */
  drawIntervalMs?: number;
};

/**
 * 01〜04 と同じく標準出力に出す。標準出力が端末なら書き換え、そうでなければ 1 行ずつ出す。
 * 警告は console.warn(標準エラー出力)に出す
 */
export function stdoutProgressOutput(): ProgressOutput {
  const warnLine = (s: string) => { console.warn(s); };
  if (process.stdout.isTTY) {
    return { tty: true, write: (s) => { process.stdout.write(s); }, columns: () => process.stdout.columns || 80, warnLine };
  }
  return { tty: false, writeLine: (s) => { console.log(s); }, warnLine };
}

/**
 * ダウンロードの進捗を表示する。件数を分母にし、バイト数と速度は受け取った分を足していく
 * (フィードにファイルサイズがないため、全体のバイト数は最初には分からない)。
 */
export class DownloadProgress {
  private done = 0;
  private bytes = 0;
  private readonly startedAt: number;
  private readonly active: string[] = [];
  private lastDrawAt = -Infinity;
  private lastLineAt: number;
  private lastBucket = 0;
  private drawn = false;
  private readonly now: () => number;
  private readonly lineIntervalMs: number;
  private readonly drawIntervalMs: number;

  constructor(
    private readonly total: number,
    private readonly out: ProgressOutput,
    options: DownloadProgressOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.lineIntervalMs = options.lineIntervalMs ?? 10_000;
    this.drawIntervalMs = options.drawIntervalMs ?? 200;
    this.startedAt = this.now();
    this.lastLineAt = this.startedAt;
  }

  fileStarted(name: string): void {
    this.active.push(name);
    this.update(true);
  }

  // 呼び出し側でメソッドを切り離して渡せるよう、アロー関数にしておく
  addBytes = (n: number): void => {
    this.bytes += n;
    this.update(false);
  };

  fileDone(name: string): void {
    const i = this.active.indexOf(name);
    if (i >= 0) this.active.splice(i, 1);
    this.done++;
    this.update(true);
  }

  /** 警告を出す。TTY では進捗行を消してから出し、描き直す(進捗行に重ならないように) */
  warn = (message: string): void => {
    if (this.out.tty && this.drawn) {
      this.out.write(CLEAR_LINE);
      this.out.warnLine(message);
      this.draw();
    } else {
      this.out.warnLine(message);
    }
  };

  /** 進捗行を消し、件数・バイト数・経過時間をまとめた文字列を返す */
  finish(): string {
    if (this.out.tty && this.drawn) this.out.write(CLEAR_LINE);
    const elapsedMs = this.now() - this.startedAt;
    return `${this.done} 件 ${formatBytes(this.bytes)} ${formatDuration(elapsedMs)}`;
  }

  private snapshotLine(): string {
    return formatProgressLine({ done: this.done, total: this.total, bytes: this.bytes, elapsedMs: this.now() - this.startedAt });
  }

  private update(force: boolean): void {
    const now = this.now();
    if (this.out.tty) {
      if (force || now - this.lastDrawAt >= this.drawIntervalMs) this.draw();
      return;
    }
    const bucket = this.total === 0 ? 10 : Math.floor((this.done / this.total) * 10);
    if (bucket > this.lastBucket || now - this.lastLineAt >= this.lineIntervalMs) {
      this.lastBucket = bucket;
      this.lastLineAt = now;
      this.out.writeLine(this.snapshotLine());
    }
  }

  private draw(): void {
    if (!this.out.tty) return;
    this.lastDrawAt = this.now();
    this.out.write(`${CLEAR_LINE}${this.fitLine(this.out.columns() - 1)}`);
    this.drawn = true;
  }

  // 行が端末の幅を超えて折り返すと、\r と行の消去が最後の 1 行にしか効かず、描き直すたびに行が積み上がる。
  // そのため、幅に収まるまで優先度の低いものから外す。件数と残りは最後まで残す
  private fitLine(maxWidth: number): string {
    const { count, bytes, speed, elapsed, remaining } = progressParts({
      done: this.done,
      total: this.total,
      bytes: this.bytes,
      elapsedMs: this.now() - this.startedAt,
    });
    const current = this.active.at(-1);
    const file = current ? path.basename(current) : undefined;
    const bar = formatBar(this.done, this.total, BAR_WIDTH);
    const shortBar = formatBar(this.done, this.total, SHORT_BAR_WIDTH);
    const candidates: [string, ...(string | undefined)[]][] = [
      [bar, count, bytes, speed, elapsed, remaining, file],
      [bar, count, bytes, speed, elapsed, remaining],
      [bar, count, bytes, elapsed, remaining],
      [bar, count, elapsed, remaining],
      [shortBar, count, elapsed, remaining],
      [shortBar, count, remaining],
      [count, remaining],
      // 残り時間を途中で切ると読み違えるので、入らなければ件数だけにする
      [count],
    ];
    let line = '';
    for (const parts of candidates) {
      const [head, ...rest] = parts;
      line = rest.length > 0 ? `${head} ${joinParts(rest)}` : head;
      if (displayWidth(line) <= maxWidth) return line;
    }
    return truncateToWidth(line, maxWidth);
  }
}
