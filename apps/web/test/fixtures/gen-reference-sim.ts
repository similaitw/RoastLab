/**
 * 產生 reference-sim.json：以確定性模擬器（seed 固定）跑一整批示範烘焙，轉成 RoastRecord。
 * 這是模擬資料（simulated: true），非實測；僅供參考曲線的測試與展示。
 * 用法：pnpm exec tsx apps/web/test/fixtures/gen-reference-sim.ts > apps/web/test/fixtures/reference-sim.json
 */
import type { Event, Sample } from '@roastlab/protocol';
import { VirtualDevice, runDemo } from '@roastlab/simulator';
import { RECORD_SCHEMA_VERSION, type RoastRecord } from '../../src/history/types';

const device = new VirtualDevice({ seed: 42, bootId: 'sim-boot-fixture' });
const messages = runDemo(device);
const samples = messages.filter((m): m is Sample => m.type === 'sample');
const events = messages.filter((m): m is Event => m.type === 'event');
const hello = device.hello();

const record: RoastRecord = {
  schema: RECORD_SCHEMA_VERSION,
  id: 'fixture-sim-seed42',
  createdAt: '2026-01-01T00:00:00.000Z',
  title: '模擬參考（seed 42）',
  notes: '由 RoastLab 模擬器產生的示範批次，非實測資料。',
  simulated: hello.device.simulated,
  source: {
    bootId: device.bootId,
    sessionId: samples[0]?.session_id ?? null,
    model: hello.device.model,
    firmware: hello.device.firmware,
  },
  samples,
  events,
};
process.stdout.write(JSON.stringify(record) + '\n');
