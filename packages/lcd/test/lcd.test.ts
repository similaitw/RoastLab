import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatLcd, formatRoR, formatTemp, formatTime, type LcdInput } from '../src';

const dir = fileURLToPath(new URL('../fixtures/', import.meta.url));

describe('黃金向量：LCD 1602 版面', () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(dir + file, 'utf8'));
    it(`${file}：${data.description}`, () => {
      expect(formatLcd(data.input)).toEqual(data.expected);
    });
  }
});

describe('欄位格式', () => {
  it('溫度與 RoR 邊界', () => {
    expect(formatTemp(0)).toBe('  0.0');
    expect(formatTemp(-5.25)).toBe(' -5.3');
    expect(formatTemp(1000.4)).toBe(' 1000');
    expect(formatRoR(99.96)).toBe(' +100');
    expect(formatRoR(0)).toBe(' +0.0');
    expect(formatRoR(-5000)).toBe(' -999');
  });

  it('時間上限與入豆前長時間監測', () => {
    expect(formatTime({ state: 'ROASTING', elapsedMs: 200 * 60_000, chargeMs: 0, dropMs: null })).toBe('99:59');
    expect(formatTime({ state: 'PREHEAT', elapsedMs: 25 * 60_000, chargeMs: null, dropMs: null })).toBe('P25m ');
  });

  it('屬性：任何輸入下兩行皆為 16 個 ASCII 字元', () => {
    const temp = fc.option(fc.double({ min: -50, max: 2000, noNaN: true }), { nil: null });
    const ms = fc.integer({ min: 0, max: 10 * 3600_000 });
    const input: fc.Arbitrary<LcdInput> = fc.record({
      state: fc.constantFrom('IDLE', 'PREHEAT', 'ROASTING', 'COOLING', 'DONE'),
      bt: temp,
      et: temp,
      xt: temp,
      faults: fc.record(
        { bt: fc.constantFrom('open', 'short_gnd', 'no_response'), xt: fc.constantFrom('open', 'out_of_range') },
        { requiredKeys: [] },
      ),
      btRor: fc.option(fc.double({ min: -10000, max: 10000, noNaN: true }), { nil: null }),
      elapsedMs: ms,
      chargeMs: fc.option(ms, { nil: null }),
      dryEndMs: fc.option(ms, { nil: null }),
      fcStartMs: fc.option(ms, { nil: null }),
      dropMs: fc.option(ms, { nil: null }),
      wifiClients: fc.nat(50),
      usb: fc.boolean(),
      storageOk: fc.boolean(),
      clockS: fc.nat(100_000),
      enabled: fc.record({ et: fc.boolean(), xt: fc.boolean() }, { requiredKeys: [] }),
    });
    fc.assert(
      fc.property(input, (i) => {
        for (const line of formatLcd(i)) expect(line).toMatch(/^[\x20-\x7e]{16}$/);
      }),
    );
  });
});
