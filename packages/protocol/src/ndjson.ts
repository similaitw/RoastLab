import { parseMessage, type Message, type ParseResult } from './messages';

/** 編碼為單行 NDJSON（含結尾換行）。 */
export function encodeLine(message: Message): string {
  return `${JSON.stringify(message)}\n`;
}

export type DecodedLine = ParseResult | { ok: false; code: 'invalid_json'; detail: string };

/**
 * 串流解碼：可餵入任意切分的文字片段，逐行回傳解析結果。
 * 壞行回報錯誤後繼續處理後續行，不中斷串流。
 */
export class NdjsonDecoder {
  private buffer = '';

  constructor(private readonly maxLineLength = 64 * 1024) {}

  push(chunk: string): DecodedLine[] {
    this.buffer += chunk;
    const out: DecodedLine[] = [];
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim() === '') continue;
      out.push(decodeLine(line));
    }
    if (this.buffer.length > this.maxLineLength) {
      this.buffer = '';
      out.push({ ok: false, code: 'invalid_json', detail: `單行超過 ${this.maxLineLength} 字元，已丟棄` });
    }
    return out;
  }
}

export function decodeLine(line: string): DecodedLine {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (e) {
    return { ok: false, code: 'invalid_json', detail: (e as Error).message };
  }
  return parseMessage(value);
}
