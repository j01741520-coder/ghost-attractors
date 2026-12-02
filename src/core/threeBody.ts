import type { DerivativeFn, State, SystemSpec } from './types';

/**
 * 三体状态向量（12 维）：
 *   [x1,y1, x2,y2, x3,y3, vx1,vy1, vx2,vy2, vx3,vy3]
 */
export const THREE_BODY_DIM = 12;

export type ThreeBodyParams = {
  readonly G: number;
  readonly m1: number;
  readonly m2: number;
  readonly m3: number;
};

/**
 * 三体引力方程（标准牛顿形式，两两求和，无软化项）：
 *   a_i = Σ_{j≠i} G·m_j·(r_j−r_i) / |r_j−r_i|³
 *
 * 已按补充指令二「裁定二」定版：不加 softening，保持阶段一实现不变。
 * spec 口径：软化项会改变物理本身；八字预设的验收标准（跑 100 个周期不散架、
 * 能量近似守恒）以无软化为准；混沌预设里星体甩飞是要看的效果，数值安全由安全阀兜底。
 * 此条已销项关闭。
 */
export const threeBodyDerivative: DerivativeFn<ThreeBodyParams> = (s, p) => {
  const masses = [p.m1, p.m2, p.m3];
  const ax = [0, 0, 0];
  const ay = [0, 0, 0];

  for (let i = 0; i < 3; i++) {
    const xi = s[2 * i];
    const yi = s[2 * i + 1];
    for (let j = 0; j < 3; j++) {
      if (i === j) continue;
      const dx = s[2 * j] - xi;
      const dy = s[2 * j + 1] - yi;
      const r2 = dx * dx + dy * dy;
      const r = Math.sqrt(r2);
      const inv = (p.G * masses[j]) / (r2 * r);
      ax[i] += inv * dx;
      ay[i] += inv * dy;
    }
  }

  return [
    s[6],
    s[7],
    s[8],
    s[9],
    s[10],
    s[11],
    ax[0],
    ay[0],
    ax[1],
    ay[1],
    ax[2],
    ay[2],
  ];
};

/**
 * 初始条件逐字按 spec 第 2.2 节（含小数位），即「稳定八字」预设。
 * 系统名不带预设名：三体有稳定八字 / 混沌崩解两个预设，当前预设另行显示。
 */
export const threeBody: SystemSpec<ThreeBodyParams> = {
  id: 'three-body',
  label: '三体 Three-Body',
  dt: 0.005,
  dimension: THREE_BODY_DIM,
  defaultParams: { G: 1, m1: 1, m2: 1, m3: 1 },
  defaultInitial: [
    -0.97000436, 0.24308753,
    0.97000436, -0.24308753,
    0, 0,
    0.4662036850, 0.4323657300,
    0.4662036850, 0.4323657300,
    -0.93240737, -0.86473146,
  ],
  derivative: threeBodyDerivative,
};

/** 轨道周期 T≈6.3259（spec 给定值，未改用更精确数值） */
export const FIGURE8_PERIOD = 6.3259;

/**
 * 十周期自检步数 12652（t=63.26）—— 已按补充指令三「裁定二」定版，保持。
 * spec 写 10 个周期 t≈63.259，而 10T/dt = 12651.8 必须取整；
 * 取最近的 12652 即本实现的做法。
 */
export const FIGURE8_TEN_PERIOD_STEPS = Math.round(
  (10 * FIGURE8_PERIOD) / threeBody.dt,
);

/**
 * 八字初值的扰动（混沌崩解初值的找法，2026-11-06 裁定）：位置不变，第三颗星速度 × k，
 * 多出来的动量 m3·(k·v3 − v3) 平均从另两颗星的速度里扣掉（各扣一半），总动量保持为零，系统不整体漂移。
 * 八字初值里 v1 = v2 = −v3/2，所以结果在数学上等于三颗星速度都乘 k。纯函数。
 */
export function boostedFigure8Initial(k: number): number[] {
  const s = [...threeBody.defaultInitial];
  const { m1, m2, m3 } = threeBody.defaultParams;
  const vx3 = s[10] * k;
  const vy3 = s[11] * k;
  const extraPx = m3 * (vx3 - s[10]);
  const extraPy = m3 * (vy3 - s[11]);
  s[10] = vx3;
  s[11] = vy3;
  s[6] -= extraPx / 2 / m1;
  s[7] -= extraPy / 2 / m1;
  s[8] -= extraPx / 2 / m2;
  s[9] -= extraPy / 2 / m2;
  return s;
}

/**
 * 混沌崩解：第三颗星速度倍数 1.40（2026-11-06 定）。
 * 找法：从 1.10 起按 0.05 一档往上加，每档用 boostedFigure8Initial 做动量补偿，取同时满足下面两条的最小一档：
 *   ① 精细积分（RK4 dt=1e-5 与自适应 DOPRI5 rtol=1e-12，两种结论一致）里，两两距离首次超过 3（散架时刻）
 *      就是一颗星的真逃逸：此后不再回落到 3 以内，离另两颗质心 30 时相对能量 > 0；且散架 t ≤ 300。
 *   ② 页面同款 RK4 dt=0.005 甩飞同一颗星，散架时刻与精细结果相差 ≤ 25%。
 * 1.10–1.35 都不满足：首次超过 3 都不是逃逸。1.10–1.30 随后回落到 3 以内；
 * 1.35 甩到 30 时相对能量仍为 −0.0045，仍是束缚的。
 *
 * 不找"先绕几圈 8 字再散架"的初值（2026-11-06 定）：扫描 1137 组（速度乘 0.90–1.40、方向转 ±45°，
 * 动量补偿同上）。8 字能撑过一圈的只有速度差 ≤2%、方向差 ≤1.5° 的 6 组，且 t ≤ 300 都不散架；
 * 其余不到半圈就偏离原 8 字曲线 0.1 以上。页面复现得了的真甩飞都是开局即散（t ≤ 1.72）；
 * 更晚的真甩飞之前都有两星距离 < 0.04 的交会，dt=0.005 复现不了。「八字变崩解」的反差靠切换预设呈现。
 */
export const BREAKUP_V3_FACTOR = 1.4;

/**
 * 「混沌崩解」预设初值 = boostedFigure8Initial(1.40)（2026-11-06 定），位置同八字，三颗星速度都是八字的 1.40 倍：
 *   r1 = (−0.97000436, 0.24308753)    v1 = (0.6526851589999999, 0.605312022)
 *   r2 = (0.97000436, −0.24308753)    v2 = (0.6526851589999999, 0.605312022)
 *   r3 = (0, 0)                        v3 = (−1.3053703179999998, −1.210624044)
 *   总动量 (0, 0)；总能量 E0 = −0.12279831065461133（八字为 −1.2871420）。
 * 验证：三种积分都是星 3 被甩飞。散架时刻（两两距离首次 > 3）：RK4 dt=1e-5 为 t=1.1710
 *   （DOPRI5 步长较粗，首次检测到在 t=1.1747，结论一致）；页面 dt=0.005 为第 235 步 t=1.1750，比精细结果晚 0.34%；
 *   页面散架前最大能量误差 2.6e-10。星 3 离另两颗质心 30 时（t≈29.1）相对速度 0.847、相对能量 +0.173，
 *   留下的两颗是束缚双星（能量 −0.295）。散架在 0.19 个八字周期处，8 字来不及成形。
 */
export const BREAKUP_INITIAL: State = boostedFigure8Initial(BREAKUP_V3_FACTOR);
