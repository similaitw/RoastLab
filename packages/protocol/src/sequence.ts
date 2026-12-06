import type { RecordMessage } from './messages';

export type SeqRange = [from: number, to: number];

/**
 * 單一 (boot_id, session_id) 串流的序號追蹤：去重、找缺口、決定補傳起點。
 * 序號由 0 開始。裝置回報已遺失的區間以 markLost 標記，之後不再視為缺口，但保留紀錄。
 */
export class SequenceTracker {
  /** 0..contiguous 皆已收到或已確認遺失；-1 表示尚無。 */
  private contiguous = -1;
  private readonly ahead = new Set<number>();
  private readonly lost: SeqRange[] = [];
  private maxSeen = -1;

  accept(seq: number): 'new' | 'duplicate' {
    if (!Number.isInteger(seq) || seq < 0) throw new RangeError(`無效序號 ${seq}`);
    if (seq <= this.contiguous || this.ahead.has(seq)) return 'duplicate';
    this.ahead.add(seq);
    this.maxSeen = Math.max(this.maxSeen, seq);
    this.advance();
    return 'new';
  }

  markLost(ranges: readonly SeqRange[]): void {
    for (const [from, to] of ranges) {
      if (from > to) continue;
      this.lost.push([from, to]);
      for (let s = Math.max(from, this.contiguous + 1); s <= to; s++) this.ahead.add(s);
      this.maxSeen = Math.max(this.maxSeen, to);
    }
    this.advance();
  }

  /** 補傳請求的 after_seq。 */
  get afterSeq(): number {
    return this.contiguous;
  }

  get lastSeen(): number {
    return this.maxSeen;
  }

  /** 已知範圍內尚未收到的區間。 */
  gaps(): SeqRange[] {
    const out: SeqRange[] = [];
    let start: number | null = null;
    for (let s = this.contiguous + 1; s <= this.maxSeen; s++) {
      const have = this.ahead.has(s);
      if (!have && start === null) start = s;
      if (have && start !== null) {
        out.push([start, s - 1]);
        start = null;
      }
    }
    return out;
  }

  lostRanges(): SeqRange[] {
    return this.lost.map(([a, b]) => [a, b]);
  }

  private advance(): void {
    while (this.ahead.delete(this.contiguous + 1)) this.contiguous++;
  }
}

export function streamKey(m: Pick<RecordMessage, 'boot_id' | 'session_id'>): string {
  return `${m.boot_id}/${m.session_id}`;
}

/** 與鍵順序無關的 JSON 表示，用於比對兩筆紀錄內容是否相同。 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export type DedupeResult = 'new' | 'duplicate' | 'conflict';

/**
 * 依 boot/session 分流的去重器；多通道（USB／Wi‑Fi／BLE）同時收到同一筆時只保留一次。
 * 同序號但內容不同為 conflict：保留先收到的原始資料，並回報給呼叫端（不可靜默吞掉）。
 */
export class RecordDeduper {
  private readonly streams = new Map<string, SequenceTracker>();
  private readonly fingerprints = new Map<string, Map<number, string>>();
  conflicts = 0;

  accept(record: RecordMessage): boolean {
    return this.check(record) === 'new';
  }

  check(record: RecordMessage): DedupeResult {
    const key = streamKey(record);
    let prints = this.fingerprints.get(key);
    if (!prints) {
      prints = new Map();
      this.fingerprints.set(key, prints);
    }
    const fp = canonicalJson(record);
    const prev = prints.get(record.seq);
    if (prev !== undefined) {
      if (prev === fp) return 'duplicate';
      this.conflicts++;
      return 'conflict';
    }
    const r = this.tracker(record).accept(record.seq);
    // 已由 markLost 標記遺失的序號，tracker 會回報 duplicate；維持原行為不收錄
    prints.set(record.seq, fp);
    return r === 'new' ? 'new' : 'duplicate';
  }

  tracker(m: Pick<RecordMessage, 'boot_id' | 'session_id'>): SequenceTracker {
    const key = streamKey(m);
    let t = this.streams.get(key);
    if (!t) {
      t = new SequenceTracker();
      this.streams.set(key, t);
    }
    return t;
  }
}
