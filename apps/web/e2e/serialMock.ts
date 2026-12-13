import type { Page } from '@playwright/test';

/**
 * 瀏覽器內的假 V0.4 序列埠（navigator.serial），供版面截圖測試用；不是真實 USB 驗證。
 * 每次 READ 豆溫上升 `rise` 度，讓曲線有東西可看。會移除 navigator.usb，讓 Android UA 也走 Web Serial 假埠。
 */
export async function installSerialMock(page: Page, opts: { bt?: number; rise?: number } = {}): Promise<void> {
  await page.addInitScript(
    ({ start, rise }) => {
      const enc = new TextEncoder();
      const dec = new TextDecoder();
      let bt = start;
      let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
      const emit = (text: string) => ctrl?.enqueue(enc.encode(text));
      const port = {
        readable: null as ReadableStream<Uint8Array> | null,
        writable: null as WritableStream<Uint8Array> | null,
        async open() {
          let pending = '';
          port.readable = new ReadableStream<Uint8Array>({
            start: (c) => {
              ctrl = c;
            },
          });
          port.writable = new WritableStream<Uint8Array>({
            write: (chunk) => {
              pending += dec.decode(chunk);
              let nl: number;
              while ((nl = pending.indexOf('\n')) !== -1) {
                const cmd = pending.slice(0, nl).trim();
                pending = pending.slice(nl + 1);
                if (cmd === 'READ') {
                  emit(`28.19,-1.00,${bt.toFixed(2)}\r\n`);
                  bt += rise;
                } else if (cmd === 'STOP') emit('# DEBUG OFF\r\n');
                else if (cmd === 'UNITS,C') emit('# OK\r\n');
                else if (cmd === 'VER') emit('# RoastLab ESP32 V0.4\r\n');
              }
            },
          });
          emit('rst:0x1 (POWERON_RESET)\r\n');
        },
        async close() {
          try {
            ctrl?.close();
          } catch {
            // already closed
          }
        },
      };
      delete (Navigator.prototype as unknown as { usb?: unknown }).usb;
      delete (navigator as unknown as { usb?: unknown }).usb;
      Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => port }, configurable: true });
    },
    { start: opts.bt ?? 26, rise: opts.rise ?? 0 },
  );
}
