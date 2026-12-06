import {
  CHANNELS,
  EVENT_SOURCES,
  FAULT_CODES,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  ROAST_EVENTS,
  type Message,
} from './types.ts';

export type ValidationResult =
  | { ok: true; message: Message }
  | { ok: false; errors: string[] };

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNonEmptyString = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const isUint = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isFiniteNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** K 型熱電偶物理可量測範圍（MAX31855 規格約 -200～1350 °C），超出視為資料錯誤。 */
export const TEMP_MIN_C = -200;
export const TEMP_MAX_C = 1350;

function checkSequenced(m: Obj, errors: string[]): void {
  if (!isNonEmptyString(m.session_id)) errors.push('session_id 必須為非空字串');
  if (!isNonEmptyString(m.boot_id)) errors.push('boot_id 必須為非空字串');
  if (!isUint(m.seq)) errors.push('seq 必須為非負整數');
  if (!isUint(m.elapsed_ms)) errors.push('elapsed_ms 必須為非負整數');
}

function checkTemp(name: string, value: unknown, errors: string[]): void {
  if (value === null) return;
  if (!isFiniteNumber(value)) {
    errors.push(`${name} 必須為數值或 null（不可省略，缺值不可用 0 或字串代替）`);
    return;
  }
  if (value < TEMP_MIN_C || value > TEMP_MAX_C) {
    errors.push(`${name}=${value} 超出 K 型熱電偶範圍 ${TEMP_MIN_C}～${TEMP_MAX_C} °C`);
  }
}

function checkSample(m: Obj, errors: string[]): void {
  checkSequenced(m, errors);
  for (const ch of CHANNELS) {
    if (!(ch in m)) {
      errors.push(`${ch} 欄位缺漏；無效值須明確為 null`);
      continue;
    }
    checkTemp(ch, m[ch], errors);
  }
  if (m.faults !== undefined) {
    if (!isObj(m.faults)) {
      errors.push('faults 必須為物件');
      return;
    }
    for (const [ch, code] of Object.entries(m.faults)) {
      if (!(CHANNELS as readonly string[]).includes(ch)) {
        errors.push(`faults 含未知通道 ${ch}`);
        continue;
      }
      if (!(FAULT_CODES as readonly unknown[]).includes(code)) {
        errors.push(`faults.${ch} 未知故障碼 ${String(code)}`);
      }
      if (m[ch] !== null) {
        errors.push(`${ch} 有故障 ${String(code)} 時溫度必須為 null`);
      }
    }
  }
}

function checkEvent(m: Obj, errors: string[]): void {
  checkSequenced(m, errors);
  if (!(ROAST_EVENTS as readonly unknown[]).includes(m.event)) {
    errors.push(`未知事件 ${String(m.event)}`);
  }
  if (!(EVENT_SOURCES as readonly unknown[]).includes(m.source)) {
    errors.push(`未知事件來源 ${String(m.source)}`);
  }
  if (m.bt !== undefined) checkTemp('bt', m.bt, errors);
}

/**
 * 驗證一則已解析的 JSON 訊息。版本不符一律拒絕（協商由上層 hello 處理）。
 * 不做任何型別轉換，原始值原樣保留。
 */
export function validateMessage(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ['訊息必須為 JSON 物件'] };

  if (input.v !== PROTOCOL_VERSION) {
    return { ok: false, errors: [`協定版本不符：收到 ${String(input.v)}，支援 ${PROTOCOL_VERSION}`] };
  }
  if (!(MESSAGE_TYPES as readonly unknown[]).includes(input.type)) {
    return { ok: false, errors: [`未知訊息種類 ${String(input.type)}`] };
  }

  switch (input.type) {
    case 'hello':
      if (!isNonEmptyString(input.device)) errors.push('device 必須為非空字串');
      if (input.source !== 'hardware' && input.source !== 'simulator') errors.push('source 必須為 hardware 或 simulator');
      if (!Array.isArray(input.capabilities) || !input.capabilities.every((c) => typeof c === 'string')) {
        errors.push('capabilities 必須為字串陣列');
      }
      if (!isNonEmptyString(input.boot_id)) errors.push('boot_id 必須為非空字串');
      break;
    case 'status':
      if (!isNonEmptyString(input.boot_id)) errors.push('boot_id 必須為非空字串');
      if (!isNonEmptyString(input.state)) errors.push('state 必須為非空字串');
      break;
    case 'sample':
      checkSample(input, errors);
      break;
    case 'event':
      checkEvent(input, errors);
      break;
    case 'command':
      if (!isNonEmptyString(input.request_id)) errors.push('request_id 必須為非空字串');
      if (!isNonEmptyString(input.session_id)) errors.push('session_id 必須為非空字串');
      if (!isNonEmptyString(input.action)) errors.push('action 必須為非空字串');
      if (input.params !== undefined && !isObj(input.params)) errors.push('params 必須為物件');
      break;
    case 'ack':
      if (!isNonEmptyString(input.request_id)) errors.push('request_id 必須為非空字串');
      if (typeof input.ok !== 'boolean') errors.push('ok 必須為布林值');
      if (input.seq !== undefined && !isUint(input.seq)) errors.push('seq 必須為非負整數');
      break;
    case 'error':
      if (!isNonEmptyString(input.code)) errors.push('code 必須為非空字串');
      if (typeof input.message !== 'string') errors.push('message 必須為字串');
      break;
    case 'history_request':
      if (!isNonEmptyString(input.request_id)) errors.push('request_id 必須為非空字串');
      if (!isNonEmptyString(input.session_id)) errors.push('session_id 必須為非空字串');
      if (!isNonEmptyString(input.boot_id)) errors.push('boot_id 必須為非空字串');
      if (!isUint(input.after_seq)) errors.push('after_seq 必須為非負整數');
      break;
    case 'history_chunk':
      if (!isNonEmptyString(input.request_id)) errors.push('request_id 必須為非空字串');
      if (!Array.isArray(input.items)) {
        errors.push('items 必須為陣列');
      } else {
        input.items.forEach((item, i) => {
          const r = validateMessage(item);
          if (!r.ok) errors.push(...r.errors.map((e) => `items[${i}]: ${e}`));
          else if (r.message.type !== 'sample' && r.message.type !== 'event') {
            errors.push(`items[${i}]: 只能包含 sample 或 event`);
          }
        });
      }
      break;
    case 'history_end':
      if (!isNonEmptyString(input.request_id)) errors.push('request_id 必須為非空字串');
      if (input.last_seq !== null && !isUint(input.last_seq)) errors.push('last_seq 必須為非負整數或 null');
      break;
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, message: input as unknown as Message };
}
