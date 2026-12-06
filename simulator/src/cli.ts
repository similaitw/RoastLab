/**
 * RoastLab 模擬器 CLI。輸出皆為模擬資料（hello.device.simulated = true）。
 *
 *   pnpm sim -- --ws 8765            WebSocket 伺服器（每訊息一個 JSON）
 *   pnpm sim -- --stdout             NDJSON 到 stdout；stdin 可送 NDJSON 命令
 *   pnpm sim -- --stdout --fast      不等真實時間，直接跑完示範批次
 *
 * 其他選項：--seed <n>、--speed <倍率>、--manual（不跑示範操作員，由客戶端下命令）、
 *           --fault <名稱>（xt-open、drop、dup、reorder、sd-fail，可重複）
 */
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { WebSocketServer, type WebSocket } from 'ws';
import { encodeLine, type Message } from '@roastlab/protocol';
import { VirtualDevice, type Fault } from './device';
import { DemoOperator, runDemo } from './scenario';

const PRESET_FAULTS: Record<string, Fault> = {
  'xt-open': { kind: 'sensor', channel: 'xt', fault: 'open', from_ms: 180_000, to_ms: 240_000 },
  drop: { kind: 'transport_drop', from_ms: 120_000, to_ms: 150_000 },
  dup: { kind: 'duplicate', from_ms: 90_000, to_ms: 100_000 },
  reorder: { kind: 'reorder', from_ms: 100_000, to_ms: 110_000 },
  'sd-fail': { kind: 'storage_failure', from_ms: 300_000, to_ms: 310_000 },
};

// pnpm 會把 `pnpm sim -- --ws 8765` 中的 `--` 原樣傳入，需略過
const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === '--' ? argv.slice(1) : argv,
  options: {
    ws: { type: 'string' },
    stdout: { type: 'boolean', default: false },
    fast: { type: 'boolean', default: false },
    seed: { type: 'string', default: '1' },
    speed: { type: 'string', default: '1' },
    manual: { type: 'boolean', default: false },
    fault: { type: 'string', multiple: true, default: [] },
  },
});

const faults = values.fault.map((name) => {
  const f = PRESET_FAULTS[name];
  if (!f) throw new Error(`未知故障 ${name}，可用：${Object.keys(PRESET_FAULTS).join('、')}`);
  return f;
});
const device = new VirtualDevice({ seed: Number(values.seed), faults });
const speed = Number(values.speed);
if (!(speed > 0)) throw new Error('--speed 需為正數');

if (values.fast) {
  for (const m of runDemo(device)) process.stdout.write(encodeLine(m));
  process.exit(0);
}

const sinks: ((m: Message) => void)[] = [];
const broadcast = (messages: readonly Message[]) => messages.forEach((m) => sinks.forEach((s) => s(m)));
const operator = values.manual ? null : new DemoOperator(device);

if (values.stdout) {
  sinks.push((m) => process.stdout.write(encodeLine(m)));
  process.stdout.write(encodeLine(device.hello()));
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim() === '') return;
    let input: unknown;
    try {
      input = JSON.parse(line);
    } catch {
      input = line;
    }
    const r = device.receive(input);
    r.replies.forEach((m) => process.stdout.write(encodeLine(m)));
    broadcast(r.broadcast);
  });
}

if (values.ws) {
  const port = Number(values.ws);
  const clients = new Set<WebSocket>();
  const wss = new WebSocketServer({ port });
  sinks.push((m) => {
    const text = JSON.stringify(m);
    clients.forEach((c) => c.readyState === c.OPEN && c.send(text));
  });
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify(device.hello()));
    ws.send(JSON.stringify(device.status()));
    ws.on('message', (data) => {
      let input: unknown;
      try {
        input = JSON.parse(data.toString());
      } catch {
        input = data.toString();
      }
      const r = device.receive(input);
      r.replies.forEach((m) => ws.send(JSON.stringify(m)));
      broadcast(r.broadcast);
    });
    ws.on('close', () => clients.delete(ws));
  });
  console.error(`[模擬器] WebSocket ws://localhost:${port}（模擬資料，非實測）`);
}

if (sinks.length === 0) {
  console.error('請指定 --ws <port> 或 --stdout');
  process.exit(1);
}

const TICK_MS = 100;
broadcast(operator?.observe([]) ?? []);
setInterval(() => {
  const live = device.advance(TICK_MS * speed);
  broadcast(live);
  if (operator) broadcast(operator.observe(live));
}, TICK_MS);
