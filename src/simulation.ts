import type * as THREE from 'three';
import { isStateSafe } from './core/safety';
import type { State } from './core/types';
import { BodyMarkers } from './markers';
import {
  toScene,
  type DrawingRules,
  type InitialPreset,
  type SystemEntry,
  type TwinSpec,
} from './registry';
import {
  TRAIL_CAPACITY,
  TrailBuffer,
  trailPalettesForSystem,
  twinPalettesForSkin,
  type TrailPalette,
  type TrailPointSource,
} from './trail';

/**
 * 步进驱动常量，按 spec 第 3 节「步进驱动定版补充」与第 4.2 节写死：
 *   推进速率 720 步/秒（时间累加器，与刷新率无关；60Hz 约 12 步/帧，144Hz 约 5 步/帧）、
 *   预热 6000 步（只积分、不写入轨迹缓冲）、开场补画 6000 步（预热后正常入画）。
 * 是否预热、是否开场补画、是否配标记点按登记表 drawing 字段决定：
 * 四个混沌系统预热 + 补画；三体既不预热也不补画，从所选预设（稳定八字 / 混沌崩解）的初值出发、
 * 轨迹自零实时生长，并配标记点。
 *
 * 时间流速（2026-11-06，用户同意，主 spec 尚未同步）：推进速率可由 setStepsPerSecond 调低，
 * 幽灵皮肤下洛伦兹默认约 100 步/秒，好让笔头蝴蝶看得清；上限仍是 720。只改每秒推进多少步，
 * dt、每一步的计算、预热与开场补画都不变。
 */
export const STEPS_PER_SECOND = 720;
/** 推进速率下限（步/秒）：只防零和负数，界面滑杆另有自己的范围 */
const MIN_STEPS_PER_SECOND = 1;
/** 单帧最多追赶的真实时间（秒）：标签页切回或卡顿后不会一次性狂算 */
const MAX_FRAME_SECONDS = 0.1;
const PREWARM_STEPS = 6000;
const OPENING_TRAIL_STEPS = 6000;
/**
 * 离屏自动重开（2026-11-06 裁定）：登记了 offscreenRestart 的初值预设（目前只有三体·混沌崩解），
 * 全部标记点离开画面持续 2 秒即回到该预设 t=0，免得甩飞后长时间黑屏；安全阀仍作兜底。
 */
const OFFSCREEN_RESTART_SECONDS = 2;

/** 双生模式画法：开启时两条轨迹都从初值重新开始、不带历史（不预热、不补画） */
const TWIN_DRAWING: DrawingRules = { prewarm: false, openingTrail: false, bodyMarkers: false };

/** 单帧真实时长截断到 [0, MAX_FRAME_SECONDS]：推进步数与离屏计时共用 */
function clampFrameSeconds(seconds: number): number {
  return Math.min(Math.max(seconds, 0), MAX_FRAME_SECONDS);
}

/** 分歧计时读数 */
export interface Divergence {
  /** 两轨迹当前间距（数学坐标，欧氏距离） */
  readonly distance: number;
  /** 自开启起的模拟时间 = 步数 × dt */
  readonly simTime: number;
  /** 间距首次超过阈值时的模拟时间（逐步检测）；尚未超过为 null */
  readonly divergedAt: number | null;
  readonly threshold: number;
}

/** 一份独立积分的状态：普通模式 1 份，双生模式 2 份 */
interface Instance {
  readonly initial: State;
  state: number[];
}

interface TwinRun {
  readonly spec: TwinSpec;
  steps: number;
  divergedAt: number | null;
}

/**
 * 当前系统的运行时：状态、轨迹缓冲、标记点、时间累加器与安全阀。
 * 轨迹缓冲按「实例 × 轨迹」排布（下标 = 实例号 × 轨迹条数 + 轨迹号），按需创建并复用。
 */
export class Simulation {
  private entry: SystemEntry;
  private instances: Instance[] = [];
  private readonly trails: TrailBuffer[] = [];
  private activeTrails = 0;
  private markers: BodyMarkers | null = null;
  private drawing: DrawingRules;
  /** 当前参数：开启系统或双生时重置为登记默认值，滑杆只改这里 */
  private params: Record<string, number> = {};
  private twin: TwinRun | null = null;
  /** 当前初值预设；该系统未登记预设或处于双生模式时为 null */
  private preset: InitialPreset | null = null;
  /** 不足一步的小数部分，留到下一帧继续累加 */
  private stepBudget = 0;
  /** 推进速率（步/秒）：默认是主 spec 的 720，时间流速滑杆可以调低 */
  private rate = STEPS_PER_SECOND;
  private resetCount = 0;
  /** 全部标记点连续不在画面内的累计秒数（离屏自动重开用） */
  private offscreenSeconds = 0;
  /** 本次运行已积分的步数（含预热与开场补画；只用于界面读数） */
  private steps = 0;
  /** 当前在用的轨迹缓冲（只读视图，给皮肤取点用） */
  private inUse: readonly TrailBuffer[] = [];

  /**
   * 拖参数滑杆清空轨迹之前同步回调一次（幽灵皮肤 v2 的「碎成余烬」在这里取旧轨迹的点）。
   * 只在 setParam 清空时调用；系统切换、预设、双生、安全阀重置都不调用。只读，不能改状态。
   */
  onBeforeClear: (() => void) | null = null;

  /** pixelRatio：渲染器像素比，标记点按 CSS 像素定尺寸时用 */
  constructor(
    private readonly scene: THREE.Scene,
    initial: SystemEntry,
    private pixelRatio: number,
  ) {
    this.entry = initial;
    this.drawing = initial.drawing;
    this.load(initial);
  }

  get active(): SystemEntry {
    return this.entry;
  }

  get twinActive(): boolean {
    return this.twin !== null;
  }

  /** 当前初值预设；该系统未登记预设或处于双生模式时为 null */
  get activePreset(): InitialPreset | null {
    return this.preset;
  }

  /** 当前生效的参数（副本） */
  get currentParams(): Readonly<Record<string, number>> {
    return { ...this.params };
  }

  /** 本次运行已积分的步数（含预热与开场补画） */
  get stepCount(): number {
    return this.steps;
  }

  /** 当前在用的轨迹缓冲，只读取点用 */
  get visibleTrails(): readonly TrailPointSource[] {
    return this.inUse;
  }

  /** 当前推进速率（步/秒） */
  get stepsPerSecond(): number {
    return this.rate;
  }

  /** 不足一步的累计进度（0 … 1）：笔头蝴蝶在最新两个点之间插值位置用，免得每帧一步两步交替时一顿一顿 */
  get stepPhase(): number {
    return this.stepBudget;
  }

  /**
   * 设推进速率（步/秒），输入来自界面，钳到 [1, 720]。
   * 只改时间累加器每秒推进多少步；dt、每一步的计算、预热与开场补画都不变。
   */
  setStepsPerSecond(rate: number): void {
    if (!Number.isFinite(rate)) return;
    this.rate = Math.min(Math.max(rate, MIN_STEPS_PER_SECOND), STEPS_PER_SECOND);
  }

  /** 渲染像素比变化时调用（海报按 2 倍渲染），让按像素定尺寸的标记点同步 */
  setPixelRatio(pixelRatio: number): void {
    this.pixelRatio = pixelRatio;
    this.markers?.setPixelRatio(pixelRatio);
  }

  /** 双生模式下的分歧计时读数；普通模式为 null */
  get divergence(): Divergence | null {
    const run = this.twin;
    if (!run) return null;
    return {
      distance: this.twinDistance(),
      simTime: run.steps * this.entry.dt,
      divergedAt: run.divergedAt,
      threshold: run.spec.divergenceThreshold,
    };
  }

  /**
   * 实时改一个参数，下一步积分即生效。
   * 只接受当前系统登记了滑杆的参数键；值钳到登记范围内（输入来自 DOM，在此校验）。
   * 双生模式只在默认参数下运行，此时一律忽略。
   *
   * 值确有变化时自动清空轨迹缓冲（2026-11-06 裁定）：只清画面，状态向量连续、不重置，
   * 新轨迹从当前状态接着画，旧参数下的轨迹不再残留。拖动过程中每次变化都清一次，
   * 松手后画面里只剩新参数下的轨迹。
   */
  setParam(key: string, value: number): void {
    if (this.twin) return;
    const slider = this.entry.sliders.find((s) => s.key === key);
    if (!slider || !Number.isFinite(value)) return;
    const next = Math.min(Math.max(value, slider.min), slider.max);
    if (next === this.params[key]) return;
    this.params[key] = next;
    this.onBeforeClear?.();
    for (let k = 0; k < this.activeTrails; k++) this.trails[k].reset();
  }

  /**
   * 切换到某系统（或退出双生）：状态与参数重置到登记默认值（登记了预设的取第 1 个预设），
   * 然后走该系统登记的开场流程。
   */
  load(entry: SystemEntry): void {
    this.startPreset(entry, entry.presets[0] ?? null);
  }

  /**
   * 换到当前系统的某个初值预设（点当前预设也一样）：从该预设初值 t=0 重新开始，参数重置为登记默认值，
   * 画法照该系统登记（三体：不预热、不补画、带标记点）。
   * id 不属于当前系统的预设时返回 false 且不做任何改动（id 来自 DOM，在此校验）。
   */
  loadPreset(id: string): boolean {
    const preset = this.entry.presets.find((p) => p.id === id);
    if (!preset) return false;
    this.startPreset(this.entry, preset);
    return true;
  }

  /**
   * 开启双生模式：参数重置为登记默认值，两条轨迹分别从初值与「初值 + 偏移」重新开始、不带历史。
   * 该系统未登记双生时返回 false 且不做任何改动。
   */
  loadTwin(entry: SystemEntry): boolean {
    const spec = entry.twin;
    if (!spec) return false;
    const second = entry.initial.map((v, i) => v + spec.offset[i]);
    this.twin = { spec, steps: 0, divergedAt: null };
    this.preset = null;
    const palettes = twinPalettesForSkin(entry.skin).map((p) => [p]);
    this.start(entry, [entry.initial, second], palettes, spec.capacityPerTrail, TWIN_DRAWING);
    return true;
  }

  /** 按真实流逝时间推进（时间累加器） */
  advance(elapsedSeconds: number): void {
    const elapsed = clampFrameSeconds(elapsedSeconds);
    this.stepBudget += elapsed * this.rate;
    const steps = Math.floor(this.stepBudget);
    this.stepBudget -= steps;
    for (let i = 0; i < steps; i++) this.step(true);
  }

  /**
   * 离屏自动重开：每帧渲染之后调用，inView 判断一个场景坐标点（标记点中心）是否还在刚渲染的画面里。
   * 仅当当前预设登记了 offscreenRestart 时生效（混沌崩解）；稳定八字、双生模式、没有预设的系统都不重开。
   * 全部标记点都不在画面内时累计时间，单帧时长按与 advance 相同的上限截断；满 2 秒回到当前预设 t=0 重开。
   * 任一标记点回到画面内则清零。
   */
  watchOffscreen(
    elapsedSeconds: number,
    inView: (x: number, y: number, z: number) => boolean,
  ): void {
    if (!this.preset?.offscreenRestart) return;
    const { tracks, mapping } = this.entry;
    const visible = this.instances.some((inst) =>
      tracks.some((track) => {
        const [x, y, z] = toScene(mapping, track(inst.state));
        return inView(x, y, z);
      }),
    );
    if (visible) {
      this.offscreenSeconds = 0;
      return;
    }
    this.offscreenSeconds += clampFrameSeconds(elapsedSeconds);
    if (this.offscreenSeconds < OFFSCREEN_RESTART_SECONDS) return;
    console.info(
      `[Ghost Attractors] 标记点全部离开画面已满 ${OFFSCREEN_RESTART_SECONDS} 秒（${this.runLabel}），自动回到 t=0 重开。`,
    );
    this.startPreset(this.entry, this.preset);
  }

  /**
   * 每条在用轨迹与它的标记点的亮度倍数（0 … 1，只管画法，不碰积分状态；haunted-rollout 第 8 步），皮肤每帧算好传进来：
   * trails = 轨迹（三体里被甩出去、再也回不来的那颗星熄灭时淡掉）；markers = 标记点（同上，另外在切换仪式里随显现前沿亮起）。
   * 下标同轨迹缓冲（实例号 × 轨迹条数 + 轨迹号）；null 或缺的项 = 1（原样）。
   */
  setBodyPresence(trails: readonly number[] | null, markers: readonly number[] | null = trails): void {
    for (let k = 0; k < this.activeTrails; k++) {
      this.trails[k].setPresence(trails?.[k] ?? 1);
      if (this.drawing.bodyMarkers) this.markers?.setPresence(k, markers?.[k] ?? 1);
    }
  }

  /** 把本帧积分结果提交给 GPU：轨迹缓冲 + 标记点（取当前状态） */
  flush(): void {
    for (let k = 0; k < this.activeTrails; k++) this.trails[k].flush();
    if (!this.drawing.bodyMarkers || !this.markers) return;

    const { tracks, mapping } = this.entry;
    let m = 0;
    for (const inst of this.instances) {
      for (const track of tracks) {
        const [x, y, z] = toScene(mapping, track(inst.state));
        this.markers.set(m++, x, y, z);
      }
    }
    this.markers.commit();
  }

  /** 普通模式开场：单实例，初值取预设（无预设取登记默认初值） */
  private startPreset(entry: SystemEntry, preset: InitialPreset | null): void {
    this.twin = null;
    this.preset = preset;
    const initial = preset?.initial ?? entry.initial;
    // 轨迹配色按系统登记的皮肤和外观取，每条轨迹一个（三体三条各自配色；只影响画法）；双生模式见 loadTwin
    const palettes = trailPalettesForSystem(entry.skin, entry.id, entry.tracks.length);
    this.start(entry, [initial], [palettes], TRAIL_CAPACITY, entry.drawing);
  }

  private start(
    entry: SystemEntry,
    initials: readonly State[],
    /** 配色：palettes[实例号][轨迹号]；某个实例的配色不够轨迹条数时，按它的第一个补 */
    palettes: readonly (readonly TrailPalette[])[],
    capacity: number,
    drawing: DrawingRules,
  ): void {
    this.entry = entry;
    this.drawing = drawing;
    this.instances = initials.map((initial) => ({ initial, state: [...initial] }));
    this.params = { ...entry.defaultParams };
    this.stepBudget = 0;
    this.offscreenSeconds = 0;
    this.steps = 0;

    const perInstance = entry.tracks.length;
    this.activeTrails = initials.length * perInstance;
    while (this.trails.length < this.activeTrails) {
      const trail = new TrailBuffer();
      this.trails.push(trail);
      this.scene.add(trail.line);
    }
    this.trails.forEach((trail, k) => {
      const used = k < this.activeTrails;
      trail.line.visible = used;
      if (used) {
        const row = palettes[Math.floor(k / perInstance)];
        trail.configure(capacity, row[k % perInstance] ?? row[0]);
      }
      else trail.reset();
    });
    this.inUse = this.trails.slice(0, this.activeTrails);
    this.prepareMarkers(drawing.bodyMarkers ? this.activeTrails : 0);

    if (drawing.prewarm) {
      for (let i = 0; i < PREWARM_STEPS; i++) this.step(false);
    }
    if (drawing.openingTrail) {
      for (let i = 0; i < OPENING_TRAIL_STEPS; i++) this.step(true);
    }
    this.flush();
  }

  /** 标记点：count > 0 时按需创建或扩容并显示，否则隐藏 */
  private prepareMarkers(count: number): void {
    if (count === 0) {
      if (this.markers) this.markers.points.visible = false;
      return;
    }
    if (!this.markers || this.markers.capacity < count) {
      if (this.markers) {
        this.scene.remove(this.markers.points);
        this.markers.dispose();
      }
      this.markers = new BodyMarkers(count, this.pixelRatio);
      this.scene.add(this.markers.points);
    }
    this.markers.setCount(count);
    this.markers.points.visible = true;
  }

  /** 日志里的当前运行名：系统名，有预设时带上预设名 */
  private get runLabel(): string {
    return this.preset ? `${this.entry.label} · ${this.preset.label}` : this.entry.label;
  }

  /** 两条双生轨迹当前点的间距（数学坐标，取第 1 条轨迹的取点函数） */
  private twinDistance(): number {
    const track = this.entry.tracks[0];
    const a = track(this.instances[0].state);
    const b = track(this.instances[1].state);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  /** record=false 时只推进状态，不写入轨迹（用于预热） */
  private step(record: boolean): void {
    // 固定 dt，只准 RK4；步长与每帧步数均不依赖帧率。所有实例算完、都安全才一起提交
    const nexts = this.instances.map((inst) => this.entry.step(inst.state, this.params));
    const bad = nexts.find((s) => !isStateSafe(s));
    if (bad) {
      this.resetCount += 1;
      console.warn(
        `[Ghost Attractors] 安全阀触发（${this.runLabel}）：单步出现 NaN 或 |坐标| > 1e4，轨迹已重置（第 ${this.resetCount} 次）。`,
        { state: bad },
      );
      for (const inst of this.instances) inst.state = [...inst.initial];
      for (let k = 0; k < this.activeTrails; k++) this.trails[k].reset();
      if (this.twin) {
        this.twin.steps = 0;
        this.twin.divergedAt = null;
      }
      return;
    }
    nexts.forEach((s, i) => (this.instances[i].state = s));
    this.steps += 1;

    const run = this.twin;
    if (run) {
      run.steps += 1;
      if (run.divergedAt === null && this.twinDistance() > run.spec.divergenceThreshold) {
        run.divergedAt = run.steps * this.entry.dt;
      }
    }
    if (!record) return;

    const { tracks, mapping } = this.entry;
    let k = 0;
    for (const inst of this.instances) {
      for (const track of tracks) {
        const [x, y, z] = toScene(mapping, track(inst.state));
        this.trails[k++].push(x, y, z);
      }
    }
  }
}
