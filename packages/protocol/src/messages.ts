import { z } from 'zod';

/** 目前協定版本；版本不符的訊息須拒絕或協商。 */
export const PROTOCOL_VERSION = 1;

export const CHANNELS = ['bt', 'et', 'xt'] as const;
export const Channel = z.enum(CHANNELS);
export type Channel = z.infer<typeof Channel>;

/** K 型熱電偶可量測範圍（MAX31855 約 -200～1350 °C）；超出視為資料錯誤，裝置應改送 null + out_of_range。 */
export const TEMP_MIN_C = -200;
export const TEMP_MAX_C = 1350;

/** 溫度 °C；null 表示無效，不得以 0 取代。 */
export const Temperature = z.number().min(TEMP_MIN_C).max(TEMP_MAX_C).nullable();

/** 感測器故障碼。open＝斷偶；short_gnd／short_vcc＝短路（MAX31855）；no_response＝模組無回應。 */
export const SensorFault = z.enum(['open', 'short_gnd', 'short_vcc', 'no_response', 'out_of_range']);
export type SensorFault = z.infer<typeof SensorFault>;

/** 烘焙里程碑事件，每批次各至多一次。 */
export const MILESTONE_EVENTS = [
  'CHARGE',
  'TP',
  'DRY_END',
  'FC_START',
  'FC_END',
  'SC_START',
  'SC_END',
  'DROP',
  'COOL_END',
] as const;
/** 帶數值的手動紀錄，可多次。 */
export const SETTING_EVENTS = ['POWER', 'AIRFLOW', 'RPM'] as const;

export const MilestoneEvent = z.enum(MILESTONE_EVENTS);
export type MilestoneEvent = z.infer<typeof MilestoneEvent>;
export const SettingEvent = z.enum(SETTING_EVENTS);
export type SettingEvent = z.infer<typeof SettingEvent>;
export const EventName = z.enum([...MILESTONE_EVENTS, ...SETTING_EVENTS]);
export type EventName = z.infer<typeof EventName>;

export const ROAST_STATES = ['IDLE', 'PREHEAT', 'ROASTING', 'COOLING', 'DONE'] as const;
export const RoastState = z.enum(ROAST_STATES);
export type RoastState = z.infer<typeof RoastState>;

const Id = z.string().min(1).max(64);
const Seq = z.number().int().nonnegative();
const ElapsedMs = z.number().int().nonnegative();

const base = {
  v: z.literal(PROTOCOL_VERSION),
};

/** 序號在 (boot_id, session_id) 範圍內單調遞增，樣本與事件共用序號空間。 */
const sequenced = {
  ...base,
  boot_id: Id,
  session_id: Id,
  seq: Seq,
  /** 自批次（session）開始的單調毫秒，不受校時影響。 */
  elapsed_ms: ElapsedMs,
};

export const Hello = z.object({
  ...base,
  type: z.literal('hello'),
  boot_id: Id,
  device: z.object({
    model: z.string(),
    firmware: z.string(),
    /** 模擬器必須為 true；前端須明確標示資料非實測。 */
    simulated: z.boolean(),
  }),
  protocol_versions: z.array(z.number().int().positive()).min(1),
  channels: z.array(Channel),
  transports: z.array(z.enum(['usb', 'wifi', 'ble'])),
  sample_interval_ms: z.number().int().positive(),
});

export const Status = z.object({
  ...base,
  type: z.literal('status'),
  boot_id: Id,
  session_id: Id.nullable(),
  state: RoastState,
  last_seq: Seq.nullable(),
  storage: z.object({
    ok: z.boolean(),
    /** null＝未知（例如未插卡），不得假設空間充足。 */
    free_bytes: z.number().int().nonnegative().nullable(),
  }),
  faults: z.partialRecord(Channel, SensorFault).optional(),
  /** 批次是否因重開機等原因中斷。 */
  interrupted: z.boolean().optional(),
});

export const Sample = z
  .object({
    ...sequenced,
    type: z.literal('sample'),
    bt: Temperature,
    et: Temperature,
    xt: Temperature,
    faults: z.partialRecord(Channel, SensorFault).optional(),
  })
  .superRefine((s, ctx) => {
    // 有故障碼的通道不可同時帶溫度值，避免故障期間的錯誤讀值被當成有效資料
    for (const ch of CHANNELS) {
      if (s.faults?.[ch] !== undefined && s[ch] !== null) {
        ctx.addIssue({ code: 'custom', path: [ch], message: `${ch} 有故障 ${s.faults[ch]} 時溫度必須為 null` });
      }
    }
  });

export const Event = z.object({
  ...sequenced,
  type: z.literal('event'),
  event: EventName,
  /** POWER／AIRFLOW／RPM 的數值；里程碑事件為 null。 */
  value: z.number().nullable(),
  source: z.enum(['manual', 'auto']),
  /** 由命令產生時帶回原 request_id，便於對應 ack。 */
  request_id: Id.nullable(),
});

export const CommandAction = z.enum(['start_monitor', 'mark_event', 'reset']);
export type CommandAction = z.infer<typeof CommandAction>;

export const Command = z.object({
  ...base,
  type: z.literal('command'),
  request_id: Id,
  /** start_monitor 時可為 null，其餘必須指定目前批次。 */
  session_id: Id.nullable(),
  action: CommandAction,
  params: z.record(z.string(), z.unknown()).default({}),
});

export const Ack = z.object({
  ...base,
  type: z.literal('ack'),
  request_id: Id,
  ok: z.boolean(),
  /** 命令產生的正式事件序號。 */
  event_seq: Seq.nullable(),
  session_id: Id.nullable(),
  error: z.string().nullable(),
  /** true 表示此 request_id 先前已執行，本次為重送回覆，未重複執行。 */
  replayed: z.boolean(),
});

export const ErrorCode = z.enum([
  'unsupported_version',
  'invalid_message',
  'invalid_command',
  'invalid_state',
  'unknown_session',
  'storage_failure',
]);

export const ErrorMessage = z.object({
  ...base,
  type: z.literal('error'),
  code: ErrorCode,
  message: z.string(),
  request_id: Id.nullable(),
});

export const HistoryRequest = z.object({
  ...base,
  type: z.literal('history_request'),
  request_id: Id,
  boot_id: Id,
  session_id: Id,
  /** 取回 seq 大於此值的資料；-1 表示從頭。 */
  after_seq: z.number().int().min(-1),
});

export const HistoryChunk = z.object({
  ...base,
  type: z.literal('history_chunk'),
  request_id: Id,
  records: z.array(z.discriminatedUnion('type', [Sample, Event])),
});

const SeqRangeSchema = z.tuple([Seq, Seq]);

export const HistoryEnd = z.object({
  ...base,
  type: z.literal('history_end'),
  request_id: Id,
  last_seq: Seq.nullable(),
  /** 裝置端也已遺失的序號區間（含端點），必須明確回報。 */
  missing: z.array(SeqRangeSchema),
});

export const Message = z.discriminatedUnion('type', [
  Hello,
  Status,
  Sample,
  Event,
  Command,
  Ack,
  ErrorMessage,
  HistoryRequest,
  HistoryChunk,
  HistoryEnd,
]);

export type Hello = z.infer<typeof Hello>;
export type Status = z.infer<typeof Status>;
export type Sample = z.infer<typeof Sample>;
export type Event = z.infer<typeof Event>;
export type Command = z.infer<typeof Command>;
export type Ack = z.infer<typeof Ack>;
export type ErrorMessage = z.infer<typeof ErrorMessage>;
export type HistoryRequest = z.infer<typeof HistoryRequest>;
export type HistoryChunk = z.infer<typeof HistoryChunk>;
export type HistoryEnd = z.infer<typeof HistoryEnd>;
export type Message = z.infer<typeof Message>;
export type MessageType = Message['type'];
/** 會寫入紀錄並佔用序號的訊息。 */
export type RecordMessage = Sample | Event;

export type ParseResult =
  | { ok: true; message: Message }
  | { ok: false; code: 'unsupported_version' | 'invalid_message'; detail: string };

/** 驗證任意輸入；版本不符與格式錯誤分開回報，絕不拋出例外。 */
export function parseMessage(input: unknown): ParseResult {
  if (typeof input === 'object' && input !== null && 'v' in input) {
    const v = (input as { v: unknown }).v;
    if (v !== PROTOCOL_VERSION) {
      return { ok: false, code: 'unsupported_version', detail: `v=${JSON.stringify(v)}，支援 ${PROTOCOL_VERSION}` };
    }
  }
  const result = Message.safeParse(input);
  if (result.success) return { ok: true, message: result.data };
  const detail = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  return { ok: false, code: 'invalid_message', detail };
}

export function isMilestone(event: EventName): event is MilestoneEvent {
  return (MILESTONE_EVENTS as readonly string[]).includes(event);
}
