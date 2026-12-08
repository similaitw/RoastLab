import type { Fault } from './device';

/** CLI 預設故障情境（時間為批次經過毫秒）。 */
export const PRESET_FAULTS: Record<string, Fault> = {
  'bt-open': { kind: 'sensor', channel: 'bt', fault: 'open', from_ms: 180_000, to_ms: 240_000 },
  'xt-open': { kind: 'sensor', channel: 'xt', fault: 'open', from_ms: 180_000, to_ms: 240_000 },
  drop: { kind: 'transport_drop', from_ms: 120_000, to_ms: 150_000 },
  dup: { kind: 'duplicate', from_ms: 90_000, to_ms: 100_000 },
  reorder: { kind: 'reorder', from_ms: 100_000, to_ms: 110_000 },
  'sd-fail': { kind: 'storage_failure', from_ms: 300_000, to_ms: 310_000 },
};

/**
 * 解析 `--fault` 參數：`名稱` 使用預設時間區間；`名稱@起-迄` 以秒指定批次經過時間區間 [起, 迄)，
 * 例如 `bt-open@10-30`，方便測試在短時間內觸發故障。
 */
export function parseFaultSpec(spec: string): Fault {
  const [name = '', range] = spec.split('@', 2);
  const preset = PRESET_FAULTS[name];
  if (!preset) throw new Error(`未知故障 ${name}，可用：${Object.keys(PRESET_FAULTS).join('、')}`);
  if (range === undefined) return preset;
  const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(range);
  if (!m) throw new Error(`故障區間格式錯誤：${spec}（應為 名稱@起秒-迄秒）`);
  const from_ms = Math.round(Number(m[1]) * 1000);
  const to_ms = Math.round(Number(m[2]) * 1000);
  if (to_ms <= from_ms) throw new Error(`故障區間迄點需晚於起點：${spec}`);
  return { ...preset, from_ms, to_ms };
}
