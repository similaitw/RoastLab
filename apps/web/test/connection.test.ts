import { describe, expect, it } from 'vitest';
import { chooseMode } from '../src/connection';

const loc = (url: string) => {
  const u = new URL(url);
  return { search: u.search, protocol: u.protocol, hostname: u.hostname, host: u.host };
};

describe('chooseMode', () => {
  it('HTTPS 網址（如 Vercel）未指定 ws 時用展示模式，避免連 ws:// 被瀏覽器擋下', () => {
    expect(chooseMode(loc('https://roast-lab.vercel.app/'), false).mode).toBe('demo');
  });

  it('由 ESP32 以 http 提供時連同主機 /ws', () => {
    expect(chooseMode(loc('http://192.168.4.1/'), false)).toEqual({ mode: 'device', url: 'ws://192.168.4.1/ws' });
  });

  it('開發模式連本機模擬器 8765 埠', () => {
    expect(chooseMode(loc('http://192.168.1.5:5173/'), true)).toEqual({ mode: 'device', url: 'ws://192.168.1.5:8765' });
  });

  it('?ws 指定位址優先；?demo 強制展示模式', () => {
    expect(chooseMode(loc('https://x.vercel.app/?ws=wss://dev.example/ws'), false)).toEqual({ mode: 'device', url: 'wss://dev.example/ws' });
    expect(chooseMode(loc('http://192.168.4.1/?demo'), false).mode).toBe('demo');
  });
});
