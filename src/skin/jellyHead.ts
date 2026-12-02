import * as THREE from 'three';
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { TrailPointSource } from '../trail';
import {
  lineMaterial,
  type LookUniforms,
  lookUniforms,
  RENDER_ORDER,
  SHADE_ORDER,
  segmentsGeometry,
  smoothstep,
} from './butterfly';
import { PenPose } from './penPose';
import { darkFill, fillGeometry, glowFill, glowFillGeometry, lineGeometry, type Pt } from './penShapes';
import { JELLY as J, ORB, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 相泽的笔头：球里的水母（haunted-rollout，口径与参数见 theme.ts 的 JELLY）。
 * 伞盖直立、面朝镜头，轨迹的最新点落在伞盖中央的灯芯（四叶草形的四个小环）上；裙边垂下一圈细触须，伞里垂下四条口腕。
 * 局部坐标（伞盖）：半宽 = 1，灯芯在原点，+y 朝上，+z 朝向镜头；裙边在 y = RIM_Y，伞顶在 RIM_Y + DOME_H。
 * 搏动取笔尖绕竖直轴的圈内位置（相泽方程里 d = 3.5 把转速钉死，每圈 180 步），强弱取笔尖的竖直速度；
 * 触须与口腕的每个点各自慢半拍地跟着目标点走（目标 = 从根垂下、带搏动波与缓摇的折线），所以会向身后拖开，
 * 但永远不会穿过伞盖。整只水母的所有点都夹在球内（ORB.radius − JELLY.wallMargin）。
 * 发光线和暗膜沿用蝴蝶的材质（butterfly.ts 导出的 lineMaterial 等）；伞的发光膜用 penShapes 的 glowFill。
 * ------------------------------------------------------------------ */

const TAU = Math.PI * 2;
const RIM_Y = -0.4;
const DOME_H = 0.85;
const LOBES = 8;
const LOBE_DEPTH = 0.07;

/** 伞顶：从左缘到右缘的半个超椭圆（p > 2 时肩更方），n 段 */
function dome(n: number, w: number, h: number, yBase: number, p: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = Math.PI * (1 - i / n);
    const c = Math.cos(t);
    const s = Math.sin(t);
    pts.push([w * Math.sign(c) * Math.abs(c) ** (2 / p), yBase + h * Math.abs(s) ** (2 / p)]);
  }
  return pts;
}

/** 裙边在 x 处的 y：8 个下垂的弧，弧与弧的接点在 y = RIM_Y */
function rimY(x: number): number {
  const u = ((x + 1) / 2) * LOBES;
  return RIM_Y - LOBE_DEPTH * Math.sin(Math.PI * (u - Math.floor(u)));
}

/** 裙边：从左到右，每个弧 6 段 */
function rimLine(): Pt[] {
  const pts: Pt[] = [];
  for (let l = 0; l < LOBES; l++) {
    for (let k = 0; k < 6; k++) {
      const x = -1 + (2 * (l + k / 6)) / LOBES;
      pts.push([x, rimY(x)]);
    }
  }
  pts.push([1, RIM_Y]);
  return pts;
}

/** 辐管：伞面上方位角 phi 处的一条经线（从裙边到伞顶），投影到屏幕上是一段椭圆弧 */
function canal(phiDeg: number): Pt[] {
  const phi = (phiDeg * Math.PI) / 180;
  const pts: Pt[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = (i / 14) * (Math.PI / 2) * 0.96;
    pts.push([0.93 * Math.sin(phi) * Math.cos(t), RIM_Y + 0.02 + (DOME_H - 0.04) * Math.sin(t)]);
  }
  return pts;
}

const OUTER = dome(48, 1, DOME_H, RIM_Y, 2.4);
const INNER = dome(40, 0.83, DOME_H * 0.8, RIM_Y + 0.03, 2.4);
const RIM = rimLine();
const CANALS = [-60, -30, 0, 30, 60].map(canal);
/** 椭圆（n 段，闭合折线） */
function ellipse(cx: number, cy: number, rx: number, ry: number, n: number): Pt[] {
  return Array.from({ length: n + 1 }, (_, i): Pt => [cx + Math.cos((i / n) * TAU) * rx, cy + Math.sin((i / n) * TAU) * ry]);
}

/**
 * 灯芯：四个小椭圆环摆成十字（四叶草），笔尖落在十字中间的空当里。
 * 环与环之间留出空隙（1080p 上约 7 像素）：v1 的四个环互相叠着、每个只有约 7 像素宽，加上柔光叠成一团白光。
 */
const CLOVER: readonly (readonly Pt[])[] = (
  [
    [0, 0.18],
    [0.26, -0.02],
    [0, -0.22],
    [-0.26, -0.02],
  ] as const
).map(([x, y]) => ellipse(x, y, 0.12, 0.085, 20));
/** 暗膜与发光膜的外圈：伞顶（左 → 右）接裙边（右 → 左） */
const BELL_RING: readonly Pt[] = [...OUTER, ...RIM.slice(0, -1).reverse()];
/** 球内检查用的轮廓点（伞顶每隔 4 个点取一个、裙边每隔 3 个点取一个） */
const EXTENT: readonly Pt[] = [...OUTER.filter((_, i) => i % 4 === 0), ...RIM.filter((_, i) => i % 3 === 0)];

/** 一组从伞盖垂下的细线（触须或口腕）：每条 points 个点，位置是几何缓冲里原地改的 */
interface StrandParams {
  readonly points: number;
  readonly fan: number;
  readonly wave: number;
  readonly waveLag: number;
  readonly sway: number;
  readonly swaySeconds: number;
  readonly lagSeconds: number;
}

interface StrandContext {
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  /** 伞盖局部单位 → 场景单位 */
  readonly unit: number;
  /** 搏动在一圈里的位置（0 … 1） */
  readonly cycle: number;
  /** 累计秒数 */
  readonly time: number;
  /** 球内半径上限（场景单位） */
  readonly limit: number;
  /** 伞盖局部坐标的点 → 场景坐标（计入收缩与倾斜） */
  root(x: number, y: number, out: THREE.Vector3): THREE.Vector3;
}

interface StrandSpec {
  readonly x: number;
  readonly y: number;
  readonly length: number;
  readonly phase: number;
}

class StrandSet {
  readonly geometry: LineSegmentsGeometry;
  private readonly follow: Float32Array;
  private readonly target: Float32Array;
  private readonly buffer: Float32Array;
  private readonly data: THREE.InterleavedBuffer;
  private readonly tmp = new THREE.Vector3();

  constructor(
    private readonly specs: readonly StrandSpec[],
    private readonly params: StrandParams,
    /** 沿触须的亮度比例（s = 0 在根、1 在梢） */
    fade: (s: number) => number,
  ) {
    const n = specs.length;
    const points = params.points;
    this.follow = new Float32Array(n * points * 3);
    this.target = new Float32Array(n * points * 3);
    const segments = n * (points - 1);
    const par: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < points - 1; i++) {
        for (const s of [i / (points - 1), (i + 1) / (points - 1)]) par.push(1 - s, 0, fade(s));
      }
    }
    this.geometry = segmentsGeometry(new Array<number>(segments * 6).fill(0), par);
    const attr = this.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute;
    this.data = attr.data as THREE.InterleavedBuffer;
    this.buffer = this.data.array as Float32Array;
  }

  /** 每帧：算目标折线，各点按自己的滞后向目标走，夹进球内，写进几何缓冲。snap = 直接落到目标上（第一帧、跳了） */
  step(ctx: StrandContext, dt: number, snap: boolean): void {
    const { points } = this.params;
    const P = this.params;
    const tmp = this.tmp;
    let o = 0;
    for (let j = 0; j < this.specs.length; j++) {
      const sp = this.specs[j];
      ctx.root(sp.x, sp.y, tmp);
      let px = tmp.x;
      let py = tmp.y;
      let pz = tmp.z;
      const seg = (ctx.unit * sp.length) / (points - 1);
      const base = j * points * 3;
      this.target[base] = px;
      this.target[base + 1] = py;
      this.target[base + 2] = pz;
      for (let i = 1; i < points; i++) {
        const s = i / (points - 1);
        const psi =
          P.fan * sp.x * s +
          P.wave * s ** 1.2 * Math.sin(TAU * (ctx.cycle - P.waveLag * s) + sp.phase) +
          P.sway * s * Math.sin((TAU * ctx.time) / P.swaySeconds + sp.phase * 1.7 + 3 * s);
        const dx = Math.sin(psi) * seg;
        const dy = -Math.cos(psi) * seg;
        px += ctx.right.x * dx + ctx.up.x * dy;
        py += ctx.right.y * dx + ctx.up.y * dy;
        pz += ctx.right.z * dx + ctx.up.z * dy;
        const k = base + i * 3;
        this.target[k] = px;
        this.target[k + 1] = py;
        this.target[k + 2] = pz;
      }
      for (let i = 0; i < points; i++) {
        const k = base + i * 3;
        const tau = (P.lagSeconds * i) / (points - 1);
        const a = snap || tau < 1e-4 ? 1 : 1 - Math.exp(-dt / tau);
        for (let c = 0; c < 3; c++) this.follow[k + c] += (this.target[k + c] - this.follow[k + c]) * a;
        const d = Math.hypot(this.follow[k], this.follow[k + 1], this.follow[k + 2]);
        if (d > ctx.limit) {
          const f = ctx.limit / d;
          this.follow[k] *= f;
          this.follow[k + 1] *= f;
          this.follow[k + 2] *= f;
        }
      }
      for (let i = 0; i < points - 1; i++) {
        const a = base + i * 3;
        this.buffer[o++] = this.follow[a];
        this.buffer[o++] = this.follow[a + 1];
        this.buffer[o++] = this.follow[a + 2];
        this.buffer[o++] = this.follow[a + 3];
        this.buffer[o++] = this.follow[a + 4];
        this.buffer[o++] = this.follow[a + 5];
      }
    }
    this.data.needsUpdate = true;
  }
}

/** 触须与口腕：长度在 [lo, hi] 之间错开（按序号取固定的伪随机），相位各不相同 */
function strandSpecs(count: number, xs: (i: number) => number, ys: (x: number) => number, length: readonly [number, number]): StrandSpec[] {
  return Array.from({ length: count }, (_, i) => {
    const x = xs(i);
    const r = 0.5 + 0.5 * Math.sin(i * 2.399 + 0.7);
    return { x, y: ys(x), length: length[0] + (length[1] - length[0]) * r, phase: i * 1.37 };
  });
}

export class JellyHead {
  /** 放到场景里的根节点（单位变换）：伞盖是它的子节点，触须与口腕的线直接用场景坐标 */
  readonly object = new THREE.Group();
  /** 整只水母的锚点（场景坐标；灯芯所在，已按球内修正）；切换仪式里按它所在的屏幕高度算显现程度 */
  readonly anchor = new THREE.Vector3();
  private readonly bell = new THREE.Group();
  private readonly bellU = lookUniforms();
  private readonly canalU = lookUniforms();
  private readonly cloverU = lookUniforms();
  private readonly tentacleU = lookUniforms();
  private readonly armU = lookUniforms();
  private readonly shade = darkFill(J.shade.color, J.shade.alpha);
  private readonly glow = glowFill(J.glow.color, J.glow.intensity);
  private readonly materials: THREE.Material[] = [this.shade, this.glow];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly tentacles: StrandSet;
  private readonly arms: StrandSet;
  private readonly pose = new PenPose();

  /** 伞的收缩量（−open … 1）与按它算的宽高比例 */
  private c = 0;
  private sx = 1;
  private sy = 1;
  /** 倾斜角（弧度，逆时针为正） */
  private lean = 0;
  /** 搏动在一圈里的位置（0 … 1）与累计秒数 */
  private cycle = 0;
  private time = 0;
  /** 切换仪式里的显现进度（0 … 1） */
  private presence = 1;
  private hasStrands = false;
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly tmp = new THREE.Vector3();
  private readonly leanQ = new THREE.Quaternion();
  private readonly axisZ = new THREE.Vector3(0, 0, 1);
  private readonly ctx: StrandContext;

  constructor() {
    const setLook = (
      u: LookUniforms,
      look: { readonly inner: string; readonly rim: string; readonly tip: string },
      body: string,
      center: number,
      ramp?: readonly [number, number],
    ): void => {
      u.uCenter.value = center;
      u.uBodyLight.value = 1;
      u.uInner.value.set(...rgb(look.inner));
      u.uRim.value.set(...rgb(look.rim));
      u.uTip.value.set(...rgb(look.tip));
      u.uBody.value.set(...rgb(body));
      if (ramp) u.uLightRamp.value.set(ramp[0], ramp[1]);
    };
    // 伞轮廓满亮；辐管与内圈、触须、口腕按每个点的亮度比例 e 淡出（uCenter = 0、坡度 0 … 1：亮度 = smoothstep(0, 1, e)）
    setLook(this.bellU, J.look, J.look.rim, 1);
    setLook(this.canalU, J.look, J.look.rim, 0, [0, 1]);
    setLook(this.cloverU, J.look, J.clover.color, 1);
    setLook(this.tentacleU, J.tentacles.look, J.tentacles.look.rim, 0, [0, 1]);
    setLook(this.armU, J.arms.look, J.arms.look.rim, 0, [0, 1]);
    this.applyLight();

    const pair = (u: LookUniforms, halo: { widthPx: number; alpha: number }, core: { widthPx: number; alpha: number }): [LineMaterial, LineMaterial] => {
      const h = lineMaterial(true, halo.widthPx, halo.alpha, u);
      const c = lineMaterial(false, core.widthPx, core.alpha, u);
      this.materials.push(h, c);
      return [h, c];
    };
    const add = (parent: THREE.Object3D, obj: THREE.Object3D, order = RENDER_ORDER): void => {
      obj.frustumCulled = false;
      obj.renderOrder = order;
      parent.add(obj);
    };
    const lines = (
      parent: THREE.Object3D,
      g: LineSegmentsGeometry,
      materials: readonly [LineMaterial, LineMaterial],
    ): void => {
      add(parent, new LineSegments2(g, materials[0]));
      add(parent, new LineSegments2(g, materials[1]));
    };
    const bellLook = pair(this.bellU, J.halo, J.core);
    const canalLook = pair(this.canalU, J.halo, J.core);
    const cloverLook = pair(this.cloverU, J.clover.halo, J.clover.core);
    const keep = <T extends LineSegmentsGeometry | THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };

    // 伞：暗膜 → 发光膜 → 辐管与内圈 → 外轮廓与裙边 → 灯芯
    const height = (p: Pt): number => (p[1] - RIM_Y) / (DOME_H + 0.05);
    add(this.bell, new THREE.Mesh(keep(fillGeometry([0, 0.05], BELL_RING, true)), this.shade), SHADE_ORDER);
    add(
      this.bell,
      new THREE.Mesh(
        keep(glowFillGeometry([0, 0.05], BELL_RING, true, J.glow.centerAlpha, () => J.glow.edgeAlpha)),
        this.glow,
      ),
      SHADE_ORDER + 0.5,
    );
    lines(this.bell, keep(lineGeometry(CANALS, 0, { u: height, e: J.canal })), canalLook);
    lines(this.bell, keep(lineGeometry([INNER], 0, { u: height, e: 0.75 })), canalLook);
    lines(this.bell, keep(lineGeometry([OUTER, RIM], 0, { u: height })), bellLook);
    lines(this.bell, keep(lineGeometry(CLOVER, 1)), cloverLook);
    this.object.add(this.bell);

    // 触须：从裙边垂下，根在裙边的弧接点附近；口腕：从伞里垂下，粗、暖、摆得厉害
    const T = J.tentacles;
    this.tentacles = new StrandSet(
      strandSpecs(T.count, (i) => -0.95 + (1.9 * i) / (T.count - 1), (x) => rimY(x) - 0.01, T.length),
      T,
      (s) => (1 - s) ** 1.1,
    );
    const A = J.arms;
    this.arms = new StrandSet(
      strandSpecs(A.count, (i) => -0.21 + (0.42 * i) / (A.count - 1), () => -0.22, A.length),
      A,
      (s) => (1 - s) ** 0.9,
    );
    this.geometries.push(this.tentacles.geometry, this.arms.geometry);
    lines(this.object, this.tentacles.geometry, pair(this.tentacleU, T.halo, T.core));
    lines(this.object, this.arms.geometry, pair(this.armU, A.halo, A.core));

    const self = this;
    this.ctx = {
      right: this.right,
      up: this.up,
      get unit(): number {
        return J.scale;
      },
      get cycle(): number {
        return self.cycle;
      },
      get time(): number {
        return self.time;
      },
      limit: ORB.radius - J.wallMargin,
      root: (x, y, out) => this.bellPoint(x, y, out),
    };
    this.object.visible = false;
  }

  /** 伞盖局部坐标的点 → 场景坐标：按当前收缩（sx、sy）缩放、按倾斜转动，再放到锚点上 */
  private bellPoint(lx: number, ly: number, out: THREE.Vector3): THREE.Vector3 {
    const c = Math.cos(this.lean);
    const s = Math.sin(this.lean);
    const x = (lx * this.sx * c - ly * this.sy * s) * J.scale;
    const y = (lx * this.sx * s + ly * this.sy * c) * J.scale;
    return out.copy(this.anchor).addScaledVector(this.right, x).addScaledVector(this.up, y);
  }

  /** 把锚点往球心挪，直到伞盖的所有轮廓点都在球内（最多迭代 3 次） */
  private fitInside(): void {
    const limit = ORB.radius - J.wallMargin;
    const tmp = this.tmp;
    for (let it = 0; it < 3; it++) {
      let worst = 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (const [lx, ly] of EXTENT) {
        this.bellPoint(lx, ly, tmp);
        const d = tmp.length();
        if (d - limit > worst) {
          worst = d - limit;
          nx = tmp.x / d;
          ny = tmp.y / d;
          nz = tmp.z / d;
        }
      }
      if (worst <= 0) break;
      this.anchor.x -= nx * worst;
      this.anchor.y -= ny * worst;
      this.anchor.z -= nz * worst;
    }
  }

  /** 亮度与膜的浓淡：随显现进度淡入，灯芯随收缩更亮 */
  private applyLight(): void {
    const k = this.presence;
    this.bellU.uLight.value = J.intensity * k;
    this.canalU.uLight.value = J.intensity * k;
    this.cloverU.uLight.value = J.clover.intensity * (1 + J.clover.flare * Math.max(this.c, 0)) * k;
    this.tentacleU.uLight.value = J.tentacles.intensity * k;
    this.armU.uLight.value = J.arms.intensity * k;
    this.glow.uniforms.uLight.value = J.glow.intensity * k;
    this.shade.uniforms.uAlpha.value = J.shade.alpha * k;
  }

  /** 切换仪式里随显现进度淡入（0 … 1）：线、发光膜和暗膜一起淡，免得黑影先于轨迹出现 */
  setPresence(f: number): void {
    this.presence = Math.min(Math.max(f, 0), 1);
    this.applyLight();
  }

  /** 水母照到球面上的光的权重：随搏动一明一暗、随显现进度淡入；水母没显示时为 0 */
  get orbWeight(): number {
    if (!this.object.visible) return 0;
    return J.orbLight.weight * (1 + J.orbLight.flare * Math.max(this.c, 0)) * this.presence;
  }

  /**
   * 每帧调用（渲染之前）。source = 水母跟的轨迹（null 时隐藏）；dt = 本帧真实时长（秒）；
   * stepPhase = 不足一步的累计进度；stepsPerSecond = 当前推进速率；viewWidthPx / viewHeightPx = 画布 CSS 尺寸。
   */
  update(
    dt: number,
    source: TrailPointSource | null,
    stepPhase: number,
    stepsPerSecond: number,
    camera: THREE.PerspectiveCamera,
    viewWidthPx: number,
    viewHeightPx: number,
  ): void {
    const pose = this.pose;
    if (!pose.update(source, dt, stepPhase, stepsPerSecond, camera, viewWidthPx, viewHeightPx)) {
      this.object.visible = false;
      return;
    }
    const step = Math.min(Math.max(dt, 0), 0.1);
    this.time += step;
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);

    // 倾斜：往屏幕上水平前进的方向歪（右行 = 顺时针 = 负角）
    const L = J.lean;
    const fx = pose.forward.dot(this.right);
    const fy = pose.forward.dot(this.up);
    const n = Math.hypot(fx, fy);
    const goalLean = n > 1e-4 ? (-(L.maxDeg * Math.PI) / 180) * (fx / n) * smoothstep(L.speedPx[0], L.speedPx[1], pose.speedPx) : 0;
    this.lean = pose.jumped ? goalLean : this.lean + (goalLean - this.lean) * (1 - Math.exp(-step / L.seconds));

    // 搏动：圈内位置取笔尖绕竖直轴的角度（场景 x、z），强弱取竖直速度；下落时伞张得比放开时更宽
    const P = J.pulse;
    const lap = Math.atan2(pose.pos.z, pose.pos.x) / TAU;
    this.cycle = lap - Math.floor(lap);
    const wave =
      this.cycle < P.contractPart
        ? smoothstep(0, P.contractPart, this.cycle)
        : 1 - smoothstep(P.contractPart, 1, this.cycle);
    const strength = P.minStrength + (1 - P.minStrength) * smoothstep(P.rise[0], P.rise[1], pose.rise);
    const goal = strength * wave - P.open * smoothstep(0.01, 0.06, -pose.rise);
    this.c = pose.jumped ? goal : this.c + (goal - this.c) * (1 - Math.exp(-step / P.smoothSeconds));
    this.sx = 1 - P.width * this.c;
    this.sy = 1 + P.height * this.c;

    // 锚点与伞盖
    this.anchor.copy(pose.pos);
    this.fitInside();
    this.bell.position.copy(this.anchor);
    this.leanQ.setFromAxisAngle(this.axisZ, this.lean);
    this.bell.quaternion.copy(camera.quaternion).multiply(this.leanQ);
    this.bell.scale.set(J.scale * this.sx, J.scale * this.sy, J.scale);

    // 触须与口腕
    const snap = pose.jumped || !this.hasStrands;
    this.tentacles.step(this.ctx, step, snap);
    this.arms.step(this.ctx, step, snap);
    this.hasStrands = true;

    this.applyLight();
    this.object.visible = true;
  }

  /** 皮肤重新打开、换了笔头种类时调用：下一帧直接落到轨迹头上 */
  reset(): void {
    this.pose.reset();
    this.hasStrands = false;
    this.c = 0;
    this.object.visible = false;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
