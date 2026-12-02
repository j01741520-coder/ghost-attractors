import type { SystemEntry } from '../registry';

/**
 * 底部实时读数（幽灵皮肤 v2，按参考图）：系统名 · 当前参数 · RK4 dt · 推进速率 · 已积分步数。
 * 参数有滑杆的按滑杆小数位，其余最多 4 位有效数字。推进速率是 2026-11-06 加时间流速后补上的。
 */
export function formatReadout(
  entry: SystemEntry,
  params: Readonly<Record<string, number>>,
  steps: number,
  stepsPerSecond: number,
  /** 推进速率后面的说明（双生开场快进时是「快进 fast-forward」）；不填就没有 */
  rateNote?: string,
): string {
  const values = Object.entries(params).map(([key, value]) => {
    const slider = entry.sliders.find((s) => s.key === key);
    const text = slider ? value.toFixed(slider.decimals) : String(Number(value.toPrecision(4)));
    return `${slider?.symbol ?? key} = ${text}`;
  });
  return [
    entry.label,
    ...values,
    `RK4 dt = ${entry.dt}`,
    `${Math.round(stepsPerSecond)} 步/秒 steps/s${rateNote ? ` · ${rateNote}` : ''}`,
    `第 ${steps.toLocaleString('en-US')} 步 step`,
  ].join(' · ');
}
