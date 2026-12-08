import { describe, expect, it } from 'vitest';
import { chooseMode } from '../src/connection';

const loc = (url: string) => {
  const u = new URL(url);
  return { search: u.search, protocol: u.protocol, hostname: u.hostname, host: u.host };
};

describe('chooseMode (V0.6 Web Serial 優先)', () => {
  it('HTTPS 網址（如 GitHub Pages / Vercel）預設進入 Web Serial 直連模式', () => {
    expect(chooseMode(loc('https://similaitw.github.io/RoastLab/'), false)).toEqual({
      mode: 'serial',
      url: 'serial://usb',
    });
  });

  it('本機開發與 localhost 預設進入 Web Serial 直連模式', () => {
    expect(chooseMode(loc('http://localhost:5173/'), true)).toEqual({ mode: 'serial', url: 'serial://usb' });
    expect(chooseMode(loc('http://127.0.0.1:5173/'), false)).toEqual({ mode: 'serial', url: 'serial://usb' });
  });

  it('區網裝置以 http IP 提供頁面時連同主機 /ws', () => {
    expect(chooseMode(loc('http://192.168.4.1/'), false)).toEqual({ mode: 'device', url: 'ws://192.168.4.1/ws' });
  });

  it('?ws 指定位址、?demo 強制展示模式、?serial 強制序列埠模式', () => {
    expect(chooseMode(loc('https://x.vercel.app/?ws=wss://dev.example/ws'), false)).toEqual({
      mode: 'device',
      url: 'wss://dev.example/ws',
    });
    expect(chooseMode(loc('https://similaitw.github.io/RoastLab/?demo'), false).mode).toBe('demo');
    expect(chooseMode(loc('http://192.168.4.1/?serial'), false).mode).toBe('serial');
  });
});
