/**
 * 簡化熱力模型，只為產生「形狀合理」的模擬曲線供開發測試，不代表任何實機數據。
 * 以固定 100 ms 內部步長積分，結果只取決於種子與輸入，與呼叫切分方式無關。
 */

export const MODEL_STEP_MS = 100;

/** mulberry32：小型可重現亂數產生器。 */
export function createRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ThermalState {
  /** 環境（鍋爐）溫度 */
  et: number;
  /** 豆體實際溫度 */
  bean: number;
  /** BT 探棒溫度（有熱慣性，入豆後下降形成回溫點） */
  probe: number;
  /** 排氣溫度 */
  xt: number;
}

export type Phase = 'empty' | 'beans' | 'dropped';

export interface ThermalInputs {
  phase: Phase;
  /** 火力 0–100 % */
  power: number;
}

export interface ThermalParams {
  ambient: number;
  /** 火力 100% 時 ET 趨近的溫度 */
  maxEt: number;
  etTauS: number;
  /** 豆子吸熱對 ET 的負載係數 */
  loadPerS: number;
  beanGainPerS: number;
  probeTauBeansS: number;
  probeTauEmptyS: number;
  xtTauS: number;
}

export const DEFAULT_PARAMS: ThermalParams = {
  ambient: 25,
  maxEt: 300,
  etTauS: 60,
  loadPerS: 0.012,
  beanGainPerS: 0.0045,
  probeTauBeansS: 35,
  probeTauEmptyS: 30,
  xtTauS: 45,
};

export const preheatedState = (et = 200): ThermalState => ({ et, bean: DEFAULT_PARAMS.ambient, probe: et - 10, xt: et - 30 });

/** 一爆附近的吸熱／放熱，用來產生 RoR 先降後揚（flick）的形狀。 */
function reactionHeat(bean: number): number {
  if (bean >= 185 && bean < 195) return -0.04;
  if (bean >= 196 && bean < 206) return 0.06;
  return 0;
}

export function stepThermal(s: ThermalState, input: ThermalInputs, p: ThermalParams = DEFAULT_PARAMS): ThermalState {
  const dt = MODEL_STEP_MS / 1000;
  const target = p.ambient + (Math.min(100, Math.max(0, input.power)) / 100) * (p.maxEt - p.ambient);
  const withBeans = input.phase === 'beans';

  const dEt = (target - s.et) / p.etTauS - (withBeans ? p.loadPerS * (s.et - s.bean) : 0);
  const dBean = withBeans ? p.beanGainPerS * (s.et - s.bean) + reactionHeat(s.bean) : (p.ambient - s.bean) / 120;
  // 探棒同時接觸豆子與熱風，讀值略高於豆體
  const probeTarget = withBeans ? 0.85 * s.bean + 0.15 * s.et : s.et - 10;
  const dProbe = (probeTarget - s.probe) / (withBeans ? p.probeTauBeansS : p.probeTauEmptyS);
  const dXt = (0.8 * s.et + 0.2 * s.probe - 15 - s.xt) / p.xtTauS;

  return {
    et: s.et + dEt * dt,
    bean: s.bean + dBean * dt,
    probe: s.probe + dProbe * dt,
    xt: s.xt + dXt * dt,
  };
}

/** 模擬 MAX31855／MAX6675 的雜訊與 0.25 °C 解析度。 */
export function readSensor(value: number, random: () => number, noiseSd = 0.15): number {
  // Box–Muller
  const u = Math.max(random(), 1e-12);
  const v = random();
  const noise = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * noiseSd;
  return Math.round((value + noise) * 4) / 4;
}
