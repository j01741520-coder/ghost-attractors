import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { threeBody } from '../core/threeBody';
import { THREE_BODY_MAPPING } from '../registry';
import type { TrailPointSource } from '../trail';
import { Backdrop } from './backdrop';
import { balanceTwinOverlap, GlowButterfly, smoothstep } from './butterfly';
import { CameraDrift } from './cameraDrift';
import { EmberField } from './embers';
import { escapeReading, FlameHead, type Vec2 } from './flameHead';
import { FogLayer } from './fog';
import { GhostDust } from './ghostDust';
import {
  exposureForPoints,
  glowDepthCenter,
  glowExposure,
  glowGain,
  glowHeadPoints,
  glowReveal,
} from './glowTrail';
import { GlowOrb } from './orb';
import { HeartHead } from './heartHead';
import { JellyHead } from './jellyHead';
import { HauntedPostFX } from './postfx';
import { ShatterBurst } from './shatter';
import { SnakeHead } from './snakeHead';
import {
  BACKDROP,
  BUTTERFLY,
  CHEN_LOOK,
  css,
  FLAME,
  FOG,
  GLOW_GUARD,
  JELLY,
  ORB,
  PALETTE,
  POSTER_WATERMARK,
  RITUAL,
  rgb,
  ROSSLER_LOOK,
  skinOf,
  TRAIL_GLOW,
  TWIN_GLOW,
  UI,
  type SkinId,
} from './theme';

/** 海报水印样式（与 poster.ts 的 WatermarkStyle 同形） */
export type HauntedWatermark = typeof POSTER_WATERMARK;

/**
 * 万圣节幽灵皮肤的场景层与界面配色：背景底板、体积雾、余烬、星尘、碎成余烬、镜头漂移、辉光后期。
 * 只管视觉；轨迹的辉光画法在 TrailBuffer 里按登记的皮肤切换（见 trail.ts 的 trailPaletteForSkin）。
 * 切到登记了 'haunted' 的系统时打开，登记 'plain' 的系统恢复原样。
 * 2026-11-06 样板验收后铺到其余四个系统（口径与验收见 .kiro/specs/haunted-rollout/）：
 *   - 每个系统的默认推进速率和笔头登记在 theme.ts 的 SYSTEM_SKIN，笔头蝴蝶只有洛伦兹有；
 *   - 切换系统有仪式 summon()：旧轨迹碎成余烬沉进雾里，新轨迹从雾里自下而上浮现。
 *
 * v2（2026-11-06）：
 *   - 渲染入口 render()：皮肤开且辉光开时走 HauntedPostFX（HDR + Bloom + 高光压缩），否则直出；
 *   - 辉光开关 setGlow()，帧率持续偏低时自动关（GLOW_GUARD，spec 第 3 节降级链的第一级）；
 *   - 界面：在 <body> 上设 data-skin，并把 theme.ts 的 UI 颜色、字体写成 CSS 变量，index.html 的样式只引用变量。
 *
 * 笔头蝴蝶（2026-11-06，spec 见 .kiro/specs/lorenz-butterfly/）：每条在用轨迹的最新点上一只（单轨一只、双生两只），
 * 见 butterfly.ts。亮头长度按「秒 × 当前推进速率」换算（时间流速放慢后保持同样的时长）。
 */
export class HauntedSkin {
  private readonly backdrop = new Backdrop();
  private readonly fog = new FogLayer();
  private readonly embers = new EmberField();
  private readonly dust = new GhostDust();
  private readonly shatter = new ShatterBurst();
  /** 相泽的球：罩住轨迹、只被轨迹照亮；只有系统登记了 orb 时才显示（theme.ts 的 SYSTEM_SKIN） */
  private readonly orb = new GlowOrb();
  /** 下标 0 跟第 1 条轨迹，1 跟第 2 条（双生）；单轨时用 BUTTERFLY.look，双生时用 twinLooks */
  private readonly butterflies = [new GlowButterfly(BUTTERFLY.look), new GlowButterfly(BUTTERFLY.twinLooks[1])] as const;
  private twinLooks = false;
  /** 罗斯勒的雾蛇（theme.ts 的 SNAKE）：只有系统登记了 penHead: 'snake' 时才显示 */
  private readonly snake = new SnakeHead();
  /** 陈氏的会翻面的心（theme.ts 的 HEART）：只有系统登记了 penHead: 'heart' 时才显示 */
  private readonly heart = new HeartHead();
  /** 相泽的球里的水母（theme.ts 的 JELLY）：只有系统登记了 penHead: 'jelly' 时才显示 */
  private readonly jelly = new JellyHead();
  /** 三体的三团鬼火（theme.ts 的 FLAME），下标 = 星的序号：只有系统登记了 penHead: 'flame' 时才显示 */
  private readonly flames = FLAME.looks.map((look, i) => new FlameHead(look, i));
  /** 每团鬼火的燃烧程度（1 = 正常，0 = 熄完），也是它的轨迹与标记点的亮度倍数（见 bodyPresence） */
  private readonly burning = FLAME.looks.map(() => 1);
  /** 被判定「再也回不来」那一刻离另两颗星质心的距离（数学单位）；null = 还没被甩出去 */
  private readonly escapeFrom: (number | null)[] = FLAME.looks.map(() => null);
  /** 上一帧各条轨迹的点数：变少了就是重来了（换预设、离屏自动重开、安全阀），熄灭判定从头来 */
  private readonly trailLengths = FLAME.looks.map(() => 0);
  private flamesOn = false;
  /** 每颗星的标记点的亮度倍数 = 燃烧程度 × 显现前沿扫到它没有（标记点是火芯，切换仪式里跟火一起从雾里亮起来） */
  private readonly markerShown = FLAME.looks.map(() => 1);
  private readonly pa = { x: 0, y: 0, z: 0 };
  private readonly pb = { x: 0, y: 0, z: 0 };
  /** 慢放（theme.ts 的 SystemSkin.pace）：推进速率的上限（步 / 秒），Infinity = 不限 */
  private paceCap = Infinity;
  /** 笔头照亮的空气（BACKDROP.penLight）：每帧算好交给底板 */
  private readonly airLights: { x: number; y: number; color: [number, number, number]; strength: number }[] = [];
  private readonly airPoint = new THREE.Vector3();
  private readonly airP = { x: 0, y: 0, z: 0 };
  private readonly paceA = new THREE.Vector3();
  private readonly paceB = new THREE.Vector3();
  /** 切换仪式的显现进度：revealing 期间 revealStart 是第一帧的时刻（null = 还没开始计时），进度 0 … 1 */
  private revealing = false;
  private revealStart: number | null = null;
  private revealProgress = 1;
  /** 背景光晕强度：当前值向当前系统的登记值（SystemLook.aura，默认 1）渐变，切换系统时不跳变 */
  private auraNow = 1;
  private auraLastTime: number | null = null;
  private readonly drift: CameraDrift;
  private readonly postfx: HauntedPostFX;
  private readonly group = new THREE.Group();
  private readonly plainClear = new THREE.Color();
  private readonly center = new THREE.Vector3();
  private readonly pen = new THREE.Vector3();
  private readonly size = new THREE.Vector2();
  private plainClearAlpha = 1;
  private active = false;
  private glow = true;
  private guardStart: number | null = null;
  private windowStart = 0;
  private windowFrames = 0;
  private badWindows = 0;

  /** 辉光开关变化时通知（界面同步）；auto = 由帧率自动关闭 */
  onGlowChange: ((on: boolean, auto: boolean) => void) | null = null;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
  ) {
    this.group.add(this.backdrop.mesh, this.fog.mesh, this.embers.points, this.dust.points, this.shatter.points, this.orb.object);
    for (const butterfly of this.butterflies) this.group.add(butterfly.object);
    this.group.add(this.snake.object, this.heart.object, this.jelly.object);
    for (const flame of this.flames) this.group.add(flame.object);
    this.group.visible = false;
    scene.add(this.group);
    this.renderer.getClearColor(this.plainClear);
    this.plainClearAlpha = this.renderer.getClearAlpha();
    this.postfx = new HauntedPostFX(renderer, scene, camera);
    this.drift = new CameraDrift(camera, controls);
    writeCssVariables();
  }

  get enabled(): boolean {
    return this.active;
  }

  get glowOn(): boolean {
    return this.glow;
  }

  /**
   * 每条轨迹与它的标记点的亮度倍数（main.ts 每帧交给 Simulation.setBodyPresence）：三体里被甩出去、再也回不来的那颗星
   * 熄灭时它的轨迹和标记点跟着淡掉。皮肤关、或不是鬼火的系统时为 null（全部原样）。
   */
  get bodyPresence(): readonly number[] | null {
    return this.active && this.flamesOn ? this.burning : null;
  }

  /** 慢放给的推进速率上限（步 / 秒）：登记了 pace 的系统（罗斯勒）笔头太快时小于当前速率；其余系统、皮肤关时为 Infinity */
  get stepRateCap(): number {
    return this.active ? this.paceCap : Infinity;
  }

  /** 每颗星的标记点的亮度倍数：同上，另外在切换仪式里随显现前沿亮起。null = 全部原样 */
  get markerPresence(): readonly number[] | null {
    return this.active && this.flamesOn ? this.markerShown : null;
  }

  /** 海报水印样式：皮肤开时用皮肤的字体与配色，否则 null（用 poster.ts 默认样式） */
  get posterStyle(): HauntedWatermark | null {
    return this.active ? POSTER_WATERMARK : null;
  }

  /** 按系统登记的皮肤开关 */
  apply(skin: SkinId): void {
    this.active = skin === 'haunted';
    this.group.visible = this.active;
    for (const butterfly of this.butterflies) butterfly.reset();
    this.snake.reset();
    this.heart.reset();
    this.jelly.reset();
    this.resetFlames();
    document.body.dataset.skin = skin;
    if (this.active) {
      this.renderer.setClearColor(PALETTE.voidPurple, 1);
      this.resize();
    } else {
      this.renderer.setClearColor(this.plainClear, this.plainClearAlpha);
    }
    this.syncGain();
    this.guardStart = null;
  }

  /** 辉光开关（界面按钮或自动降级调用） */
  setGlow(on: boolean, auto = false): void {
    if (this.glow === on) return;
    this.glow = on;
    this.syncGain();
    this.guardStart = null;
    this.onGlowChange?.(on, auto);
  }

  /** 画布尺寸变化后调用：背景底板按帧缓冲尺寸重画，合成器跟着改尺寸 */
  resize(): void {
    this.renderer.getSize(this.size);
    this.postfx.setSize(this.size.x, this.size.y);
    if (!this.active) return;
    this.renderer.getDrawingBufferSize(this.size);
    this.backdrop.resize(this.size.x, this.size.y);
  }

  /** 渲染像素比变化时调用（海报按 2 倍渲染）：合成器与底板按新帧缓冲重建 */
  setPixelRatio(pixelRatio: number): void {
    this.postfx.setPixelRatio(pixelRatio);
    if (!this.active) return;
    this.renderer.getDrawingBufferSize(this.size);
    this.backdrop.resize(this.size.x, this.size.y);
  }

  /**
   * 每帧调用（渲染之前）：time = 秒，elapsed = 本帧真实时长（秒）；
   * trails = 当前在用的轨迹缓冲（只读）；driftAllowed = 视角不在过渡中；
   * stepsPerSecond = 当前推进速率；stepPhase = 不足一步的累计进度（0 … 1，笔头蝴蝶插值用）；
   * systemId = 当前系统（决定笔头，见 theme.ts 的 SYSTEM_SKIN）
   */
  update(
    time: number,
    elapsed: number,
    trails: readonly TrailPointSource[],
    driftAllowed: boolean,
    stepsPerSecond: number,
    stepPhase: number,
    systemId: string,
  ): void {
    if (!this.active) return;
    // 自动曝光按场景里所有在用轨迹的总点数算（双生模式两条一起算）
    let points = 0;
    for (const trail of trails) points += trail.exposurePoints ?? trail.length;
    glowExposure.value = exposureForPoints(points);
    glowHeadPoints.value = Math.max(1, Math.round(TRAIL_GLOW.headSeconds * stepsPerSecond));
    this.updateReveal(time);
    this.updateAura(time, systemId);
    this.orb.update(skinOf(systemId).orb === true ? (trails[0] ?? null) : null, stepsPerSecond);
    this.updateButterflies(elapsed, trails, stepsPerSecond, stepPhase, systemId);
    this.updateSnake(elapsed, trails, stepsPerSecond, stepPhase, systemId);
    this.updateHeart(elapsed, trails, stepsPerSecond, stepPhase, systemId);
    this.updateJelly(elapsed, trails, stepsPerSecond, stepPhase, systemId);
    this.updateFlames(elapsed, trails, systemId);
    this.updatePace(elapsed, trails, systemId);
    this.updateAirLight(trails, systemId);
    this.fog.update(time);
    this.embers.update(time);
    this.dust.update(time, trails);
    this.shatter.update(time);
    this.drift.update(time, driftAllowed);
    this.guard(time, elapsed);
  }

  /**
   * 切换系统的仪式（口径「全场」）：旧轨迹碎成余烬沉进雾里，新轨迹等一会儿后从雾里自下而上浮现。
   * 要在 Simulation.load 之前调用：load 会清掉旧轨迹，而沉下去的火星要读旧轨迹的点。
   */
  summon(oldTrails: readonly TrailPointSource[]): void {
    if (this.active) this.shatter.sink(performance.now() / 1000, oldTrails);
    this.revealing = true;
    this.revealStart = null;
    this.revealProgress = 0;
    glowReveal.value.set(-RITUAL.reveal.soft, RITUAL.reveal.soft);
  }

  /** 显现前沿：等 delay 秒，再用 seconds 秒从画面下沿推到上沿（带柔边）；结束后恢复成全部可见 */
  private updateReveal(time: number): void {
    const { delay, seconds, soft } = RITUAL.reveal;
    if (this.revealing) {
      if (this.revealStart === null) this.revealStart = time;
      const p = Math.min(Math.max((time - this.revealStart - delay) / seconds, 0), 1);
      this.revealProgress = p;
      const eased = p * p * (3 - 2 * p);
      glowReveal.value.set(-soft + eased * (1 + 2 * soft), soft);
      if (p >= 1) this.revealing = false;
      return;
    }
    this.revealProgress = 1;
    glowReveal.value.set(1 + 2 * soft, soft);
  }

  /** 背景光晕向当前系统的登记值渐变：按 RITUAL.auraSeconds 走完全程（匀速），第一次调用直接取登记值 */
  private updateAura(time: number, systemId: string): void {
    const target = skinOf(systemId).look?.aura ?? 1;
    if (this.auraLastTime === null) this.auraNow = target;
    const dt = this.auraLastTime === null ? 0 : Math.min(Math.max(time - this.auraLastTime, 0), 0.1);
    this.auraLastTime = time;
    const step = dt / RITUAL.auraSeconds;
    this.auraNow += Math.min(Math.max(target - this.auraNow, -step), step);
    this.backdrop.setAura(this.auraNow);
  }

  /** 笔头蝴蝶：每条在用轨迹一只；轨迹条数在 1 ↔ 2 之间变化时换配色。系统登记的笔头不是蝴蝶时全部隐藏 */
  private updateButterflies(
    elapsed: number,
    trails: readonly TrailPointSource[],
    stepsPerSecond: number,
    stepPhase: number,
    systemId: string,
  ): void {
    if (skinOf(systemId).penHead !== 'butterfly') {
      for (const butterfly of this.butterflies) butterfly.reset();
      return;
    }
    const twin = trails.length >= 2;
    if (twin !== this.twinLooks) {
      this.twinLooks = twin;
      this.butterflies[0].setLook(twin ? BUTTERFLY.twinLooks[0] : BUTTERFLY.look);
      this.butterflies[1].setLook(BUTTERFLY.twinLooks[1]);
    }
    this.renderer.getSize(this.size);
    this.butterflies.forEach((butterfly, i) => {
      butterfly.update(elapsed, trails[i] ?? null, stepPhase, stepsPerSecond, this.camera, this.size.x, this.size.y);
    });
    // 仪式显现期间蝴蝶跟着轨迹一起亮起来（进度后半段才开始，免得蝴蝶先于轨迹出现）
    const p = this.revealProgress;
    const fade = p >= 1 ? 1 : Math.min(Math.max((p - 0.3) / 0.7, 0), 1);
    balanceTwinOverlap(this.butterflies[0], twin ? this.butterflies[1] : null, fade);
    for (const butterfly of this.butterflies) butterfly.setPresence(fade);
  }

  /** 雾蛇：登记了 penHead: 'snake' 的系统（罗斯勒）在第一条轨迹的最新点前面放一个蛇头，随显现进度淡入 */
  private updateSnake(
    elapsed: number,
    trails: readonly TrailPointSource[],
    stepsPerSecond: number,
    stepPhase: number,
    systemId: string,
  ): void {
    if (skinOf(systemId).penHead !== 'snake') {
      this.snake.reset();
      return;
    }
    this.renderer.getSize(this.size);
    this.snake.update(elapsed, trails[0] ?? null, stepPhase, stepsPerSecond, this.camera, this.size.x, this.size.y);
    const p = this.revealProgress;
    this.snake.setPresence(p >= 1 ? 1 : Math.min(Math.max((p - 0.3) / 0.7, 0), 1));
  }

  /** 陈氏的心：登记了 penHead: 'heart' 的系统在第一条轨迹的最新点上放一颗心，翻转角取笔尖在两个涡旋连线上的投影，随显现进度淡入 */
  private updateHeart(
    elapsed: number,
    trails: readonly TrailPointSource[],
    stepsPerSecond: number,
    stepPhase: number,
    systemId: string,
  ): void {
    const skin = skinOf(systemId);
    const side = skin.look?.side;
    if (skin.penHead !== 'heart' || !side) {
      this.heart.reset();
      return;
    }
    this.renderer.getSize(this.size);
    this.heart.update(elapsed, trails[0] ?? null, stepPhase, stepsPerSecond, this.camera, this.size.x, this.size.y, side);
    this.heart.setPresence(this.revealAt(this.heart.object.position));
  }

  /** 相泽的水母：登记了 penHead: 'jelly' 的系统在第一条轨迹的最新点上放一只，随显现前沿扫到它的高度淡入 */
  private updateJelly(
    elapsed: number,
    trails: readonly TrailPointSource[],
    stepsPerSecond: number,
    stepPhase: number,
    systemId: string,
  ): void {
    if (skinOf(systemId).penHead !== 'jelly') {
      this.jelly.reset();
      this.orb.setExtraLight(null);
      return;
    }
    this.renderer.getSize(this.size);
    this.jelly.update(elapsed, trails[0] ?? null, stepPhase, stepsPerSecond, this.camera, this.size.x, this.size.y);
    this.jelly.setPresence(this.revealAt(this.jelly.anchor));
    // 水母的光算进球的光照（口径：所有光都锁在球里，球只被里面的东西照亮）
    const L = JELLY.orbLight;
    this.orb.setExtraLight(this.jelly.anchor, rgb(L.color), this.jelly.orbWeight, L.reach);
  }

  /**
   * 三体的鬼火：登记了 penHead: 'flame' 的系统每条轨迹的最新点上一团，随显现前沿扫到它的高度淡入；
   * 被甩出去、再也回不来的那一团按 updateEscape 的判定熄灭。
   */
  private updateFlames(elapsed: number, trails: readonly TrailPointSource[], systemId: string): void {
    if (skinOf(systemId).penHead !== 'flame') {
      if (this.flamesOn) this.resetFlames();
      return;
    }
    this.flamesOn = true;
    let restarted = false;
    this.flames.forEach((_, i) => {
      const n = trails[i]?.length ?? 0;
      if (n < this.trailLengths[i]) restarted = true;
      this.trailLengths[i] = n;
    });
    if (restarted) this.resetFlames(true);
    this.updateEscape(trails);
    this.flames.forEach((flame, i) => {
      flame.update(elapsed, trails[i] ?? null, this.camera, this.burning[i]);
      const shown = this.revealAt(flame.anchor);
      flame.setPresence(shown);
      this.markerShown[i] = this.burning[i] * shown;
    });
  }

  /**
   * 熄灭判定（口径：一团被甩出去……熄掉；一句话「再也回不来」）：从三条轨迹的最新两个点取位置与速度，换回数学单位，
   * 算「被甩在外面的那一颗」相对另两颗质心的能量（flameHead.ts 的 escapeReading）。能量 > 0、正在远离、离得够远，
   * 就记下这一刻的距离；之后离另两颗的质心每远 FLAME.escape.fadeDistance 熄完。熄灭只会往下走，直到轨迹重来。
   * 场景坐标 (x, 0, z) = 数学 (x, y) × scale（registry.ts 的映射：数学 y → 场景 z）；速度 = 最新两点之差 / dt。
   */
  private updateEscape(trails: readonly TrailPointSource[]): void {
    const n = this.flames.length;
    const s = THREE_BODY_MAPPING.scale;
    const dt = threeBody.dt;
    const { G, m1, m2, m3 } = threeBody.defaultParams;
    const masses = [m1, m2, m3];
    const pos: Vec2[] = [];
    const vel: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const t = trails[i];
      if (!t || t.length < 2 || !t.pointBehind(0, this.pa) || !t.pointBehind(1, this.pb)) return;
      pos.push([this.pa.x / s, this.pa.z / s]);
      vel.push([(this.pa.x - this.pb.x) / (s * dt), (this.pa.z - this.pb.z) / (s * dt)]);
    }
    const E = FLAME.escape;
    const r = escapeReading(pos, vel, masses, G);
    if (this.escapeFrom[r.third] === null && r.energy > 0 && r.receding && r.distance > E.minDistance) {
      this.escapeFrom[r.third] = r.distance;
    }
    for (let k = 0; k < n; k++) {
      const from = this.escapeFrom[k];
      if (from === null) continue;
      // 这颗星到另两颗质心的距离
      let mx = 0;
      let my = 0;
      let m = 0;
      for (let j = 0; j < n; j++) {
        if (j === k) continue;
        mx += masses[j] * pos[j][0];
        my += masses[j] * pos[j][1];
        m += masses[j];
      }
      const d = Math.hypot(pos[k][0] - mx / m, pos[k][1] - my / m);
      this.burning[k] = Math.min(this.burning[k], 1 - smoothstep(from, from + E.fadeDistance, d));
    }
  }

  /**
   * 慢放（theme.ts 的 SystemSkin.pace）：按第一条轨迹最新一段在画面上的速度（往回 BUTTERFLY.lookBehind 步，CSS 像素按画面高 1080 折算）
   * 算出「不超过 maxPx 像素 / 秒」要的推进速率上限。笔头变快时上限立刻降，变慢时按 releaseSeconds 回升。只读轨迹，不碰积分状态。
   */
  private updatePace(elapsed: number, trails: readonly TrailPointSource[], systemId: string): void {
    const pace = skinOf(systemId).pace;
    const trail = trails[0];
    const back = BUTTERFLY.lookBehind;
    if (!pace || !trail || trail.length <= back || !trail.pointBehind(0, this.pa) || !trail.pointBehind(back, this.pb)) {
      this.paceCap = Infinity;
      return;
    }
    this.renderer.getSize(this.size);
    const a = this.paceA.set(this.pa.x, this.pa.y, this.pa.z).project(this.camera);
    const b = this.paceB.set(this.pb.x, this.pb.y, this.pb.z).project(this.camera);
    const px = Math.hypot((a.x - b.x) * this.size.x * 0.5, (a.y - b.y) * this.size.y * 0.5) * (1080 / Math.max(this.size.y, 1));
    const perStep = px / back;
    const target = perStep > 1e-6 ? pace.maxPx / perStep : Infinity;
    if (target < this.paceCap || !Number.isFinite(this.paceCap)) {
      this.paceCap = target;
    } else {
      const k = 1 - Math.exp(-Math.min(Math.max(elapsed, 0), 0.1) / pace.releaseSeconds);
      this.paceCap += (target - this.paceCap) * k;
    }
  }

  /**
   * 笔头照亮的空气（theme.ts 的 BACKDROP.penLight，2026-11-06 用户说背景单调）：每个笔头在画面上的位置给底板一个光源。
   * 颜色按角色：蝴蝶南瓜橙（双生两只用 TWIN_GLOW 两色，各 penLight.twin 的强度）；雾蛇淡紫；心按笔尖在两个涡旋连线上的投影
   * 在橙紫之间（与心翻面、轨迹翻色同一个量）；三团鬼火各自的颜色，乘燃烧程度（被甩出去的那团熄了，它的光也没了）；
   * 相泽的水母不照（口径：所有光都锁在球里）。切换仪式里每个光源乘 revealAt，随显现前沿亮起。
   */
  private updateAirLight(trails: readonly TrailPointSource[], systemId: string): void {
    const L = BACKDROP.penLight;
    const lights = this.airLights;
    lights.length = 0;
    const add = (i: number, color: readonly [number, number, number], strength: number): void => {
      const t = trails[i];
      if (!t || t.length < 1 || !t.pointBehind(0, this.airP)) return;
      this.airPoint.set(this.airP.x, this.airP.y, this.airP.z);
      const shown = this.revealAt(this.airPoint);
      const p = this.airPoint.project(this.camera);
      if (!(p.z > -1 && p.z < 1)) return;
      lights.push({ x: p.x * 0.5 + 0.5, y: p.y * 0.5 + 0.5, color: [color[0], color[1], color[2]], strength: strength * shown });
    };
    const head = skinOf(systemId).penHead;
    if (head === 'butterfly') {
      if (trails.length >= 2) {
        add(0, rgb(TWIN_GLOW.a.body), L.twin);
        add(1, rgb(TWIN_GLOW.b.body), L.twin);
      } else add(0, rgb(PALETTE.pumpkin), 1);
    } else if (head === 'snake') {
      add(0, rgb(ROSSLER_LOOK.body.fresh), 1);
    } else if (head === 'heart') {
      const side = CHEN_LOOK.side;
      if (side && trails[0] && trails[0].pointBehind(0, this.airP)) {
        const s = this.airP.x * side.dir[0] + this.airP.y * side.dir[1] + this.airP.z * side.dir[2];
        const k = smoothstep(-side.soft, side.soft, s);
        const plus = rgb(side.plus);
        const minus = rgb(side.minus);
        add(0, [minus[0] + (plus[0] - minus[0]) * k, minus[1] + (plus[1] - minus[1]) * k, minus[2] + (plus[2] - minus[2]) * k], L.heart);
      }
    } else if (head === 'flame') {
      FLAME.looks.forEach((look, i) => add(i, rgb(look.fill), this.burning[i] * L.flame));
    }
    this.renderer.getDrawingBufferSize(this.size);
    this.backdrop.setPenLights(lights, L.radius, L.air, L.glint, this.size.x / Math.max(this.size.y, 1));
  }

  /** 鬼火回到初始：都隐藏、都点着、熄灭判定清空；keepOn = 仍在三体里（只是轨迹重来了） */
  private resetFlames(keepOn = false): void {
    for (const flame of this.flames) flame.reset();
    this.burning.fill(1);
    this.markerShown.fill(1);
    this.escapeFrom.fill(null);
    if (!keepOn) {
      this.trailLengths.fill(0);
      this.flamesOn = false;
    }
  }

  /**
   * 切换仪式里，场景中一个点的显现程度（0 … 1）：与轨迹着色器同一个口径（glowTrail.ts 的 reveal），
   * 按这个点投影到画布上的高度算，显现前沿扫到它的位置时才亮。不在仪式里时恒为 1。
   * 角色按整段时间的进度淡入会比轨迹早亮（前沿还在画面下半时，笔头在上半，角色已经浮在雾里了）。
   */
  private revealAt(world: THREE.Vector3): number {
    if (!this.revealing) return 1;
    const front = glowReveal.value.x;
    const soft = glowReveal.value.y;
    const y = this.pen.copy(world).project(this.camera).y * 0.5 + 0.5;
    return 1 - smoothstep(front - soft, front, y);
  }

  /** 拖参数清空轨迹之前调用：旧轨迹碎成余烬 */
  shatterFrom(trails: readonly TrailPointSource[]): void {
    if (!this.active) return;
    this.shatter.burst(performance.now() / 1000, trails);
  }

  /** 渲染一帧：皮肤开且辉光开时走后期合成，否则直出 */
  render(): void {
    if (this.active) {
      glowDepthCenter.value = this.camera.position.length();
      this.updateFogLight();
      if (this.glow) {
        this.postfx.setSphereClip(this.orb.object.visible ? ORB.radius : 0, this.camera);
        this.postfx.render();
        return;
      }
    }
    this.renderer.render(this.scene, this.camera);
  }

  /** 雾的光心：原点（吸引子中心）投影到屏幕，再往下挪 FOG.light.offsetY */
  private updateFogLight(): void {
    this.camera.updateMatrixWorld();
    this.center.set(0, 0, 0).project(this.camera);
    this.renderer.getSize(this.size);
    this.fog.setLight(this.center.x * 0.5 + 0.5, this.center.y * 0.5 + 0.5 - FOG.light.offsetY, this.size.x / this.size.y);
  }

  private syncGain(): void {
    glowGain.value = this.glow ? TRAIL_GLOW.gain.glow : TRAIL_GLOW.gain.flat;
  }

  /** 自动降级：加载（或开关）后 warmupSeconds 秒起算，每 windowSeconds 秒量一次帧率，连续 badWindows 次低于 minFps 关辉光 */
  private guard(time: number, elapsed: number): void {
    const g = GLOW_GUARD;
    if (!this.glow) return;
    if (this.guardStart === null) {
      this.guardStart = time;
      this.windowStart = time;
      this.windowFrames = 0;
      this.badWindows = 0;
      return;
    }
    // 预热期、或标签页切回后的一次长停顿，都不算
    if (time - this.guardStart < g.warmupSeconds || elapsed > 0.5) {
      this.windowStart = time;
      this.windowFrames = 0;
      return;
    }
    this.windowFrames += 1;
    const span = time - this.windowStart;
    if (span < g.windowSeconds) return;
    const fps = this.windowFrames / span;
    this.windowStart = time;
    this.windowFrames = 0;
    this.badWindows = fps < g.minFps ? this.badWindows + 1 : 0;
    if (this.badWindows >= g.badWindows) {
      console.info(
        `[Ghost Attractors] 帧率连续 ${g.badWindows} 秒低于 ${g.minFps}（最近一秒 ${fps.toFixed(1)} fps），已自动关闭辉光。`,
      );
      this.setGlow(false, true);
    }
  }
}

/** 把 theme.ts 的界面颜色与字体写成 CSS 变量（index.html 里 body[data-skin='haunted'] 下的样式引用） */
function writeCssVariables(): void {
  const vars: Record<string, string> = {
    '--g-bg': PALETTE.voidPurple,
    '--g-glass': css(UI.glass.color, UI.glass.alpha),
    '--g-blur': `${UI.glass.blurPx}px`,
    '--g-border': css(UI.border.color, UI.border.alpha),
    '--g-border-active': css(UI.border.color, UI.border.activeAlpha),
    '--g-text': UI.text,
    '--g-dim': UI.dim,
    '--g-bright': UI.bright,
    '--g-accent': UI.accent,
    '--g-accent-soft': UI.accentSoft,
    '--g-accent-glow': css(UI.accent, 0.45),
    '--g-accent-wash': css(UI.accent, 0.12),
    '--g-purple': UI.purple,
    '--g-purple-glow': css(UI.titleGlow, 0.6),
    '--g-wash': css(UI.purple, 0.18),
    '--g-faint': css(UI.purple, 0.06),
    '--g-track': css(UI.bright, 0.14),
    '--g-shadow': css(UI.shadow.color, UI.shadow.alpha),
    '--g-title-font': UI.titleFont,
    '--g-body-font': UI.bodyFont,
    '--g-serif-font': UI.serifFont,
  };
  const root = document.documentElement.style;
  for (const [name, value] of Object.entries(vars)) root.setProperty(name, value);
}
