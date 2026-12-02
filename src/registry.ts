import { rk4Step } from './core/integrator';
import { lorenz, rossler, chen, aizawa, type LorenzParams } from './core/systems';
import { threeBody, BREAKUP_INITIAL } from './core/threeBody';
import type { Params, State, SystemSpec } from './core/types';
import { CHEN_VIEW, LORENZ_VIEW, ROSSLER_VIEW, type SkinId } from './skin/theme';

/* ------------------------------------------------------------------ *
 * 系统登记表：可切换的五个系统，各自的场景映射、相机位姿与画法。
 *
 * 轴映射按 spec 第 4.2 节定版：数学 (x, y, z) → Three (x, z, y)，先减中心再缩放。
 *
 * 中心 / 缩放 / 相机距离 / 仰角按 spec 第 4.2 节「全系统登记表」（2026-11-06 定版）写死，
 * 须与 spec 逐项一致，不许临场改。唯一例外：洛伦兹的默认视角随万圣节皮肤样板返修改用
 * skin/theme.ts 的 LORENZ_VIEW（2026-11-06 用户裁定，spec 尚未同步），登记表原值仍保留在它的 defineEntry 里。统一规则：
 *   - center：包围盒中心；有 (x,y)→(−x,−y) 对称性的系统（陈氏、三体）x、y 取 0。
 *   - scale：使轨迹包围球半径换算到场景后 ≈10.1，与洛伦兹齐平。
 *   - distance：在 16:9、FOV 52° 下，使画面最大占比 ≈0.55，与洛伦兹在距离 26 时齐平。
 *
 * 画法按 spec 第 4.2 节「三体画法定版」（2026-11-06 追加裁定）：
 *   三体不设开场补画、轨迹自零实时生长，三颗星各配发光位置标记点（同色同款）；
 *   三体同时取消预热（2026-11-06 裁定）：从所选预设的初值直接出发。
 *   其余四个系统照旧预热 6000 步 + 开场补画 6000 步、无标记点。
 *
 * 三体两个初值预设按 spec 第 2.2 节：稳定八字 / 混沌崩解（2026-11-06 裁定），
 * 只换初值与是否离屏自动重开，映射、相机、画法共用上面的三体登记。
 * 离屏自动重开（2026-11-06 裁定，同日改为只给混沌崩解）：三颗星的标记点全部离开画面持续 2 秒，
 * 回到该预设 t=0；稳定八字不开，那里的星体不会自己离开画面，触发只会来自缩放、平移。安全阀仍作兜底。
 * ------------------------------------------------------------------ */

export type Vec3 = readonly [number, number, number];

/** 数学坐标 → 场景坐标的映射参数 */
export interface SceneMapping {
  /** 数学坐标系下的中心点，先减去它再缩放 */
  readonly center: Vec3;
  readonly scale: number;
}

/** 相机位姿：以场景原点为目标点的球坐标 */
export interface CameraPose {
  readonly distance: number;
  /** 仰角（度）：0 = 水平平视，90 = 正上方俯视 */
  readonly elevationDeg: number;
  /** 方位角（度）：0 = 相机位于 Three +Z 一侧（即数学 +y 一侧） */
  readonly azimuthDeg: number;
}

/** 从状态向量中取出一条轨迹当前点的数学坐标 */
export type TrackFn = (state: State) => Vec3;

/** 参数滑杆登记：参数键、显示符号、范围、步长、显示小数位 */
export interface ParamSlider {
  readonly key: string;
  readonly symbol: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
}

/** 登记时用的滑杆类型：参数键必须是该系统参数对象里真实存在的键 */
type SliderSpec<P extends Params> = Omit<ParamSlider, 'key'> & { readonly key: keyof P & string };

/** 一个可切换系统：积分所需信息与渲染登记值，参数类型已在闭包内收口 */
export interface SystemEntry {
  readonly id: string;
  readonly label: string;
  /** 一行纯文本公式（海报水印用），按 spec 第 2.1 / 2.2 节 */
  readonly formula: string;
  readonly dt: number;
  readonly initial: State;
  readonly defaultParams: Params;
  /** 可实时调节的参数滑杆；空数组表示该系统暂无滑杆 */
  readonly sliders: readonly ParamSlider[];
  /** 用给定参数、固定 dt 做一步 RK4；params 未给出的键取登记的默认值 */
  readonly step: (state: State, params: Params) => number[];
  /** 每条轨迹一个取点函数：混沌系统 1 条，三体 3 条 */
  readonly tracks: readonly TrackFn[];
  readonly mapping: SceneMapping;
  readonly camera: CameraPose;
  readonly drawing: DrawingRules;
  /** 双生轨迹登记；null 表示该系统不提供双生模式 */
  readonly twin: TwinSpec | null;
  /** 初值预设，按面板顺序；第 1 个为默认，与 initial 逐项相同。空数组表示该系统不提供预设切换 */
  readonly presets: readonly InitialPreset[];
  /**
   * 皮肤（只管视觉）：'haunted' = 万圣节幽灵皮肤（近黑紫底、雾、余烬、边角装饰、辉光轨迹），'plain' = 原样。
   * 2026-11-06 第一版样板只给洛伦兹，样板验收后（haunted-rollout）铺到其余四个系统；常量见 skin/theme.ts。
   */
  readonly skin: SkinId;
}

/** 初值预设：换初值并登记是否离屏自动重开；dt、参数、映射、相机、画法都沿用所属系统的登记 */
export interface InitialPreset {
  readonly id: string;
  /** 按钮文案（中英） */
  readonly label: string;
  readonly initial: State;
  /** 是否在全部标记点（各轨迹当前点）离开画面持续 2 秒后，自动回到本预设 t=0 重开 */
  readonly offscreenRestart: boolean;
}

/** 双生轨迹（Twin Trails）登记 */
export interface TwinSpec {
  /** 第二条轨迹的初值偏移，长度与状态向量一致 */
  readonly offset: State;
  /** 分歧阈值：两轨迹间距首次超过此值时定格模拟时间 */
  readonly divergenceThreshold: number;
  /** 双生模式每条轨迹的容量 */
  readonly capacityPerTrail: number;
}

/** 画法登记 */
export interface DrawingRules {
  /** 是否先预热 6000 步（只积分、不入画）；false 时从登记的默认初值直接起步 */
  readonly prewarm: boolean;
  /** 是否开场补画 6000 步；false 时轨迹自零实时生长 */
  readonly openingTrail: boolean;
  /** 是否给每条轨迹的当前位置配发光标记点（同色同款） */
  readonly bodyMarkers: boolean;
}

/** 四个混沌系统的画法：预热 + 开场补画、无标记点 */
const ATTRACTOR_DRAWING: DrawingRules = { prewarm: true, openingTrail: true, bodyMarkers: false };
/** 三体的画法：不预热、不补画，从所选预设初值出发、轨迹自零实时生长，三颗星各配标记点 */
const THREE_BODY_DRAWING: DrawingRules = { prewarm: false, openingTrail: false, bodyMarkers: true };

/**
 * 三体初值预设（spec 第 2.2 节「两个一键预设形成反差」），两者画法相同：不预热、不补画、带标记点。
 *   稳定八字：spec 经典 figure-8 初值；不离屏自动重开。
 *   混沌崩解：八字初值，第三颗星速度 × 1.40 并做动量补偿（等价于三颗星速度都 × 1.40），
 *     星 3 在 t≈1.17 真被甩飞（取值与验证见 core/threeBody.ts，2026-11-06 定）。相机不跟随；离屏自动重开。
 */
const THREE_BODY_PRESETS: readonly InitialPreset[] = [
  {
    id: 'figure-8',
    label: '稳定八字 Figure-8',
    initial: threeBody.defaultInitial,
    offscreenRestart: false,
  },
  {
    id: 'breakup',
    label: '混沌崩解 Breakup',
    initial: BREAKUP_INITIAL,
    offscreenRestart: true,
  },
];

/**
 * 洛伦兹参数滑杆。
 *   ρ ∈ [0, 60]：spec 第 4.2 节登记的安全范围。
 *   σ ∈ [0, 20]、β ∈ [0, 5]：定版（2026-11-06 裁定），约为默认值的两倍取整。
 *   三者在此范围内任意组合、任意来回拖动，均已扫描验证不触发安全阀。
 *   步长 σ、ρ 0.1，β 0.01；默认 β = 8/3 不在步长网格上，用户拖动 β 之前积分保持精确的 8/3。
 */
const LORENZ_SLIDERS: readonly SliderSpec<LorenzParams>[] = [
  { key: 'sigma', symbol: 'σ', min: 0, max: 20, step: 0.1, decimals: 1 },
  { key: 'rho', symbol: 'ρ', min: 0, max: 60, step: 0.1, decimals: 1 },
  { key: 'beta', symbol: 'β', min: 0, max: 5, step: 0.01, decimals: 3 },
];

/**
 * 洛伦兹双生轨迹：同一初值开两条，第二条 x + 0.001，其余完全相同（spec 第 2.2 节）；
 * 仅在默认参数下运行；间距首次超过 1 时定格模拟时间；每条 15,000 点（spec 第 3 节）。
 */
const LORENZ_TWIN: TwinSpec = {
  offset: [0.001, 0, 0],
  divergenceThreshold: 1,
  capacityPerTrail: 15000,
};

function defineEntry<P extends Params>(
  system: SystemSpec<P>,
  formula: string,
  tracks: readonly TrackFn[],
  mapping: SceneMapping,
  camera: CameraPose,
  drawing: DrawingRules,
  sliders: readonly SliderSpec<P>[] = [],
  twin: TwinSpec | null = null,
  presets: readonly InitialPreset[] = [],
): SystemEntry {
  for (const s of sliders) {
    const v: number = system.defaultParams[s.key];
    if (!(v >= s.min && v <= s.max)) {
      throw new Error(`${system.label}：默认 ${s.key}=${v} 不在滑杆范围 [${s.min}, ${s.max}] 内`);
    }
  }
  if (twin && twin.offset.length !== system.defaultInitial.length) {
    throw new Error(`${system.label}：双生偏移维数 ${twin.offset.length} 与状态维数不符`);
  }
  if (new Set(presets.map((p) => p.id)).size !== presets.length) {
    throw new Error(`${system.label}：预设 id 重复`);
  }
  for (const p of presets) {
    if (p.initial.length !== system.defaultInitial.length) {
      throw new Error(`${system.label}：预设「${p.id}」初值维数 ${p.initial.length} 与状态维数不符`);
    }
  }
  if (presets.length > 0 && presets[0].initial.some((v, i) => v !== system.defaultInitial[i])) {
    throw new Error(`${system.label}：第 1 个预设「${presets[0].id}」须与登记默认初值逐项相同`);
  }
  return {
    id: system.id,
    label: system.label,
    formula,
    dt: system.dt,
    initial: system.defaultInitial,
    defaultParams: system.defaultParams,
    sliders,
    step: (state, params) =>
      rk4Step(system.derivative, state, { ...system.defaultParams, ...params }, system.dt),
    tracks,
    mapping,
    camera,
    drawing,
    twin,
    presets,
    skin: 'plain',
  };
}

/** 三维混沌系统：状态前三维就是 (x, y, z) */
const xyzTrack: TrackFn = (s) => [s[0], s[1], s[2]];

/**
 * 三体的场景映射（登记表原值，下面 SYSTEM_ENTRIES 里用的就是它）。单独导出给皮肤用：三体的鬼火要把轨迹点换回数学单位，
 * 判断被甩出去的那颗星还回不回得来（skin/hauntedSkin.ts，haunted-rollout 第 8 步）。
 */
export const THREE_BODY_MAPPING: SceneMapping = { center: [0, 0, 0], scale: 9.3 };

/** 三体第 k 颗星：平面坐标 (x_k, y_k)，数学 z 取 0 */
const bodyTrack =
  (k: number): TrackFn =>
  (s) => [s[2 * k], s[2 * k + 1], 0];

/** 数学 (x, y, z) → Three (x, z, y)：先减中心再缩放 */
export function toScene(mapping: SceneMapping, p: Vec3): Vec3 {
  const { center: c, scale: s } = mapping;
  return [(p[0] - c[0]) * s, (p[2] - c[2]) * s, (p[1] - c[1]) * s];
}

/**
 * 铺皮肤（2026-11-06，haunted-rollout，用户同意）：把条目登记为幽灵皮肤。映射、视角、画法仍是 spec 登记表原值，
 * 每个系统的默认推进速率与笔头见 skin/theme.ts 的 SYSTEM_SKIN。
 */
const haunted = (entry: SystemEntry): SystemEntry => ({ ...entry, skin: 'haunted' });

export const SYSTEM_ENTRIES: readonly SystemEntry[] = [
  {
    ...defineEntry(
      lorenz,
      'dx/dt = σ(y − x),  dy/dt = x(ρ − z) − y,  dz/dt = xy − βz',
      [xyzTrack],
      { center: [0, 0, 25], scale: 0.32 },
      { distance: 26, elevationDeg: 0, azimuthDeg: 0 },
      ATTRACTOR_DRAWING,
      LORENZ_SLIDERS,
      LORENZ_TWIN,
    ),
    // 万圣节皮肤第一版样板（2026-11-06）：先只给洛伦兹，验收后铺到其余四个系统（下面的 haunted(...)）
    skin: 'haunted',
    // 皮肤样板返修（2026-11-06 用户裁定）：默认视角改用 theme.ts 的 LORENZ_VIEW，让两翼左右展开；
    // 上面 defineEntry 里是 spec 登记表 ① 的原值（距离 26、仰角 0°、方位 0°），撤皮肤时删掉这一行即恢复
    camera: LORENZ_VIEW,
  },
  {
    ...haunted(
      defineEntry(
        rossler,
        'dx/dt = −y − z,  dy/dt = x + ay,  dz/dt = b + z(x − c)',
        [xyzTrack],
        { center: [1.2, -1.5, 11], scale: 0.65 },
        { distance: 35, elevationDeg: 40, azimuthDeg: 0 },
        ATTRACTOR_DRAWING,
      ),
    ),
    // 罗斯勒的幽灵皮肤（2026-11-06，haunted-rollout）：默认视角改用 theme.ts 的 ROSSLER_VIEW，只把距离拉近，让轨迹占满画面；
    // 上面 defineEntry 里是 spec 登记表的原值（距离 35、仰角 40°、方位 0°），撤皮肤时删掉这一行即恢复
    camera: ROSSLER_VIEW,
  },
  {
    ...haunted(
      defineEntry(
        chen,
        'dx/dt = a(y − x),  dy/dt = (c − a)x − xz + cy,  dz/dt = xy − bz',
        [xyzTrack],
        { center: [0, 0, 27], scale: 0.27 },
        { distance: 25, elevationDeg: 0, azimuthDeg: 0 },
        ATTRACTOR_DRAWING,
      ),
    ),
    // 陈氏的幽灵皮肤（2026-11-06，haunted-rollout）：默认视角改用 theme.ts 的 CHEN_VIEW，让两个涡旋并排展开；
    // 上面 defineEntry 里是 spec 登记表的原值（距离 25、仰角 0°、方位 0°），撤皮肤时删掉这一行即恢复
    camera: CHEN_VIEW,
  },
  haunted(
    defineEntry(
      aizawa,
      'dx/dt = (z − b)x − dy,  dy/dt = dx + (z − b)y,  dz/dt = c + az − z³/3 − (x² + y²)(1 + ez) + f·z·x³',
      [xyzTrack],
      { center: [0, 0, 0.74], scale: 6.6 },
      { distance: 32, elevationDeg: 20, azimuthDeg: 0 },
      ATTRACTOR_DRAWING,
    ),
  ),
  haunted(
    defineEntry(
      threeBody,
      'a_i = Σ_j G·m_j·(r_j − r_i) / |r_j − r_i|³',
      [bodyTrack(0), bodyTrack(1), bodyTrack(2)],
      THREE_BODY_MAPPING,
      { distance: 21, elevationDeg: 90, azimuthDeg: 0 },
      THREE_BODY_DRAWING,
      [],
      null,
      THREE_BODY_PRESETS,
    ),
  ),
];
