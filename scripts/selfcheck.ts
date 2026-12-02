/**
 * 数值自检（Node 可跑：npm run check）
 *
 * 1. 对四个混沌系统 + 三体预设用默认参数积分一段，输出轨迹范围；
 * 2. 验证三个已知行为：洛伦兹 ρ=10 收敛、ρ=28 有界且不收敛、三体 figure-8 十周期不散架。
 *
 * 全部使用与页面同一份数学核心（rk4Step + spec 方程），固定 dt。
 * 任一条不过即抛错退出，禁止继续做页面。
 */
import { rk4Step } from '../src/core/integrator';
import { lorenz, rossler, chen, aizawa } from '../src/core/systems';
import {
  threeBody,
  FIGURE8_PERIOD,
  FIGURE8_TEN_PERIOD_STEPS,
} from '../src/core/threeBody';
import { isStateSafe } from '../src/core/safety';
import type { Params, State, SystemSpec } from '../src/core/types';

const TAIL = 200;
const MAIN_STEPS = 20000;

interface Measurement {
  mins: number[];
  maxs: number[];
  tail: number[][];
  final: number[];
  unsafe: boolean;
  stepsDone: number;
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(6) : String(n);
}

function measure<P extends Params>(
  spec: SystemSpec<P>,
  params: P,
  initial: State,
  steps: number,
): Measurement {
  const mins = new Array<number>(spec.dimension).fill(Infinity);
  const maxs = new Array<number>(spec.dimension).fill(-Infinity);
  const tail: number[][] = [];
  let state: number[] = [...initial];
  let unsafe = false;
  let stepsDone = 0;

  for (let step = 1; step <= steps; step++) {
    state = rk4Step(spec.derivative, state, params, spec.dt);
    stepsDone = step;
    if (!isStateSafe(state)) {
      unsafe = true;
      break;
    }
    for (let i = 0; i < spec.dimension; i++) {
      if (state[i] < mins[i]) mins[i] = state[i];
      if (state[i] > maxs[i]) maxs[i] = state[i];
    }
    tail.push(state.slice());
    if (tail.length > TAIL) tail.shift();
  }
  return { mins, maxs, tail, final: state, unsafe, stepsDone };
}

/** 末段相邻两步的最大坐标变化量（判断是否收敛） */
function maxTailDelta(tail: number[][]): number {
  let m = 0;
  for (let k = 1; k < tail.length; k++) {
    for (let i = 0; i < tail[k].length; i++) {
      m = Math.max(m, Math.abs(tail[k][i] - tail[k - 1][i]));
    }
  }
  return m;
}

/** 末段某坐标的极差（判断是否仍在运动） */
function tailRange(tail: number[][], dim: number): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of tail) {
    lo = Math.min(lo, s[dim]);
    hi = Math.max(hi, s[dim]);
  }
  return hi - lo;
}

function printRanges<P extends Params>(
  spec: SystemSpec<P>,
  m: Measurement,
  axes: readonly string[],
  dims: number,
): void {
  console.log(
    `  ${spec.label.padEnd(18)} dt=${spec.dt}  steps=${m.stepsDone}  t=${fmt(m.stepsDone * spec.dt)}`,
  );
  let line = '    ';
  for (let i = 0; i < dims; i++) {
    line += `${axes[i]} ∈ [${fmt(m.mins[i])}, ${fmt(m.maxs[i])}]   `;
  }
  console.log(line);
  if (m.unsafe) console.log('    !! 触发安全阀（NaN 或 |坐标| > 1e4）');
}

const results: { name: string; pass: boolean; detail: string }[] = [];

console.log('=== Ghost Attractors 阶段一 · 数值自检（RK4 / 固定 dt） ===\n');
console.log('[1/4] 四个混沌系统 · 默认参数轨迹范围');
console.log('------------------------------------------------------------');

const lorenz28 = measure(lorenz, lorenz.defaultParams, lorenz.defaultInitial, MAIN_STEPS);
printRanges(lorenz, lorenz28, ['x', 'y', 'z'], 3);

const rosslerRun = measure(rossler, rossler.defaultParams, rossler.defaultInitial, MAIN_STEPS);
printRanges(rossler, rosslerRun, ['x', 'y', 'z'], 3);

const chenRun = measure(chen, chen.defaultParams, chen.defaultInitial, MAIN_STEPS);
printRanges(chen, chenRun, ['x', 'y', 'z'], 3);

const aizawaRun = measure(aizawa, aizawa.defaultParams, aizawa.defaultInitial, MAIN_STEPS);
printRanges(aizawa, aizawaRun, ['x', 'y', 'z'], 3);

console.log('\n[2/4] 三体 figure-8 · 10 个周期轨迹范围');
console.log('------------------------------------------------------------');
console.log(
  `  T≈${FIGURE8_PERIOD}  10T=${fmt(10 * FIGURE8_PERIOD)}  steps=${FIGURE8_TEN_PERIOD_STEPS}  t=${fmt(
    FIGURE8_TEN_PERIOD_STEPS * threeBody.dt,
  )}`,
);

const masses = [threeBody.defaultParams.m1, threeBody.defaultParams.m2, threeBody.defaultParams.m3];
const pair = (s: State, i: number, j: number): number =>
  Math.hypot(s[2 * i] - s[2 * j], s[2 * i + 1] - s[2 * j + 1]);
const pairDistances = (s: State): [number, number, number] => [
  pair(s, 0, 1),
  pair(s, 0, 2),
  pair(s, 1, 2),
];
const energy = (s: State): number => {
  let kin = 0;
  for (let i = 0; i < 3; i++) {
    kin += 0.5 * masses[i] * (s[6 + 2 * i] ** 2 + s[7 + 2 * i] ** 2);
  }
  const d = pairDistances(s);
  const pot = -threeBody.defaultParams.G * (
    (masses[0] * masses[1]) / d[0] +
    (masses[0] * masses[2]) / d[1] +
    (masses[1] * masses[2]) / d[2]
  );
  return kin + pot;
};

const tb0 = threeBody.defaultInitial;
const d0 = pairDistances(tb0);
const e0 = energy(tb0);
let tbState: number[] = [...tb0];
let tbUnsafe = false;
let maxPairDistance = 0;
const tbMins = new Array<number>(6).fill(Infinity);
const tbMaxs = new Array<number>(6).fill(-Infinity);

for (let step = 1; step <= FIGURE8_TEN_PERIOD_STEPS; step++) {
  tbState = rk4Step(threeBody.derivative, tbState, threeBody.defaultParams, threeBody.dt);
  if (!isStateSafe(tbState)) {
    tbUnsafe = true;
    break;
  }
  for (let i = 0; i < 6; i++) {
    tbMins[i] = Math.min(tbMins[i], tbState[i]);
    tbMaxs[i] = Math.max(tbMaxs[i], tbState[i]);
  }
  for (const d of pairDistances(tbState)) {
    maxPairDistance = Math.max(maxPairDistance, d);
  }
}

console.log(
  `    位置坐标整体范围 ∈ [${fmt(Math.min(...tbMins))}, ${fmt(Math.max(...tbMaxs))}]`,
);
console.log(`    初始两两距离 = [${d0.map(fmt).join(', ')}]`);
console.log(`    末态两两距离 = [${pairDistances(tbState).map(fmt).join(', ')}]`);
console.log(`    全过程最大两两距离 = ${fmt(maxPairDistance)}`);

console.log('\n[3/4] 三个已知行为');
console.log('------------------------------------------------------------');

// 行为 1：洛伦兹 ρ=10 应收敛到定点附近（末段坐标变化趋近 0）
const rho10 = { sigma: 10, rho: 10, beta: 8 / 3 };
const m10 = measure(lorenz, rho10, lorenz.defaultInitial, MAIN_STEPS);
const delta10 = maxTailDelta(m10.tail);
const fixedZ = rho10.rho - 1; // 9
const fixedXY = Math.sqrt(rho10.beta * (rho10.rho - 1)); // sqrt(24)
const check1 = !m10.unsafe && delta10 < 1e-6 && Math.abs(m10.final[2] - fixedZ) < 1e-3;
results.push({
  name: '① 洛伦兹 ρ=10 收敛到定点',
  pass: check1,
  detail: `末段相邻步最大坐标变化=${delta10.toExponential(3)}；末态=(${fmt(m10.final[0])}, ${fmt(
    m10.final[1],
  )}, ${fmt(m10.final[2])})；理论定点=(±${fmt(fixedXY)}, ±${fmt(fixedXY)}, ${fmt(fixedZ)})`,
});

// 行为 2：洛伦兹 ρ=28 有界（|x|<30、|z|<55）且不收敛
const maxAbsX = Math.max(Math.abs(lorenz28.mins[0]), Math.abs(lorenz28.maxs[0]));
const maxAbsZ = Math.max(Math.abs(lorenz28.mins[2]), Math.abs(lorenz28.maxs[2]));
const delta28 = maxTailDelta(lorenz28.tail);
const range28 = tailRange(lorenz28.tail, 0);
const check2 =
  !lorenz28.unsafe &&
  maxAbsX < 30 &&
  maxAbsZ < 55 &&
  delta28 > 1e-3 &&
  range28 > 1;
results.push({
  name: '② 洛伦兹 ρ=28 有界且不收敛',
  pass: check2,
  detail: `max|x|=${fmt(maxAbsX)} (<30)、max|z|=${fmt(maxAbsZ)} (<55)；末段最大步变化=${fmt(
    delta28,
  )}、末段 x 极差=${fmt(range28)}`,
});

// 行为 3：三体 figure-8 十周期后相对构型回到初始、不散架
const d1 = pairDistances(tbState);
const positionDeviation = Math.max(
  ...[0, 1, 2].map((i) =>
    Math.hypot(tbState[2 * i] - tb0[2 * i], tbState[2 * i + 1] - tb0[2 * i + 1]),
  ),
);
const distanceDeviation = Math.max(...d1.map((v, k) => Math.abs(v - d0[k])));
const e1 = energy(tbState);
const energyDrift = Math.abs(e1 - e0);
const check3 =
  !tbUnsafe &&
  positionDeviation < 0.05 &&
  distanceDeviation < 0.05 &&
  maxPairDistance < 3 &&
  energyDrift < 1e-2;
results.push({
  name: '③ 三体 figure-8 十周期不散架',
  pass: check3,
  detail: `末态与初始最大位置偏差=${fmt(positionDeviation)}；两两距离最大偏差=${fmt(
    distanceDeviation,
  )}；能量漂移=${energyDrift.toExponential(3)} (E0=${fmt(e0)}, E1=${fmt(e1)})`,
});

console.log('\n[4/4] 结论');
console.log('------------------------------------------------------------');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`);
  console.log(`      ${r.detail}`);
}

const allPass = results.every((r) => r.pass);
console.log(`\n总计：${results.filter((r) => r.pass).length}/${results.length} 通过`);

if (!allPass) {
  const failed = results.filter((r) => !r.pass).map((r) => r.name).join('、');
  throw new Error(`数值自检未通过：${failed}；按纪律停止，先修数学层。`);
}
console.log('三条全部通过，允许进入最小 3D 页面。');
