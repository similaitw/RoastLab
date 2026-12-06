import {
  NdjsonDecoder,
  SequenceTracker,
  validateMessage,
  type EventMessage,
  type HelloMessage,
  type Message,
  type SampleMessage,
} from '../../../packages/protocol/src/index.ts';

/** 讀取 NDJSON 串流並驗證、去重。不修改任何原始值。 */

export interface LineIssue {
  line: number;
  errors: string[];
}

export interface StreamIssue {
  session_id: string;
  boot_id: string;
  message: string;
}

export interface IngestResult {
  lines: number;
  invalid: LineIssue[];
  counts: Partial<Record<Message['type'], number>>;
  hellos: HelloMessage[];
  tracker: SequenceTracker;
  conflicts: StreamIssue[];
  /** 樣本 elapsed_ms 依序號排序後倒退（主控時間異常）。 */
  timeRegressions: StreamIssue[];
}

export async function ingest(source: AsyncIterable<string | Uint8Array>): Promise<IngestResult> {
  const decoder = new NdjsonDecoder();
  const result: IngestResult = {
    lines: 0,
    invalid: [],
    counts: {},
    hellos: [],
    tracker: new SequenceTracker(),
    conflicts: [],
    timeRegressions: [],
  };

  const handle = (decoded: ReturnType<NdjsonDecoder['push']>): void => {
    for (const d of decoded) {
      result.lines = Math.max(result.lines, d.line);
      if (!d.ok) {
        result.invalid.push({ line: d.line, errors: [d.error] });
        continue;
      }
      const v = validateMessage(d.value);
      if (!v.ok) {
        result.invalid.push({ line: d.line, errors: v.errors });
        continue;
      }
      const m = v.message;
      result.counts[m.type] = (result.counts[m.type] ?? 0) + 1;
      if (m.type === 'hello') result.hellos.push(m);
      if (m.type === 'sample' || m.type === 'event') {
        if (result.tracker.accept(m) === 'conflict') {
          result.conflicts.push({
            session_id: m.session_id,
            boot_id: m.boot_id,
            message: `第 ${d.line} 行：seq ${m.seq} 與先前內容不同，保留先收到的資料`,
          });
        }
      }
      if (m.type === 'history_chunk') {
        for (const item of m.items) {
          if (item.type === 'sample' || item.type === 'event') result.tracker.accept(item);
        }
      }
    }
  };

  for await (const chunk of source) handle(decoder.push(chunk));
  handle(decoder.end());

  for (const s of result.tracker.streams.values()) {
    let last = -1;
    for (const m of result.tracker.ordered(s.session_id, s.boot_id)) {
      if (m.type !== 'sample') continue;
      if (m.elapsed_ms < last) {
        result.timeRegressions.push({
          session_id: s.session_id,
          boot_id: s.boot_id,
          message: `seq ${m.seq} 的 elapsed_ms ${m.elapsed_ms} 小於前一樣本 ${last}`,
        });
      }
      last = m.elapsed_ms;
    }
  }
  return result;
}

export function splitStream(result: IngestResult, session_id: string, boot_id: string): {
  samples: SampleMessage[];
  events: EventMessage[];
} {
  const samples: SampleMessage[] = [];
  const events: EventMessage[] = [];
  for (const m of result.tracker.ordered(session_id, boot_id)) {
    if (m.type === 'sample') samples.push(m);
    else events.push(m);
  }
  return { samples, events };
}

export function dataSourceLabel(hellos: HelloMessage[]): string {
  const sources = new Set(hellos.map((h) => h.source));
  if (sources.size === 0) return '來源未知（無 hello 訊息）';
  if (sources.size > 1) return '混合來源（含模擬與硬體），請分開分析';
  return sources.has('simulator') ? '模擬資料（非實測）' : '硬體資料';
}
