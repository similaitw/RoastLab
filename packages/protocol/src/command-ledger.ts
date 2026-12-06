import type { AckMessage, CommandMessage } from './types.ts';
import { PROTOCOL_VERSION } from './types.ts';

/**
 * 指令冪等帳本：同一 request_id 重送時回傳先前的 ack，不重複執行。
 * 同 request_id 但內容不同，視為用戶端錯誤並拒絕。
 * 主控（ESP32）端與模擬器共用此邏輯。
 */
export class CommandLedger {
  #entries = new Map<string, { fingerprint: string; ack: AckMessage }>();
  readonly #limit: number;

  constructor(limit = 256) {
    this.#limit = limit;
  }

  handle(cmd: CommandMessage, execute: (cmd: CommandMessage) => Omit<AckMessage, 'v' | 'type' | 'request_id'>): {
    ack: AckMessage;
    replayed: boolean;
  } {
    const fingerprint = JSON.stringify([cmd.session_id, cmd.action, cmd.params ?? null]);
    const prev = this.#entries.get(cmd.request_id);
    if (prev) {
      if (prev.fingerprint !== fingerprint) {
        return {
          ack: { v: PROTOCOL_VERSION, type: 'ack', request_id: cmd.request_id, ok: false, reason: 'request_id 已用於不同指令' },
          replayed: false,
        };
      }
      return { ack: prev.ack, replayed: true };
    }
    const ack: AckMessage = { v: PROTOCOL_VERSION, type: 'ack', request_id: cmd.request_id, ...execute(cmd) };
    this.#entries.set(cmd.request_id, { fingerprint, ack });
    if (this.#entries.size > this.#limit) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    return { ack, replayed: false };
  }
}
