import type { DerivativeFn, Params, State } from './types';

/**
 * 四阶 Runge–Kutta，固定步长（禁止欧拉法）。
 * 纯函数：不修改 state / params，返回全新的状态向量。
 *
 *   k1 = f(y_n)
 *   k2 = f(y_n + dt/2 · k1)
 *   k3 = f(y_n + dt/2 · k2)
 *   k4 = f(y_n + dt   · k3)
 *   y_{n+1} = y_n + dt/6 · (k1 + 2k2 + 2k3 + k4)
 */
export function rk4Step<P extends Params>(
  derivative: DerivativeFn<P>,
  state: State,
  params: P,
  dt: number,
): number[] {
  const n = state.length;
  const k1 = derivative(state, params);

  const s2 = new Array<number>(n);
  for (let i = 0; i < n; i++) s2[i] = state[i] + 0.5 * dt * k1[i];
  const k2 = derivative(s2, params);

  const s3 = new Array<number>(n);
  for (let i = 0; i < n; i++) s3[i] = state[i] + 0.5 * dt * k2[i];
  const k3 = derivative(s3, params);

  const s4 = new Array<number>(n);
  for (let i = 0; i < n; i++) s4[i] = state[i] + dt * k3[i];
  const k4 = derivative(s4, params);

  const next = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    next[i] =
      state[i] + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
  }
  return next;
}

/**
 * 以固定 dt 连续推进 steps 步，返回末状态。
 * onStep 只用于自检脚本采集统计量，不参与积分本身。
 */
export function integrate<P extends Params>(
  derivative: DerivativeFn<P>,
  initial: State,
  params: P,
  dt: number,
  steps: number,
  onStep?: (state: State, step: number) => void,
): number[] {
  let state: number[] = [...initial];
  for (let step = 1; step <= steps; step++) {
    state = rk4Step(derivative, state, params, dt);
    onStep?.(state, step);
  }
  return state;
}
