/**
 * RoastLab 通訊協定 v1（草案）型別定義。
 * 對應 PROTOCOL.md；溫度 °C、RoR °C/min、時間毫秒；null 表示無效值，絕不以 0 代替。
 */

export const PROTOCOL_VERSION = 1;

export const CHANNELS = ['bt', 'et', 'xt'] as const;
export type Channel = (typeof CHANNELS)[number];

/** MAX31855 可回報 open / short_gnd / short_vcc；MAX6675 僅能偵測 open。 */
export const FAULT_CODES = ['open', 'short_gnd', 'short_vcc', 'read_error'] as const;
export type FaultCode = (typeof FAULT_CODES)[number];

export const ROAST_EVENTS = [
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
export type RoastEventName = (typeof ROAST_EVENTS)[number];

/** 事件來源：manual 為人工；auto_detect 為輔助偵測（僅建議，可修正）；simulator 為模擬操作。 */
export const EVENT_SOURCES = ['manual', 'auto_detect', 'simulator'] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const MESSAGE_TYPES = [
  'hello',
  'status',
  'sample',
  'event',
  'command',
  'ack',
  'error',
  'history_request',
  'history_chunk',
  'history_end',
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

interface Base {
  v: number;
  type: MessageType;
}

/** 序號空間：session_id + boot_id；樣本與事件共用。 */
interface Sequenced extends Base {
  session_id: string;
  boot_id: string;
  seq: number;
  elapsed_ms: number;
}

export interface HelloMessage extends Base {
  type: 'hello';
  device: string;
  firmware?: string;
  /** 資料來源；模擬器必須為 'simulator'，以免誤標為實測。 */
  source: 'hardware' | 'simulator';
  capabilities: string[];
  boot_id: string;
  session_id?: string;
}

export interface StatusMessage extends Base {
  type: 'status';
  boot_id: string;
  session_id?: string;
  state: string;
  storage?: 'ok' | 'full' | 'missing' | 'error' | 'unknown';
  links?: Record<string, 'up' | 'down'>;
}

export type Faults = Partial<Record<Channel, FaultCode>>;

export interface SampleMessage extends Sequenced {
  type: 'sample';
  bt: number | null;
  et: number | null;
  xt: number | null;
  faults?: Faults;
}

export interface EventMessage extends Sequenced {
  type: 'event';
  event: RoastEventName;
  source: EventSource;
  bt?: number | null;
}

export interface CommandMessage extends Base {
  type: 'command';
  request_id: string;
  session_id: string;
  action: string;
  params?: Record<string, unknown>;
}

export interface AckMessage extends Base {
  type: 'ack';
  request_id: string;
  ok: boolean;
  /** 指令成功產生正式事件時的序號。 */
  seq?: number;
  reason?: string;
}

export interface ErrorMessage extends Base {
  type: 'error';
  code: string;
  message: string;
  request_id?: string;
}

export interface HistoryRequestMessage extends Base {
  type: 'history_request';
  request_id: string;
  session_id: string;
  boot_id: string;
  after_seq: number;
}

export interface HistoryChunkMessage extends Base {
  type: 'history_chunk';
  request_id: string;
  items: Array<SampleMessage | EventMessage>;
}

export interface HistoryEndMessage extends Base {
  type: 'history_end';
  request_id: string;
  last_seq: number | null;
  /** 主控端已無法提供的序號區段（例如 SD 毀損），須明確回報。 */
  missing?: Array<[number, number]>;
}

export type Message =
  | HelloMessage
  | StatusMessage
  | SampleMessage
  | EventMessage
  | CommandMessage
  | AckMessage
  | ErrorMessage
  | HistoryRequestMessage
  | HistoryChunkMessage
  | HistoryEndMessage;

export type SequencedMessage = SampleMessage | EventMessage;
