import type { State } from './types';

/**
 * 安全阀阈值 1e4 —— 已按补充指令三「裁定一」定版，Wait 已补写进 spec。
 * 口径：spec 只写「坐标绝对值超阈值」未给数字，1e4 来自原开工指令并沿用；
 * 它远高于四个系统的正常坐标量级、又能及早抓住发散，
 * 且补测中已实测触发并自动恢复（resets=1、页面不崩、无异常）。
 */
export const SAFETY_ABS_LIMIT = 1e4;

/** 单步结果是否安全：所有分量有限且 |分量| <= 阈值。纯函数。 */
export function isStateSafe(state: State, limit: number = SAFETY_ABS_LIMIT): boolean {
  for (let i = 0; i < state.length; i++) {
    const v = state[i];
    if (!Number.isFinite(v) || Math.abs(v) > limit) return false;
  }
  return true;
}
