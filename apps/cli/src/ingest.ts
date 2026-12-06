import {
  NdjsonDecoder,
  RecordDeduper,
  streamKey,
  type Event,
  type Hello,
  type MessageType,
  type NumberedLine,
  type RecordMessage,
  type Sample,
} from '@roastlab/protocol';

/** 讀取 NDJSON 串流：逐行驗證、依 boot/session 去重；不修改任何原始值。 */

export interface LineIssue {
  line: number;
  code: string;
  detail: string;
}

export interface StreamData {
  boot_id: string;
  session_id: string;
  /** 依 seq 排序。 */
  records: RecordMessage[];
}

export interface IngestResult {
  lines: number;
  invalid: LineIssue[];
  counts: Partial<Record<MessageType, number>>;
  hellos: Hello[];
  duplicates: number;
  conflicts: LineIssue[];
  deduper: RecordDeduper;
  streams: StreamData[];
  /** 樣本依序號排序後 elapsed_ms 倒退。 */
  timeRegressions: Array<{ stream: string; detail: string }>;
}

export async function ingest(source: AsyncIterable<string | Uint8Array>): Promise<IngestResult> {
  const decoder = new NdjsonDecoder();
  const deduper = new RecordDeduper();
  const byStream = new Map<string, StreamData>();
  const r: IngestResult = {
    lines: 0,
    invalid: [],
    counts: {},
    hellos: [],
    duplicates: 0,
    conflicts: [],
    deduper,
    streams: [],
    timeRegressions: [],
  };

  const addRecord = (rec: RecordMessage, line: number): void => {
    const res = deduper.check(rec);
    if (res === 'duplicate') {
      r.duplicates++;
      return;
    }
    if (res === 'conflict') {
      r.conflicts.push({ line, code: 'conflict', detail: `seq ${rec.seq} 與先前內容不同，保留先收到的資料` });
      return;
    }
    const key = streamKey(rec);
    let s = byStream.get(key);
    if (!s) {
      s = { boot_id: rec.boot_id, session_id: rec.session_id, records: [] };
      byStream.set(key, s);
    }
    s.records.push(rec);
  };

  const handle = (lines: NumberedLine[]): void => {
    for (const { line, result } of lines) {
      r.lines = Math.max(r.lines, line);
      if (!result.ok) {
        r.invalid.push({ line, code: result.code, detail: result.detail });
        continue;
      }
      const m = result.message;
      r.counts[m.type] = (r.counts[m.type] ?? 0) + 1;
      if (m.type === 'hello') r.hellos.push(m);
      else if (m.type === 'sample' || m.type === 'event') addRecord(m, line);
      else if (m.type === 'history_chunk') for (const rec of m.records) addRecord(rec, line);
    }
  };

  for await (const chunk of source) handle(decoder.pushNumbered(chunk));
  handle(decoder.end());

  for (const [key, s] of byStream) {
    s.records.sort((a, b) => a.seq - b.seq);
    let last = -1;
    for (const rec of s.records) {
      if (rec.type !== 'sample') continue;
      if (rec.elapsed_ms < last) r.timeRegressions.push({ stream: key, detail: `seq ${rec.seq} 的 elapsed_ms ${rec.elapsed_ms} 小於前一樣本 ${last}` });
      last = rec.elapsed_ms;
    }
    r.streams.push(s);
  }
  return r;
}

export function split(s: StreamData): { samples: Sample[]; events: Event[] } {
  const samples: Sample[] = [];
  const events: Event[] = [];
  for (const rec of s.records) {
    if (rec.type === 'sample') samples.push(rec);
    else events.push(rec);
  }
  return { samples, events };
}

export function dataSourceLabel(hellos: readonly Hello[]): string {
  if (hellos.length === 0) return '來源未知（無 hello 訊息）';
  const sim = new Set(hellos.map((h) => h.device.simulated));
  if (sim.size > 1) return '混合來源（含模擬與硬體），請分開分析';
  return sim.has(true) ? '模擬資料（非實測）' : '硬體資料';
}
