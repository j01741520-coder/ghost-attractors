/**
 * 公式卡片内容表：纯数据，按系统 id 登记。结构统一三段：公式 / 人话 / 参数说明（spec 第 4.2 节）。
 *
 * 方程字符串逐字取自 spec：四个吸引子取第 2.1 节「吸引子库」，三体取第 2.2 节「引力方程定版」。
 * 人话一律逐字照录，不得改措辞：
 *   - 洛伦兹、三体中文：spec 第 2.1 节「公式卡片」人话示例；
 *   - 其余八句（三个吸引子中英文 + 洛伦兹、三体英文）：2026-11-06 裁定定稿。
 * 参数说明段按现状定版（2026-11-06 裁定）：只列默认值与滑杆范围，不补逐参数解释。
 * 文案缺失时（null）界面显示「待补」占位，不由生成代码代写。
 */

/** 一条方程：左边是 d(var)/dt 或一段表达式，右边是 spec 原文 */
export interface CardEquation {
  readonly lhs: { readonly derivativeOf: string } | { readonly expr: string };
  readonly rhs: string;
}

export interface CardParam {
  /** 参数键，须与该系统 defaultParams 的键一致 */
  readonly key: string;
  /** 符号，用 spec 写法（如 σ、m_1） */
  readonly symbol: string;
  /** 默认值按分数显示（如 β = 8/3），须与数值相等 */
  readonly fraction?: readonly [number, number];
}

export interface CardContent {
  readonly equations: readonly CardEquation[];
  readonly plain: { readonly zh: string | null; readonly en: string | null };
  readonly params: readonly CardParam[];
}

const dt = (v: string, rhs: string): CardEquation => ({ lhs: { derivativeOf: v }, rhs });

export const CARD_CONTENT: Readonly<Record<string, CardContent>> = {
  lorenz: {
    equations: [dt('x', 'σ(y−x)'), dt('y', 'x(ρ−z)−y'), dt('z', 'xy−βz')],
    plain: {
      zh: '天气预报为什么总报不准？源头就是这只蝴蝶——初始条件差一根头发，轨迹最后天各一方。',
      en: "Why is weather so hard to predict? Blame this butterfly — start a hair's breadth apart, and the paths end up worlds away.",
    },
    params: [
      { key: 'sigma', symbol: 'σ' },
      { key: 'rho', symbol: 'ρ' },
      { key: 'beta', symbol: 'β', fraction: [8, 3] },
    ],
  },
  rossler: {
    equations: [dt('x', '−y−z'), dt('y', 'x+ay'), dt('z', 'b+z(x−c)')],
    plain: {
      zh: '一圈一圈慢慢盘旋，攒够了劲，突然弹起来一下，再落回去重新盘。',
      en: 'Round and round it spirals, slowly winding up — then pops up once, settles back, and starts winding again.',
    },
    params: [
      { key: 'a', symbol: 'a' },
      { key: 'b', symbol: 'b' },
      { key: 'c', symbol: 'c' },
    ],
  },
  chen: {
    equations: [dt('x', 'a(y−x)'), dt('y', '(c−a)x−xz+cy'), dt('z', 'xy−bz')],
    plain: {
      zh: '和洛伦兹是亲戚，脾气更拧：两个漩涡互相抢人，轨迹在中间拧来拧去。',
      en: 'A cousin of Lorenz with a fiercer twist: two vortices keep stealing the trajectory from each other.',
    },
    params: [
      { key: 'a', symbol: 'a' },
      { key: 'b', symbol: 'b' },
      { key: 'c', symbol: 'c' },
    ],
  },
  aizawa: {
    equations: [
      dt('x', '(z−b)x−dy'),
      dt('y', 'dx+(z−b)y'),
      dt('z', 'c+az−z³/3−(x²+y²)(1+ez)+f·z·x³'),
    ],
    plain: {
      zh: '轨迹贴着一个看不见的球面编花环，绕来绕去，永远织不完。',
      en: 'The path weaves a garland on an invisible sphere, looping forever without ever finishing the pattern.',
    },
    params: [
      { key: 'a', symbol: 'a' },
      { key: 'b', symbol: 'b' },
      { key: 'c', symbol: 'c' },
      { key: 'd', symbol: 'd' },
      { key: 'e', symbol: 'e' },
      { key: 'f', symbol: 'f' },
    ],
  },
  'three-body': {
    equations: [{ lhs: { expr: 'a_i' }, rhs: 'Σ_j G·m_j·(r_j − r_i)/|r_j − r_i|³' }],
    plain: {
      zh: '三颗星星互相拉扯，没有公式能算出它们的未来，只能一步步模拟着看。',
      en: 'Three stars pulling on each other — no formula can tell their future, so we simulate it step by step and watch.',
    },
    params: [
      { key: 'G', symbol: 'G' },
      { key: 'm1', symbol: 'm_1' },
      { key: 'm2', symbol: 'm_2' },
      { key: 'm3', symbol: 'm_3' },
    ],
  },
};
