import type { DerivativeFn, SystemSpec } from './types';

/* ------------------------------------------------------------------ *
 * 方程与默认参数逐字按 spec 第 2.1 节，不改、不约分、不换形式。
 * 每个 derivative 都是无副作用纯函数：只读 state 与 params。
 * ------------------------------------------------------------------ */

export type LorenzParams = {
  readonly sigma: number;
  readonly rho: number;
  readonly beta: number;
};
export type RosslerParams = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
};
export type ChenParams = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
};
export type AizawaParams = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
};

/** 洛伦兹：dx/dt = σ(y−x)，dy/dt = x(ρ−z)−y，dz/dt = xy−βz */
export const lorenzDerivative: DerivativeFn<LorenzParams> = (s, p) => [
  p.sigma * (s[1] - s[0]),
  s[0] * (p.rho - s[2]) - s[1],
  s[0] * s[1] - p.beta * s[2],
];

/** 罗斯勒：dx/dt = −y−z，dy/dt = x+ay，dz/dt = b+z(x−c) */
export const rosslerDerivative: DerivativeFn<RosslerParams> = (s, p) => [
  -s[1] - s[2],
  s[0] + p.a * s[1],
  p.b + s[2] * (s[0] - p.c),
];

/** 陈氏：dx/dt = a(y−x)，dy/dt = (c−a)x−xz+cy，dz/dt = xy−bz */
export const chenDerivative: DerivativeFn<ChenParams> = (s, p) => [
  p.a * (s[1] - s[0]),
  (p.c - p.a) * s[0] - s[0] * s[2] + p.c * s[1],
  s[0] * s[1] - p.b * s[2],
];

/**
 * 相泽：
 *   dx/dt = (z−b)x−dy
 *   dy/dt = dx+(z−b)y
 *   dz/dt = c+az−z³/3−(x²+y²)(1+ez)+f·z·x³
 */
export const aizawaDerivative: DerivativeFn<AizawaParams> = (s, p) => {
  const x = s[0];
  const y = s[1];
  const z = s[2];
  return [
    (z - p.b) * x - p.d * y,
    p.d * x + (z - p.b) * y,
    p.c +
      p.a * z -
      (z * z * z) / 3 -
      (x * x + y * y) * (1 + p.e * z) +
      p.f * z * x * x * x,
  ];
};

/**
 * 默认初始点已按补充指令二「裁定一」定版（Wait 已同步写入 spec）：
 *   洛伦兹 (1, 1, 1)、罗斯勒 (1, 1, 1)、陈氏 (1, 1, 1)、相泽 (0.1, 0, 0)
 * 与阶段一实现完全一致，无需改动代码。此条已销项关闭。
 */
export const lorenz: SystemSpec<LorenzParams> = {
  id: 'lorenz',
  label: '洛伦兹 Lorenz',
  dt: 0.005,
  dimension: 3,
  defaultParams: { sigma: 10, rho: 28, beta: 8 / 3 },
  defaultInitial: [1, 1, 1],
  derivative: lorenzDerivative,
};

export const rossler: SystemSpec<RosslerParams> = {
  id: 'rossler',
  label: '罗斯勒 Rössler',
  dt: 0.01,
  dimension: 3,
  defaultParams: { a: 0.2, b: 0.2, c: 5.7 },
  defaultInitial: [1, 1, 1],
  derivative: rosslerDerivative,
};

export const chen: SystemSpec<ChenParams> = {
  id: 'chen',
  label: '陈氏 Chen',
  dt: 0.005,
  dimension: 3,
  defaultParams: { a: 35, b: 3, c: 28 },
  defaultInitial: [1, 1, 1],
  derivative: chenDerivative,
};

export const aizawa: SystemSpec<AizawaParams> = {
  id: 'aizawa',
  label: '相泽 Aizawa',
  dt: 0.01,
  dimension: 3,
  defaultParams: { a: 0.95, b: 0.7, c: 0.6, d: 3.5, e: 0.25, f: 0.1 },
  defaultInitial: [0.1, 0, 0],
  derivative: aizawaDerivative,
};
