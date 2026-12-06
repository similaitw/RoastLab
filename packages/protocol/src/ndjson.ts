/**
 * UTF-8 NDJSON 編解碼。USB Serial 會把一行切成多段送達，
 * 解碼器需緩衝不完整的行，並逐行回報解析錯誤（不中斷整個串流）。
 */

export function encodeLine(message: unknown): string {
  return JSON.stringify(message) + '\n';
}

export type DecodedLine =
  | { line: number; ok: true; value: unknown; raw: string }
  | { line: number; ok: false; error: string; raw: string };

/** 單行上限，避免裝置異常時無止盡緩衝。 */
export const MAX_LINE_BYTES = 64 * 1024;

export class NdjsonDecoder {
  #buffer = '';
  #line = 0;
  #decoder = new TextDecoder('utf-8', { fatal: false });

  /** 餵入一段資料（字串或位元組），回傳此段中已完整的行。 */
  push(chunk: string | Uint8Array): DecodedLine[] {
    this.#buffer += typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    const out: DecodedLine[] = [];
    let idx: number;
    while ((idx = this.#buffer.indexOf('\n')) >= 0) {
      const raw = this.#buffer.slice(0, idx).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(idx + 1);
      this.#line++;
      if (raw.trim() === '') continue;
      out.push(this.#parse(raw));
    }
    if (this.#buffer.length > MAX_LINE_BYTES) {
      this.#line++;
      out.push({ line: this.#line, ok: false, error: `單行超過 ${MAX_LINE_BYTES} 位元組，已丟棄`, raw: this.#buffer.slice(0, 80) });
      this.#buffer = '';
    }
    return out;
  }

  /** 串流結束：處理最後一行（可能沒有換行結尾）。 */
  end(): DecodedLine[] {
    this.#buffer += this.#decoder.decode();
    const raw = this.#buffer.replace(/\r$/, '');
    this.#buffer = '';
    if (raw.trim() === '') return [];
    this.#line++;
    return [this.#parse(raw)];
  }

  #parse(raw: string): DecodedLine {
    try {
      return { line: this.#line, ok: true, value: JSON.parse(raw), raw };
    } catch (e) {
      return { line: this.#line, ok: false, error: `JSON 解析失敗：${(e as Error).message}`, raw };
    }
  }
}
