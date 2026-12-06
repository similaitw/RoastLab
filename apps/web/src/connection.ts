import { DeviceClient, type SocketLike } from './client';
import type { DemoController } from './demo';

export type ConnectionMode = 'device' | 'demo';

export interface Connection {
  mode: ConnectionMode;
  client: DeviceClient;
  demo: DemoController | null;
}

/**
 * 決定連線方式：
 * - `?demo`：強制展示模式（瀏覽器內模擬器）。
 * - `?ws=<網址>`：連指定裝置或模擬器（HTTPS 頁面需用 wss://）。
 * - 開發模式：連本機模擬器 ws://<主機>:8765。
 * - 由 ESP32（http）提供頁面：連同主機的 /ws。
 * - 由 HTTPS 網址（如 Vercel）開啟且未指定 ws：瀏覽器不允許連 ws://，也沒有裝置可連，改用展示模式。
 */
export function chooseMode(loc: Pick<Location, 'search' | 'protocol' | 'hostname' | 'host'>, dev: boolean): { mode: ConnectionMode; url: string } {
  const params = new URLSearchParams(loc.search);
  const ws = params.get('ws');
  if (params.has('demo')) return { mode: 'demo', url: 'demo://local' };
  if (ws) return { mode: 'device', url: ws };
  if (dev) return { mode: 'device', url: `ws://${loc.hostname}:8765` };
  if (loc.protocol === 'https:') return { mode: 'demo', url: 'demo://local' };
  return { mode: 'device', url: `ws://${loc.host}/ws` };
}

export async function createConnection(): Promise<Connection> {
  const { mode, url } = chooseMode(location, import.meta.env.DEV);
  if (mode === 'demo') {
    // 展示模式才載入模擬器程式，部署到 ESP32 的頁面不需下載這部分
    const { DemoController } = await import('./demo');
    const demo = new DemoController({ speed: 10, auto: false });
    return { mode, demo, client: new DeviceClient(url, demo.factory) };
  }
  return { mode, demo: null, client: new DeviceClient(url, (u) => new WebSocket(u) as unknown as SocketLike) };
}
