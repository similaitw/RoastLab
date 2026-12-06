import type { SequencedMessage } from './types.ts';

/**
 * 依 session_id + boot_id + seq 去重、偵測缺口。
 * 重連補傳時同一筆資料可能重送：內容相同視為 duplicate；
 * 同序號內容不同為 conflict（不覆寫先收到的原始資料）。
 */

export type AcceptResult = 'new' | 'late' | 'duplicate' | 'conflict';

export interface Stream {
  session_id: string;
  boot_id: string;
  messages: Map<number, SequencedMessage>;
  maxSeq: number;
}

export function streamKey(session_id: string, boot_id: string): string {
  return JSON.stringify([session_id, boot_id]);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export class SequenceTracker {
  readonly streams = new Map<string, Stream>();
  duplicates = 0;
  conflicts = 0;

  accept(msg: SequencedMessage): AcceptResult {
    const key = streamKey(msg.session_id, msg.boot_id);
    let stream = this.streams.get(key);
    if (!stream) {
      stream = { session_id: msg.session_id, boot_id: msg.boot_id, messages: new Map(), maxSeq: -1 };
      this.streams.set(key, stream);
    }
    const existing = stream.messages.get(msg.seq);
    if (existing) {
      if (canonical(existing) === canonical(msg)) {
        this.duplicates++;
        return 'duplicate';
      }
      this.conflicts++;
      return 'conflict';
    }
    stream.messages.set(msg.seq, msg);
    if (msg.seq > stream.maxSeq) {
      stream.maxSeq = msg.seq;
      return 'new';
    }
    return 'late';
  }

  /** 依序號排序的訊息。 */
  ordered(session_id: string, boot_id: string): SequencedMessage[] {
    const stream = this.streams.get(streamKey(session_id, boot_id));
    if (!stream) return [];
    return [...stream.messages.values()].sort((a, b) => a.seq - b.seq);
  }

  /** 缺口（含首尾），以 [起, 迄] 閉區間表示。序號預期從 0 開始。 */
  gaps(session_id: string, boot_id: string): Array<[number, number]> {
    const stream = this.streams.get(streamKey(session_id, boot_id));
    if (!stream) return [];
    const seqs = [...stream.messages.keys()].sort((a, b) => a - b);
    const gaps: Array<[number, number]> = [];
    let expected = 0;
    for (const s of seqs) {
      if (s > expected) gaps.push([expected, s - 1]);
      expected = s + 1;
    }
    return gaps;
  }

  /** 從 0 起連續收到的最後序號；補傳請求以此作為 after_seq。無資料時為 null。 */
  contiguousUntil(session_id: string, boot_id: string): number | null {
    const stream = this.streams.get(streamKey(session_id, boot_id));
    if (!stream) return null;
    let s = -1;
    while (stream.messages.has(s + 1)) s++;
    return s >= 0 ? s : null;
  }
}
