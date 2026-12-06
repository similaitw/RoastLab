import { parseMessage, type Message, type ParseResult } from './messages';

/** 編碼為單行 NDJSON（含結尾換行）。 */
export function encodeLine(message: Message): string {
  return `${JSON.stringify(message)}\n`;
}

export type DecodedLine = ParseResult | { ok: false; code: 'invalid_json'; detail: string };

export interface NumberedLine {
  /** 原始串流中的行號（從 1 起，含空白行）。 */
  line: number;
  result: DecodedLine;
}

/**
 * 串流解碼：可餵入任意切分的文字或位元組片段（USB Serial 可能把多位元組 UTF-8 字元切斷），逐行回傳解析結果。
 * 壞行回報錯誤後繼續處理後續行，不中斷串流。
 */
export class NdjsonDecoder {
  private buffer = '';
  private lineNo = 0;
  private readonly utf8 = new TextDecoder('utf-8');

  constructor(private readonly maxLineLength = 64 * 1024) {}

  push(chunk: string | Uint8Array): DecodedLine[] {
    return this.pushNumbered(chunk).map((l) => l.result);
  }

  /** 同 push，另附行號，供 CLI 等需要指出錯誤位置的工具使用。 */
  pushNumbered(chunk: string | Uint8Array): NumberedLine[] {
    this.buffer += typeof chunk === 'string' ? chunk : this.utf8.decode(chunk, { stream: true });
    const out: NumberedLine[] = [];
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      this.lineNo++;
      if (line.trim() === '') continue;
      out.push({ line: this.lineNo, result: decodeLine(line) });
    }
    if (this.buffer.length > this.maxLineLength) {
      this.buffer = '';
      this.lineNo++;
      out.push({ line: this.lineNo, result: { ok: false, code: 'invalid_json', detail: `單行超過 ${this.maxLineLength} 字元，已丟棄` } });
    }
    return out;
  }

  /** 串流結束：處理最後一行（檔案結尾可能沒有換行）。 */
  end(): NumberedLine[] {
    this.buffer += this.utf8.decode();
    const line = this.buffer.replace(/\r$/, '');
    this.buffer = '';
    if (line.trim() === '') return [];
    this.lineNo++;
    return [{ line: this.lineNo, result: decodeLine(line) }];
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
