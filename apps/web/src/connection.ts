import { DeviceClient, type SocketLike } from './client';
import type { DemoController } from './demo';
import { WebSerialController } from './serial';

export type ConnectionMode = 'serial' | 'device' | 'demo';

export interface Connection {
  mode: ConnectionMode;
  client: DeviceClient;
  demo: DemoController | null;
  serial: WebSerialController | null;
}

/**
 * V0.6 連線模式路由：
 * - `?demo`：強制展示模式（瀏覽器內模擬器）。
 * - `?serial`：強制 Web Serial 直接連 ESP32（USB 115200 baud，每 500ms READ）。
 * - `?ws=<網址>`：連指定 WebSocket 裝置或模擬器。
 * - HTTPS 託管網頁（GitHub Pages／Vercel）或本機開發（localhost / 127.0.0.1）：預設進入 Web Serial 模式直連 ESP32。
 * - 區網裝置內建 HTTP 頁面（如 http://192.168.4.1/）：連同主機 `/ws`。
 */
export function chooseMode(
  loc: Pick<Location, 'search' | 'protocol' | 'hostname' | 'host'>,
  dev: boolean,
): { mode: ConnectionMode; url: string } {
  const params = new URLSearchParams(loc.search);
  const ws = params.get('ws');
  if (params.has('demo')) return { mode: 'demo', url: 'demo://local' };
  if (params.has('serial')) return { mode: 'serial', url: 'serial://usb' };
  if (ws) return { mode: 'device', url: ws };
  if (dev || loc.protocol === 'https:' || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') {
    return { mode: 'serial', url: 'serial://usb' };
  }
  return { mode: 'device', url: `ws://${loc.host}/ws` };
}

export async function createConnection(): Promise<Connection> {
  const { mode, url } = chooseMode(location, import.meta.env.DEV);
  if (mode === 'serial') {
    const serial = new WebSerialController();
    return { mode, demo: null, serial, client: new DeviceClient(url, serial.factory) };
  }
  if (mode === 'demo') {
    const { DemoController } = await import('./demo');
    const demo = new DemoController({ speed: 10, auto: false });
    return { mode, demo, serial: null, client: new DeviceClient(url, demo.factory) };
  }
  return { mode, demo: null, serial: null, client: new DeviceClient(url, (u) => new WebSocket(u) as unknown as SocketLike) };
}
