import {
  PROTOCOL_VERSION,
  type Channel,
  type EventMessage,
  type FaultCode,
  type Faults,
  type HelloMessage,
  type Message,
  type RoastEventName,
  type SampleMessage,
} from '../../packages/protocol/src/index.ts';
import { applyEvent, initialProgress, startPreheat, suggestTurningPoint, type RoastProgress } from '../../packages/roast-engine/src/index.ts';

/**
 * 確定性烘焙模擬器：相同參數與 seed 產生完全相同的輸出。
 * 模型為簡化的一階熱傳，僅供開發與測試，輸出一律標示 source=simulator，不代表實測曲線。
 */

export interface FaultWindow {
  channel: Channel;
  code: FaultCode;
  startS: number;
  endS: number;
}

export interface SimOptions {
  seed: number;
  intervalMs: number;
  /** 預熱監測時間，之後模擬入豆。 */
  preheatS: number;
  dryEndC: number;
  fcStartC: number;
  fcEndC: number;
  dropC: number;
  /** 下豆後繼續輸出秒數。 */
  postDropS: number;
  /** 安全上限：未達下豆溫度時於此結束。 */
  maxDurationS: number;
  /** 是否由模擬操作者自動記錄事件。 */
  events: boolean;
  faults: FaultWindow[];
  /** 0～1，樣本遺失率（序號仍遞增，用於測試缺口）。 */
  dropRate: number;
  /** 0～1，樣本重送率（用於測試去重）。 */
  duplicateRate: number;
  noiseC: number;
  sessionId: string;
  bootId: string;
}

export const DEFAULT_SIM_OPTIONS: SimOptions = {
  seed: 1,
  intervalMs: 500,
  preheatS: 60,
  dryEndC: 150,
  fcStartC: 196,
  fcEndC: 205,
  dropC: 210,
  postDropS: 30,
  maxDurationS: 1800,
  events: true,
  faults: [],
  dropRate: 0,
  duplicateRate: 0,
  noiseC: 0.15,
  sessionId: 'sim-session',
  bootId: 'sim-boot-1',
};

/** MAX6675 只能回報斷偶；其他故障碼僅 MAX31855（BT、ET）適用。 */
export function checkFaultWindow(f: FaultWindow): string | null {
  if (f.channel === 'xt' && f.code !== 'open' && f.code !== 'read_error') {
    return `XT 使用 MAX6675，只能模擬 open 或 read_error，不支援 ${f.code}`;
  }
  if (!(f.endS > f.startS) || f.startS < 0) return `故障區間 ${f.startS}-${f.endS} 無效`;
  return null;
}

/** mulberry32：小型確定性亂數產生器。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 熱電偶轉換器解析度 0.25 °C。 */
const quantize = (c: number): number => Math.round(c * 4) / 4;

export function* simulate(partial: Partial<SimOptions> = {}): Generator<Message> {
  const o: SimOptions = { ...DEFAULT_SIM_OPTIONS, ...partial };
  if (!(o.intervalMs > 0)) throw new RangeError('intervalMs 必須大於 0');
  for (const f of o.faults) {
    const err = checkFaultWindow(f);
    if (err) throw new RangeError(err);
  }

  const rnd = mulberry32(o.seed);
  const noise = (): number => (rnd() + rnd() + rnd() - 1.5) * 2 * o.noiseC;

  const hello: HelloMessage = {
    v: PROTOCOL_VERSION,
    type: 'hello',
    device: 'roastlab-simulator',
    source: 'simulator',
    capabilities: ['sample', 'event'],
    boot_id: o.bootId,
    session_id: o.sessionId,
  };
  yield hello;

  const dt = o.intervalMs / 1000;
  const ambient = 25;
  // 模型狀態：et 爐內空氣、bean 豆溫（不可直接量測）、probe 豆溫探棒、xt 排氣。
  let et = ambient;
  let bean = ambient;
  let probe = ambient;
  let xt = ambient;

  const preheat = startPreheat(initialProgress());
  let progress: RoastProgress = preheat.ok ? preheat.progress : initialProgress();
  let seq = 0;
  let chargeMs: number | null = null;
  let dropMs: number | null = null;
  const btSeen: Array<{ elapsed_ms: number; value: number | null }> = [];

  const maxTicks = Math.floor((o.maxDurationS * 1000) / o.intervalMs);
  for (let tick = 0; tick <= maxTicks; tick++) {
    const elapsed_ms = tick * o.intervalMs;
    const tS = elapsed_ms / 1000;

    // 1. 推進熱模型
    if (chargeMs === null) {
      const etTarget = 220;
      et += ((etTarget - et) * dt) / 20;
      probe += ((et - probe) * dt) / 30;
    } else {
      const sinceCharge = (elapsed_ms - chargeMs) / 1000;
      const etTarget = Math.min(245, 200 + (40 * sinceCharge) / 600) - 35 * Math.exp(-sinceCharge / 40);
      et += ((etTarget - et) * dt) / 8;
      if (dropMs === null) {
        // 豆體吸熱隨烘焙進行變慢（含水率下降、吸熱反應），以時間常數漸增近似
        const tauBean = 100 + 0.6 * sinceCharge;
        bean += ((et - bean) * dt) / tauBean;
        probe += ((bean - probe) * dt) / 12;
      } else {
        // 下豆後探棒留在空鍋，回到爐內空氣溫度
        probe += ((et - probe) * dt) / 30;
      }
    }
    xt += ((et - 15 - xt) * dt) / 30;

    // 2. 產生樣本
    const truth: Record<Channel, number> = { bt: probe, et, xt };
    const faults: Faults = {};
    const values: Record<Channel, number | null> = { bt: null, et: null, xt: null };
    for (const ch of ['bt', 'et', 'xt'] as const) {
      const n = noise();
      const f = o.faults.find((w) => w.channel === ch && tS >= w.startS && tS < w.endS);
      if (f) {
        faults[ch] = f.code;
      } else {
        values[ch] = quantize(truth[ch] + n);
      }
    }
    const sample: SampleMessage = {
      v: PROTOCOL_VERSION,
      type: 'sample',
      session_id: o.sessionId,
      boot_id: o.bootId,
      seq: seq++,
      elapsed_ms,
      bt: values.bt,
      et: values.et,
      xt: values.xt,
      ...(Object.keys(faults).length > 0 ? { faults } : {}),
    };
    btSeen.push({ elapsed_ms, value: values.bt });
    const lost = o.dropRate > 0 && rnd() < o.dropRate;
    const dup = o.duplicateRate > 0 && rnd() < o.duplicateRate;
    if (!lost) {
      yield sample;
      if (dup) yield { ...sample };
    }

    // 3. 模擬操作者記錄事件
    if (o.events) {
      const pending: RoastEventName[] = [];
      let tp: { elapsed_ms: number; bt: number } | null = null;
      if (chargeMs === null && tS >= o.preheatS) pending.push('CHARGE');
      if (chargeMs !== null && dropMs === null && progress.events.TP === undefined) {
        tp = suggestTurningPoint(btSeen, chargeMs);
        if (tp !== null) pending.push('TP');
      } else if (chargeMs !== null && dropMs === null) {
        if (progress.events.DRY_END === undefined && probe >= o.dryEndC) pending.push('DRY_END');
        if (progress.events.FC_START === undefined && probe >= o.fcStartC) pending.push('FC_START');
        if (progress.events.FC_END === undefined && progress.events.FC_START !== undefined && probe >= o.fcEndC && o.fcEndC < o.dropC) {
          pending.push('FC_END');
        }
        if (probe >= o.dropC) pending.push('DROP');
      }
      for (const ev of pending) {
        // TP 事件時間為最低點本身（偵測時刻較晚），其餘為記錄當下
        const at = ev === 'TP' && tp !== null ? tp.elapsed_ms : elapsed_ms;
        const r = applyEvent(progress, ev, at);
        if (!r.ok) continue;
        progress = r.progress;
        if (ev === 'CHARGE') {
          chargeMs = elapsed_ms;
          // 入豆：生豆為室溫
          bean = ambient;
        }
        if (ev === 'DROP') dropMs = elapsed_ms;
        const event: EventMessage = {
          v: PROTOCOL_VERSION,
          type: 'event',
          session_id: o.sessionId,
          boot_id: o.bootId,
          seq: seq++,
          elapsed_ms: at,
          event: ev,
          source: ev === 'TP' ? 'auto_detect' : 'simulator',
          bt: ev === 'TP' && tp !== null ? tp.bt : values.bt,
        };
        yield event;
      }
    } else if (chargeMs === null && tS >= o.preheatS) {
      // 無事件模式仍需模擬入豆以產生曲線
      chargeMs = elapsed_ms;
      bean = ambient;
    }

    if (dropMs !== null && elapsed_ms - dropMs >= o.postDropS * 1000) return;
    if (!o.events && chargeMs !== null && probe >= o.dropC && dropMs === null) dropMs = elapsed_ms;
  }
}
