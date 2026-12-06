import type { EventName, MilestoneEvent, RoastState, SensorFault, SettingEvent } from '@roastlab/protocol';

export const STATE_LABEL: Record<RoastState, string> = {
  IDLE: '待機',
  PREHEAT: '預熱監測',
  ROASTING: '烘焙中',
  COOLING: '冷卻',
  DONE: '完成',
};

export const FAULT_LABEL: Record<SensorFault, string> = {
  open: '斷偶',
  short_gnd: '短路',
  short_vcc: '短路',
  no_response: '無回應',
  out_of_range: '超出範圍',
};

export const EVENT_LABEL: Record<EventName, string> = {
  CHARGE: '入豆',
  TP: '回溫點',
  DRY_END: '轉黃',
  FC_START: '一爆',
  FC_END: '一爆結束',
  SC_START: '二爆',
  SC_END: '二爆結束',
  DROP: '下豆',
  COOL_END: '冷卻完成',
  POWER: '火力',
  AIRFLOW: '風門',
  RPM: '轉速',
};

/** 烘焙中可標記的事件（依時間順序）；下豆另外放大顯示。 */
export const ROAST_EVENTS: readonly MilestoneEvent[] = ['TP', 'DRY_END', 'FC_START', 'FC_END', 'SC_START', 'SC_END'];

/** 鍵盤快捷鍵（筆電操作）；輸入框聚焦時不作用。 */
export const EVENT_KEYS: Partial<Record<MilestoneEvent, string>> = {
  CHARGE: 'C',
  TP: '1',
  DRY_END: '2',
  FC_START: '3',
  FC_END: '4',
  SC_START: '5',
  SC_END: '6',
  DROP: 'D',
  COOL_END: 'E',
};

export interface SettingDef {
  event: SettingEvent;
  label: string;
  unit: string;
  step: number;
  min: number;
  /** 未知機型的風門、轉速不設上限。 */
  max: number | null;
}

export const SETTINGS: readonly SettingDef[] = [
  { event: 'POWER', label: '火力', unit: '%', step: 5, min: 0, max: 100 },
  { event: 'AIRFLOW', label: '風門', unit: '', step: 1, min: 0, max: null },
  { event: 'RPM', label: '轉速', unit: 'rpm', step: 5, min: 0, max: null },
];
