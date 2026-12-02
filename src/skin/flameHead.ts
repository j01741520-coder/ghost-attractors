import * as THREE from 'three';
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { TrailPointSource } from '../trail';
import { lineMaterial, lookUniforms, RENDER_ORDER, SHADE_ORDER, segmentsGeometry, type LookUniforms } from './butterfly';
import { glowFill } from './penShapes';
import { FLAME as F, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 三体的笔头：鬼火（haunted-rollout 第 8 步，口径与参数见 theme.ts 的 FLAME）。每颗星一团。
 * 火头是罩住标记点的半圆，火尾沿这颗星最近 FLAME.tailSteps 步走过的路往后拖（走得快就长），两侧边缘按真实时间闪动；
 * 外焰、内焰两圈发光线，加一层中间亮、边上淡的发光膜。标记点（青白色，由 Simulation 画）就是火芯，这里不画。
 * 只读轨迹缓冲，不碰积分状态。几何直接用场景坐标（每帧原地改顶点），火身所在的平面与视线垂直。
 * 熄灭（被甩出去、再也回不来）由 HauntedSkin 判定，这里只按传进来的燃烧程度变小、乱闪、变暗。
 * ------------------------------------------------------------------ */

const TAU = Math.PI * 2;
type FlameLook = (typeof F.looks)[number];
type ColorRamp = { readonly inner: string; readonly rim: string; readonly tip: string };
type LineStyle = { readonly halo: { readonly widthPx: number; readonly alpha: number }; readonly core: { readonly widthPx: number; readonly alpha: number } };

const P = F.points;
const CAP = F.capSegments;
/** 轮廓一圈的点数：火头半圆 CAP + 1 个（左 → 前 → 右）、右侧往后 P − 2 个、火尾尖 1 个、左侧往前 P − 2 个 */
const RING = CAP + 1 + 2 * (P - 2) + 1;
/** 发光膜的顶点数：每个取样处左、中、右三个，再加火头半圆 CAP + 1 个 */
const FILL_VERTS = 3 * P + CAP + 1;

/** 轮廓上第 j 个点沿火尾的位置 s（0 = 火头、1 = 火尾尖），与 ringPoints 的排法一致 */
function ringS(j: number): number {
  if (j <= CAP) return 0;
  const k = j - CAP; // 右侧与火尾尖：k = 1 … P − 1；左侧：k = P … 2P − 3，对应取样序号 2(P − 1) − k
  return k <= P - 1 ? k / (P - 1) : (2 * (P - 1) - k) / (P - 1);
}

/** 一圈闭合轮廓的发光线几何：顶点参数 (颜色位置 u, 种类 0, 亮度比例 e)，u = e = 1 − s（火头最热最亮） */
function ringGeometry(): LineSegmentsGeometry {
  const par: number[] = [];
  for (let j = 0; j < RING; j++) {
    for (const s of [ringS(j), ringS((j + 1) % RING)]) par.push(1 - s, 0, 1 - s);
  }
  return segmentsGeometry(new Array<number>(RING * 6).fill(0), par);
}

/** 发光膜几何：顶点排法 [左 k、中 k、右 k]（k = 0 … P − 1），之后是火头半圆；透明度中间高、边上低、越往火尾越淡 */
function flameFillGeometry(): THREE.BufferGeometry {
  const alpha: number[] = [];
  for (let k = 0; k < P; k++) {
    const s = k / (P - 1);
    const edge = F.fill.edgeAlpha * (1 - s);
    alpha.push(edge, F.fill.centerAlpha * (1 - s) ** 1.2, edge);
  }
  for (let c = 0; c <= CAP; c++) alpha.push(F.fill.edgeAlpha);
  const index: number[] = [];
  for (let k = 0; k < P - 1; k++) {
    const [l0, c0, r0, l1, c1, r1] = [3 * k, 3 * k + 1, 3 * k + 2, 3 * k + 3, 3 * k + 4, 3 * k + 5];
    index.push(l0, c0, l1, c0, c1, l1, c0, r0, c1, r0, r1, c1);
  }
  for (let c = 0; c < CAP; c++) index.push(1, 3 * P + c, 3 * P + c + 1);
  const g = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(FILL_VERTS * 3), 3);
  pos.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', pos);
  g.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alpha, 1));
  g.setIndex(index);
  return g;
}

/** 数学平面上的点或速度 */
export type Vec2 = readonly [number, number];

/** 三颗星里「被甩在外面的那一颗」相对另两颗的读数（数学单位） */
export interface EscapeReading {
  /** 两两距离最近的那一对之外的那颗星（下标） */
  readonly third: number;
  /** 它到那一对质心的距离 */
  readonly distance: number;
  /** 它相对那一对质心的能量 ½μ|Δv|² − G·m·M/d（μ = m·M/(m + M)）；> 0 = 束缚不住，再也回不来 */
  readonly energy: number;
  /** 是否正在远离那一对的质心 */
  readonly receding: boolean;
}

/** 纯函数：按三颗星的位置、速度、质量算「被甩在外面的那一颗」的读数（数学单位） */
export function escapeReading(pos: readonly Vec2[], vel: readonly Vec2[], masses: readonly number[], G: number): EscapeReading {
  const d = (a: number, b: number): number => Math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]);
  let pair: readonly [number, number, number] = [0, 1, 2];
  for (const q of [[0, 2, 1], [1, 2, 0]] as const) if (d(q[0], q[1]) < d(pair[0], pair[1])) pair = q;
  const [j, k, i] = pair;
  const M = masses[j] + masses[k];
  const cx = (masses[j] * pos[j][0] + masses[k] * pos[k][0]) / M;
  const cy = (masses[j] * pos[j][1] + masses[k] * pos[k][1]) / M;
  const vx = (masses[j] * vel[j][0] + masses[k] * vel[k][0]) / M;
  const vy = (masses[j] * vel[j][1] + masses[k] * vel[k][1]) / M;
  const dx = pos[i][0] - cx;
  const dy = pos[i][1] - cy;
  const ux = vel[i][0] - vx;
  const uy = vel[i][1] - vy;
  const distance = Math.hypot(dx, dy);
  const mu = (masses[i] * M) / (masses[i] + M);
  const energy = 0.5 * mu * (ux * ux + uy * uy) - (G * masses[i] * M) / distance;
  return { third: i, distance, energy, receding: dx * ux + dy * uy > 0 };
}

export class FlameHead {
  /** 放到场景里的根节点（单位变换）：线和膜的顶点都是场景坐标 */
  readonly object = new THREE.Group();
  /** 火头中心（场景坐标，即这颗星的位置）；切换仪式里按它所在的屏幕高度算显现程度 */
  readonly anchor = new THREE.Vector3();
  private readonly outerU = lookUniforms();
  private readonly innerU = lookUniforms();
  private readonly outerGeometry = ringGeometry();
  private readonly innerGeometry = ringGeometry();
  private readonly fillGeometry = flameFillGeometry();
  private readonly glow: THREE.ShaderMaterial;
  private readonly materials: THREE.Material[] = [];
  /** 从轨迹读出的最近一段路（最多 tailSteps + 1 个点，再加一个补直用的点）、沿路的累计长度、实际点数 */
  private readonly path: THREE.Vector3[] = Array.from({ length: F.tailSteps + 2 }, () => new THREE.Vector3());
  private readonly along = new Float32Array(F.tailSteps + 2);
  private pathCount = 0;
  /** 火尾中心线：P 个取样点（场景坐标）与每处的侧向单位向量（视线 × 前进方向） */
  private readonly centre: THREE.Vector3[] = Array.from({ length: P }, () => new THREE.Vector3());
  private readonly side: THREE.Vector3[] = Array.from({ length: P }, () => new THREE.Vector3());
  private readonly ring: THREE.Vector3[] = Array.from({ length: RING }, () => new THREE.Vector3());
  private readonly forward = new THREE.Vector3(1, 0, 0);
  private readonly view = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly cPoint = new THREE.Vector3();
  private readonly cSide = new THREE.Vector3();
  private readonly p = { x: 0, y: 0, z: 0 };
  /** 累计秒数（闪动用）、切换仪式里的显现进度、燃烧程度（1 = 正常，0 = 熄完） */
  private time = 0;
  private presence = 1;
  private burning = 1;

  /** seed：每团的序号，用来错开闪动的相位 */
  constructor(
    look: FlameLook,
    private readonly seed: number,
  ) {
    const setLook = (u: LookUniforms, ramp: ColorRamp): void => {
      u.uInner.value.set(...rgb(ramp.inner));
      u.uRim.value.set(...rgb(ramp.rim));
      u.uTip.value.set(...rgb(ramp.tip));
      u.uBody.value.set(...rgb(ramp.rim));
      u.uCenter.value = F.tailLight;
      u.uLightRamp.value.set(0, 1);
    };
    setLook(this.outerU, look.outer);
    setLook(this.innerU, look.inner);
    this.glow = glowFill(look.fill, F.fill.intensity);
    this.materials.push(this.glow);

    const add = (obj: THREE.Object3D, order: number): void => {
      obj.frustumCulled = false;
      obj.renderOrder = order;
      this.object.add(obj);
    };
    add(new THREE.Mesh(this.fillGeometry, this.glow), SHADE_ORDER + 0.5);
    const lines = (g: LineSegmentsGeometry, u: LookUniforms, style: LineStyle): void => {
      const halo: LineMaterial = lineMaterial(true, style.halo.widthPx, style.halo.alpha, u);
      const core: LineMaterial = lineMaterial(false, style.core.widthPx, style.core.alpha, u);
      this.materials.push(halo, core);
      add(new LineSegments2(g, halo), RENDER_ORDER);
      add(new LineSegments2(g, core), RENDER_ORDER);
    };
    lines(this.outerGeometry, this.outerU, F.outer);
    lines(this.innerGeometry, this.innerU, F.innerLine);
    this.object.visible = false;
  }

  /** 切换仪式里随显现前沿淡入（0 … 1）；在 update 之后调用（要用 update 算好的 anchor） */
  setPresence(f: number): void {
    this.presence = Math.min(Math.max(f, 0), 1);
    this.applyLight();
  }

  /** 亮度 = 显现进度 × 燃烧程度；熄的时候乱闪（两个不成比例的频率相乘，按真实时间），正常燃烧时不闪 */
  private applyLight(): void {
    const b = this.burning;
    const t = this.time;
    const flutter = 0.5 + 0.5 * Math.sin(TAU * 7.3 * t + this.seed) * Math.sin(TAU * 3.1 * t + 2 * this.seed);
    const light = this.presence * b * (1 - F.escape.sputter * (1 - b) * flutter);
    this.outerU.uLight.value = F.outer.intensity * light;
    this.innerU.uLight.value = F.innerLine.intensity * light;
    this.glow.uniforms.uLight.value = F.fill.intensity * light;
    this.object.visible = this.drawn && light > 0;
  }

  /** 本帧有没有画出形状（没有轨迹点、熄完时为 false） */
  private drawn = false;

  /**
   * 每帧调用（渲染之前）。source = 这颗星的轨迹（null 或还没有点时隐藏）；dt = 本帧真实时长（秒）；
   * burning = 燃烧程度（1 = 正常，0 = 熄完；由 HauntedSkin 按「被甩出去、再也回不来」算）。
   */
  update(dt: number, source: TrailPointSource | null, camera: THREE.Camera, burning: number): void {
    const b = Math.min(Math.max(burning, 0), 1);
    this.burning = b;
    if (!source || source.length < 1 || b <= 0 || !this.readPath(source)) {
      this.drawn = false;
      this.object.visible = false;
      return;
    }
    this.time += Math.min(Math.max(dt, 0), 0.1);
    camera.getWorldDirection(this.view);
    this.buildCentre();

    const E = F.escape;
    const radius = F.headRadius * (E.shrink + (1 - E.shrink) * b);
    // 熄的时候闪得更乱：振幅最多翻倍
    const agitation = 2 - b;
    this.writeRing(this.outerGeometry, radius, 1, agitation, 0);
    this.writeRing(this.innerGeometry, radius * F.inner.radius, F.inner.length, agitation, 1);
    this.writeFill(radius, agitation);
    this.drawn = true;
    this.applyLight();
  }

  /** 读最近一段路（从最新点往回，最多 tailSteps 步、最长 maxLength，太短时往身后补直）；没有点时返回 false */
  private readPath(source: TrailPointSource): boolean {
    if (!source.pointBehind(0, this.p)) return false;
    this.path[0].set(this.p.x, this.p.y, this.p.z);
    this.anchor.copy(this.path[0]);
    this.along[0] = 0;
    let count = 1;
    const n = Math.min(F.tailSteps, source.length - 1);
    for (let i = 1; i <= n && source.pointBehind(i, this.p); i++) {
      const q = this.path[count].set(this.p.x, this.p.y, this.p.z);
      const prev = this.path[count - 1];
      const seg = q.distanceTo(prev);
      const total = this.along[count - 1] + seg;
      if (total >= F.maxLength && seg > 0) {
        q.lerpVectors(prev, q, (F.maxLength - this.along[count - 1]) / seg);
        this.along[count++] = F.maxLength;
        break;
      }
      this.along[count++] = total;
    }
    // 前进方向：最新点减去往回第一个离得开的点；一个都没有时沿用上一帧的方向
    for (let i = 1; i < count; i++) {
      this.tmp.subVectors(this.path[0], this.path[i]);
      if (this.tmp.lengthSq() > 1e-10) {
        this.forward.copy(this.tmp).normalize();
        break;
      }
    }
    const length = this.along[count - 1];
    if (length < F.minLength) {
      // 沿最后一段的方向（没有就沿前进方向）往身后补到最短长度
      const last = this.path[count - 1];
      this.tmp.copy(this.forward);
      if (count >= 2) {
        this.tmp2.subVectors(this.path[count - 2], last);
        if (this.tmp2.lengthSq() > 1e-10) this.tmp.copy(this.tmp2).normalize();
      }
      this.path[count].copy(last).addScaledVector(this.tmp, -(F.minLength - length));
      this.along[count++] = F.minLength;
    }
    this.pathCount = count;
    return true;
  }

  /** 按路长等分取 P 个中心线点，算每处的侧向（视线 × 前进方向），再让火尾整体左右摆 */
  private buildCentre(): void {
    const total = this.along[this.pathCount - 1];
    let seg = 1;
    for (let k = 0; k < P; k++) {
      const target = (total * k) / (P - 1);
      while (seg < this.pathCount - 1 && this.along[seg] < target) seg++;
      const a = this.along[seg - 1];
      const b = this.along[seg];
      const f = b > a ? Math.min(Math.max((target - a) / (b - a), 0), 1) : 0;
      this.centre[k].lerpVectors(this.path[seg - 1], this.path[seg], f);
    }
    for (let k = 0; k < P; k++) {
      if (k === 0) this.tmp.copy(this.forward);
      else this.tmp.subVectors(this.centre[k - 1], this.centre[Math.min(k + 1, P - 1)]);
      this.side[k].crossVectors(this.view, this.tmp);
      if (this.side[k].lengthSq() > 1e-12) this.side[k].normalize();
      else if (k > 0) this.side[k].copy(this.side[k - 1]);
      else this.side[k].set(0, 0, 1);
    }
    const FL = F.flicker;
    const swing = FL.sway * F.headRadius * Math.sin(TAU * FL.swayHz * this.time + this.seed * 0.8);
    for (let k = 1; k < P; k++) {
      const s = k / (P - 1);
      this.centre[k].addScaledVector(this.side[k], swing * s * s);
    }
  }

  /** 中心线上 s 处（0 … 1，在取样点之间线性插值）的点与侧向 */
  private centreAt(s: number, outPoint: THREE.Vector3, outSide: THREE.Vector3): void {
    const x = Math.min(Math.max(s, 0), 1) * (P - 1);
    const i = Math.min(Math.floor(x), P - 2);
    const f = x - i;
    outPoint.lerpVectors(this.centre[i], this.centre[i + 1], f);
    outSide.lerpVectors(this.side[i], this.side[i + 1], f).normalize();
  }

  /** 火身一侧在 s 处的半宽（含闪动）：sign = +1 右侧、−1 左侧；layer = 0 外焰、1 内焰（相位错开） */
  private halfWidth(radius: number, s: number, sign: number, agitation: number, layer: number): number {
    const FL = F.flicker;
    const hz = sign > 0 ? FL.hz[0] : FL.hz[1];
    const phase = this.seed * (sign > 0 ? 1.7 : 2.9) + layer * 1.3 + (sign > 0 ? 0 : 1);
    const hz2 = sign > 0 ? FL.hz2[0] : FL.hz2[1];
    const wave = FL.amp * Math.sin(TAU * (FL.waves * s - hz * this.time) + phase);
    const wave2 = FL.amp2 * Math.sin(TAU * (FL.waves2 * s - hz2 * this.time) + 2.1 * phase + 0.5);
    return Math.max(radius * (1 - s) ** F.widthPower * (1 + agitation * s ** 0.8 * (wave + wave2)), 0);
  }

  /** 火头半圆上第 c 个点（c = 0 在左、CAP / 2 在正前、CAP 在右） */
  private capPoint(c: number, radius: number, out: THREE.Vector3): THREE.Vector3 {
    const th = -Math.PI / 2 + (Math.PI * c) / CAP;
    return out
      .copy(this.centre[0])
      .addScaledVector(this.forward, Math.cos(th) * radius)
      .addScaledVector(this.side[0], Math.sin(th) * radius);
  }

  /** 一圈轮廓的点（RING 个，复用同一组向量）：火头半圆 → 右侧往后 → 火尾尖 → 左侧往前；lengthFrac = 占中心线的长度比例 */
  private ringPoints(radius: number, lengthFrac: number, agitation: number, layer: number): readonly THREE.Vector3[] {
    const ring = this.ring;
    let j = 0;
    for (let c = 0; c <= CAP; c++) this.capPoint(c, radius, ring[j++]);
    for (let k = 1; k <= P - 1; k++) {
      const s = k / (P - 1);
      this.centreAt(s * lengthFrac, this.cPoint, this.cSide);
      const w = k < P - 1 ? this.halfWidth(radius, s, 1, agitation, layer) : 0;
      ring[j++].copy(this.cPoint).addScaledVector(this.cSide, w);
    }
    for (let k = P - 2; k >= 1; k--) {
      const s = k / (P - 1);
      this.centreAt(s * lengthFrac, this.cPoint, this.cSide);
      ring[j++].copy(this.cPoint).addScaledVector(this.cSide, -this.halfWidth(radius, s, -1, agitation, layer));
    }
    return ring;
  }

  /** 把一圈轮廓写进发光线几何（闭合：最后一点连回第一点） */
  private writeRing(geometry: LineSegmentsGeometry, radius: number, lengthFrac: number, agitation: number, layer: number): void {
    const ring = this.ringPoints(radius, lengthFrac, agitation, layer);
    const data = (geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute).data as THREE.InterleavedBuffer;
    const buf = data.array as Float32Array;
    let o = 0;
    for (let j = 0; j < RING; j++) {
      const a = ring[j];
      const b = ring[(j + 1) % RING];
      buf[o++] = a.x;
      buf[o++] = a.y;
      buf[o++] = a.z;
      buf[o++] = b.x;
      buf[o++] = b.y;
      buf[o++] = b.z;
    }
    data.needsUpdate = true;
  }

  /** 发光膜：每个取样处左、中、右三个点（与外焰轮廓同宽），再加火头半圆（与外焰的一样） */
  private writeFill(radius: number, agitation: number): void {
    const attr = this.fillGeometry.attributes.position as THREE.BufferAttribute;
    const buf = attr.array as Float32Array;
    let o = 0;
    const put = (v: THREE.Vector3): void => {
      buf[o++] = v.x;
      buf[o++] = v.y;
      buf[o++] = v.z;
    };
    for (let k = 0; k < P; k++) {
      const s = k / (P - 1);
      const c = this.centre[k];
      const wl = k < P - 1 ? this.halfWidth(radius, s, -1, agitation, 0) : 0;
      const wr = k < P - 1 ? this.halfWidth(radius, s, 1, agitation, 0) : 0;
      put(this.tmp.copy(c).addScaledVector(this.side[k], -wl));
      put(c);
      put(this.tmp.copy(c).addScaledVector(this.side[k], wr));
    }
    for (let c = 0; c <= CAP; c++) put(this.capPoint(c, radius, this.tmp));
    attr.needsUpdate = true;
  }

  /** 换系统、皮肤重开、预设重来时调用：先隐藏，下一帧按新轨迹重画 */
  reset(): void {
    this.drawn = false;
    this.burning = 1;
    this.object.visible = false;
    this.forward.set(1, 0, 0);
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    this.outerGeometry.dispose();
    this.innerGeometry.dispose();
    this.fillGeometry.dispose();
  }
}
