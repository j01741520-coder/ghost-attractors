import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { TrailPointSource } from '../trail';
import { glowGain } from './glowTrail';
import { BUTTERFLY as B, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 笔头蝴蝶（2026-11-06，spec 见 .kiro/specs/lorenz-butterfly/）：
 * 轨迹最新点上一只发光蝴蝶。位置就是 RK4 的当前状态，头朝速度方向；它飞过的地方就是轨迹。
 *
 * 翅膀是 Fay 蝴蝶曲线（Temple H. Fay，Amer. Math. Monthly 96(5), 1989）：
 *   r(t) = e^{cos t} − 2cos 4t − sin⁵(t/12)，x = r·sin t，y = r·cos t，0 ≤ t ≤ 12π。
 * 局部坐标 +y 是头、+x 是右、+z 是背面。曲线按 x 正负拆成左右两翼，各自绕身体轴（y 轴）扇动。
 * 发光线沿用轨迹那套 LineMaterial 补丁做法：只画线段中间的四边形（不画圆帽，免得加色串珠），
 * 不走色调映射与色彩空间转换，乘所有辉光线共用的增益。
 * 翅膜按外包络扇形三角化，两层：暗膜（普通混合）先把翅膀后面的轨迹压暗，再叠一层加色亮膜；
 * 发光线的亮度按「到外轮廓的比例」取，所以看上去是一只暗色剪影、外轮廓发光、里面几道淡翅脉（第四轮看样定下）。
 * 身体与触角不在 Fay 曲线里，是为了认得出是昆虫加的几笔。
 *
 * 朝向：头 = 速度方向（纵深分量按 BUTTERFLY.depthFlatten 压低，翅面更多朝向镜头）；背面 = 视线方向去掉头的分量。
 * 只读轨迹缓冲，不碰积分状态。参数见 theme.ts 的 BUTTERFLY。
 * ------------------------------------------------------------------ */

/** 一只蝴蝶的配色（十六进制）：翅膀内圈 → 外缘 → 翅尖，身体与触角 */
export interface ButterflyLook {
  readonly inner: string;
  readonly rim: string;
  readonly tip: string;
  readonly body: string;
}

/** Fay 蝴蝶曲线上参数 t 处的点（曲线单位，+y 为头） */
export function fayPoint(t: number): [number, number] {
  const r = Math.exp(Math.cos(t)) - 2 * Math.cos(4 * t) - Math.pow(Math.sin(t / 12), 5);
  return [Math.sin(t) * r, Math.cos(t) * r];
}

/* ---- 共用几何（所有蝴蝶共用一份，颜色在着色器里按 uniform 取） ---- */

/**
 * 线段几何的「颜色」属性不存颜色，存三个参数：
 *   r = u：到中心的距离 / 曲线最大半径（0 … 1），管配色（内圈 → 外缘 → 翅尖）与中心淡出；
 *   g = 1 表示身体与触角（取身体色与身体亮度），0 表示翅膀；
 *   b = e：到中心的距离 / 同一方向上的外包络半径（0 … 1，1 = 剪影外轮廓），管亮度。
 * 亮度按 e 而不按 u（2026-11-06 第四轮）：Fay 曲线的后翅比前翅小一圈，按 u 取时后翅外缘只有前翅的四分之一亮，
 * 暗膜画出的剪影边上没有亮线；按 e 取，前后翅与小裂片的外轮廓一样亮，里面的圈按翅脉淡下去。
 */
interface SharedGeometry {
  readonly wingLines: readonly [LineSegmentsGeometry, LineSegmentsGeometry];
  readonly membranes: readonly [THREE.BufferGeometry, THREE.BufferGeometry];
  readonly antennae: LineSegmentsGeometry;
  readonly body: LineSegmentsGeometry;
}

let shared: SharedGeometry | null = null;

/** 外包络：左右两翼（下标 0 = 左 x < 0，1 = 右）各按角度（从 +y 量起，0 … π）分桶，记每桶里曲线的最大半径 */
type Envelope = readonly [Float32Array, Float32Array];

function buildEnvelope(pts: readonly (readonly [number, number])[], bins: number): Envelope {
  const env: Envelope = [new Float32Array(bins), new Float32Array(bins)];
  for (const [x, y] of pts) {
    const phi = Math.atan2(Math.abs(x), y);
    const b = Math.min(bins - 1, Math.floor((phi / Math.PI) * bins));
    const side = x < 0 ? 0 : 1;
    env[side][b] = Math.max(env[side][b], Math.hypot(x, y));
  }
  return env;
}

/** (x, y) 离外轮廓多近：半径 / 同方向的外包络半径（相邻两桶中心之间线性插值），截到 0 … 1 */
function envelopeRatio(env: Envelope, x: number, y: number): number {
  const r = Math.hypot(x, y);
  if (r < 1e-9) return 0;
  const radius = env[x < 0 ? 0 : 1];
  const bins = radius.length;
  const f = (Math.atan2(Math.abs(x), y) / Math.PI) * bins - 0.5;
  const b0 = Math.min(Math.max(Math.floor(f), 0), bins - 1);
  const b1 = Math.min(b0 + 1, bins - 1);
  const k = Math.min(Math.max(f - b0, 0), 1);
  const outer = radius[b0] * (1 - k) + radius[b1] * k;
  return outer > 0 ? Math.min(r / outer, 1) : 1;
}

/** 只保留线段中间的四边形（position.y 0 = 起点、1 = 终点，uv.x 横跨线宽 −1 … 1），与 glowTrail.ts 一致 */
function stripCaps(g: LineSegmentsGeometry): LineSegmentsGeometry {
  g.setIndex([0, 2, 1, 2, 3, 1]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 1, 0, 1, 1, 0, -1, 0, 0, 1, 0, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([-1, 1, 1, 1, -1, -1, 1, -1], 2));
  return g;
}

export function segmentsGeometry(positions: number[], params: number[]): LineSegmentsGeometry {
  const g = new LineSegmentsGeometry();
  g.setPositions(positions);
  g.setColors(params);
  return stripCaps(g);
}

function buildShared(): SharedGeometry {
  const n = B.samples;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) pts.push(fayPoint((i / n) * 12 * Math.PI));
  let rMax = 0;
  for (const [x, y] of pts) rMax = Math.max(rMax, Math.hypot(x, y));
  const env = buildEnvelope(pts, B.membrane.bins);

  // 左右两翼的线段（下标 0 = 左 x < 0，1 = 右 x ≥ 0）；跨过 x = 0 的一段在交点处切开，两边各画一半
  const pos: [number[], number[]] = [[], []];
  const par: [number[], number[]] = [[], []];
  const push = (side: 0 | 1, a: readonly [number, number], b: readonly [number, number]): void => {
    pos[side].push(a[0], a[1], 0, b[0], b[1], 0);
    par[side].push(
      Math.hypot(a[0], a[1]) / rMax, 0, envelopeRatio(env, a[0], a[1]),
      Math.hypot(b[0], b[1]) / rMax, 0, envelopeRatio(env, b[0], b[1]),
    );
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const sa = a[0] < 0 ? 0 : 1;
    const sb = b[0] < 0 ? 0 : 1;
    if (sa === sb) {
      push(sa, a, b);
      continue;
    }
    const k = a[0] / (a[0] - b[0]);
    const c: [number, number] = [0, a[1] + (b[1] - a[1]) * k];
    push(sa, a, c);
    push(sb, c, b);
  }

  // 触角：从头部伸出的两根二次贝塞尔弯线，末端一个小圆（「棒状」触角是蝴蝶的特征）
  const ant: number[] = [];
  const antPar: number[] = [];
  const { root, bend, tip, club } = B.antenna;
  for (const side of [-1, 1]) {
    const at = (s: number): [number, number] => {
      const u = 1 - s;
      return [
        side * (u * u * root[0] + 2 * u * s * bend[0] + s * s * tip[0]),
        u * u * root[1] + 2 * u * s * bend[1] + s * s * tip[1],
      ];
    };
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const p = at(i / steps);
      const q = at((i + 1) / steps);
      ant.push(p[0], p[1], 0, q[0], q[1], 0);
      antPar.push(0, 1, 0, 0, 1, 0);
    }
    const ring = 10;
    for (let i = 0; i < ring; i++) {
      const a0 = (i / ring) * Math.PI * 2;
      const a1 = ((i + 1) / ring) * Math.PI * 2;
      ant.push(
        side * tip[0] + Math.cos(a0) * club, tip[1] + Math.sin(a0) * club, 0,
        side * tip[0] + Math.cos(a1) * club, tip[1] + Math.sin(a1) * club, 0,
      );
      antPar.push(0, 1, 0, 0, 1, 0);
    }
  }

  // 身体：沿 y 轴一条线（胸到腹尖）
  const body: number[] = [];
  const bodyPar: number[] = [];
  const pieces = 10;
  for (let i = 0; i < pieces; i++) {
    const y0 = B.body.from + ((B.body.to - B.body.from) * i) / pieces;
    const y1 = B.body.from + ((B.body.to - B.body.from) * (i + 1)) / pieces;
    body.push(0, y0, 0, 0, y1, 0);
    bodyPar.push(0, 1, 0, 0, 1, 0);
  }

  return {
    wingLines: [segmentsGeometry(pos[0], par[0]), segmentsGeometry(pos[1], par[1])],
    membranes: [membraneGeometry(env, 0, rMax), membraneGeometry(env, 1, rMax)],
    antennae: segmentsGeometry(ant, antPar),
    body: segmentsGeometry(body, bodyPar),
  };
}

/**
 * 翅膜：外包络（buildEnvelope）从原点扇形三角化成三圈（中心、半径一半、外缘），透明度由内向外渐强。
 * 桶与桶的边界上取相邻两桶半径的平均，与 envelopeRatio 的插值一致。
 * aU = 到中心的距离 / 曲线最大半径（取颜色）；aE = 到外轮廓的比例（0、0.5、1，取亮度）。
 */
function membraneGeometry(env: Envelope, side: 0 | 1, rMax: number): THREE.BufferGeometry {
  const radius = env[side];
  const bins = radius.length;
  const sign = side === 1 ? 1 : -1;
  const ring = (j: number, f: number): [number, number, number, number] => {
    const r = 0.5 * (radius[Math.max(j - 1, 0)] + radius[Math.min(j, bins - 1)]) * f;
    const phi = (j / bins) * Math.PI;
    return [sign * r * Math.sin(phi), r * Math.cos(phi), r / rMax, f];
  };
  const positions: number[] = [];
  const u: number[] = [];
  const e: number[] = [];
  const alpha: number[] = [];
  const vertex = (p: readonly [number, number, number, number], a: number): void => {
    positions.push(p[0], p[1], 0);
    u.push(p[2]);
    e.push(p[3]);
    alpha.push(a);
  };
  const { innerAlpha, outerAlpha } = B.membrane.glow;
  for (let j = 0; j < bins; j++) {
    const i0 = ring(j, 0.5);
    const i1 = ring(j + 1, 0.5);
    const o0 = ring(j, 1);
    const o1 = ring(j + 1, 1);
    vertex([0, 0, 0, 0], 0);
    vertex(i0, innerAlpha);
    vertex(i1, innerAlpha);
    vertex(i0, innerAlpha);
    vertex(o0, outerAlpha);
    vertex(o1, outerAlpha);
    vertex(i0, innerAlpha);
    vertex(o1, outerAlpha);
    vertex(i1, innerAlpha);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('aU', new THREE.Float32BufferAttribute(u, 1));
  g.setAttribute('aE', new THREE.Float32BufferAttribute(e, 1));
  g.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alpha, 1));
  return g;
}

/* ---- 材质 ---- */

/**
 * 配色与亮度：线与翅膜共用。u = 到中心的距离（0 … 1，取颜色）；e = 到外轮廓的比例（0 … 1，取亮度）；
 * kind = 1 为身体与触角（取身体色与身体亮度）
 */
const COLOR_GLSL = /* glsl */ `
uniform vec3 uInner;
uniform vec3 uRim;
uniform vec3 uTip;
uniform vec3 uBody;
uniform float uGain;
uniform float uLight;
uniform float uCenter;
uniform vec2 uLightRamp;
uniform float uBodyLight;
vec3 butterflyColor( float u, float kind ) {
	vec3 wing = mix( uInner, uRim, smoothstep( 0.2, 0.62, u ) );
	wing = mix( wing, uTip, smoothstep( 0.72, 1.0, u ) );
	return mix( wing, uBody, kind );
}
float butterflyLight( float e, float kind ) {
	return mix( mix( uCenter, 1.0, smoothstep( uLightRamp.x, uLightRamp.y, e ) ), uBodyLight, kind );
}
`;

const LINE_COLOR = /* glsl */ `
	float d = abs( vUv.x );
	#ifdef GLOW_HALO
		float profile = exp( - 4.0 * d * d ) * ( 1.0 - d );
	#else
		float profile = 1.0 - smoothstep( 0.0, 1.0, d );
	#endif
	float bu = vColor.r;
	float bk = vColor.g;
	float be = vColor.b;
	gl_FragColor = vec4( butterflyColor( bu, bk ) * uGain * uLight * butterflyLight( be, bk ), alpha * profile );
`;

function patchOnce(source: string, anchor: string, replacement: string): string {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) >= 0) {
    throw new Error(`笔头蝴蝶：LineMaterial 着色器里找不到唯一锚点「${anchor}」，three 版本可能变了`);
  }
  return source.replace(anchor, replacement);
}

export interface LookUniforms {
  readonly uInner: { value: THREE.Vector3 };
  readonly uRim: { value: THREE.Vector3 };
  readonly uTip: { value: THREE.Vector3 };
  readonly uBody: { value: THREE.Vector3 };
  readonly uGain: { value: number };
  readonly uLight: { value: number };
  readonly uCenter: { value: number };
  readonly uLightRamp: { value: THREE.Vector2 };
  readonly uBodyLight: { value: number };
}

export function lookUniforms(): LookUniforms {
  return {
    uInner: { value: new THREE.Vector3() },
    uRim: { value: new THREE.Vector3() },
    uTip: { value: new THREE.Vector3() },
    uBody: { value: new THREE.Vector3() },
    uGain: glowGain,
    uLight: { value: B.intensity },
    uCenter: { value: B.center },
    uLightRamp: { value: new THREE.Vector2(B.lightRamp[0], B.lightRamp[1]) },
    uBodyLight: { value: B.body.light },
  };
}

/** 发光线材质：LineMaterial 打补丁，颜色取 lookUniforms（同一只蝴蝶的各条线共用一份 uniform） */
export function lineMaterial(halo: boolean, widthPx: number, alpha: number, uniforms: LookUniforms): LineMaterial {
  const m = new LineMaterial({ vertexColors: true });
  Object.assign(m.uniforms, uniforms);
  let fs = m.fragmentShader;
  fs = patchOnce(fs, 'void main() {', `${COLOR_GLSL}\nvoid main() {`);
  fs = patchOnce(fs, 'gl_FragColor = vec4( diffuseColor.rgb, alpha );', LINE_COLOR);
  fs = patchOnce(fs, '#include <tonemapping_fragment>', '');
  fs = patchOnce(fs, '#include <colorspace_fragment>', '');
  m.fragmentShader = fs;
  if (halo) m.defines.GLOW_HALO = '';
  m.linewidth = widthPx;
  m.opacity = alpha;
  m.transparent = true;
  m.depthWrite = false;
  m.depthTest = false;
  m.blending = THREE.AdditiveBlending;
  return m;
}

function membraneMaterial(uniforms: LookUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...uniforms },
    vertexShader: /* glsl */ `
      attribute float aU;
      attribute float aE;
      attribute float aAlpha;
      varying float vU;
      varying float vE;
      varying float vAlpha;
      void main() {
        vU = aU;
        vE = aE;
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      ${COLOR_GLSL}
      varying float vU;
      varying float vE;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4( butterflyColor( vU, 0.0 ) * uGain * uLight * butterflyLight( vE, 0.0 ), vAlpha );
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

/** 暗膜：普通混合，按固定颜色与透明度压暗翅膀后面已画的东西（轨迹、星尘），给蝴蝶一个清楚的剪影 */
function shadeMaterial(): THREE.ShaderMaterial {
  const { color, alpha } = B.membrane.shade;
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Vector3(...rgb(color)) }, uAlpha: { value: alpha } },
    vertexShader: /* glsl */ `
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uAlpha;
      void main() {
        gl_FragColor = vec4( uColor, uAlpha );
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
  });
}

/* ---- 一只蝴蝶 ---- */

/** Fay 曲线的翼展（曲线单位）：x 的范围 ±2.906 */
const FAY_SPAN = 5.812;

/**
 * 双生两只的亮度平衡（每帧在两只都更新完之后调用）：两只起点只差 0.001，开局几十秒里完全重叠，
 * 加色叠成一只两倍亮的白蝴蝶（2026-11-06 第四轮截图）。按两只的距离（场景单位，以翼展为尺）
 * 在 BUTTERFLY.twinOverlap 区间里把各自亮度从一半过渡到原样：叠在一起时和一只一样亮，颜色是两只的平均，
 * 与两条重叠轨迹叠出的颜色一致；分开以后各自原样。b 为 null（单轨）时 a 恢复原样。
 */
export function balanceTwinOverlap(a: GlowButterfly, b: GlowButterfly | null, scale = 1): void {
  let k = 1;
  if (b && a.object.visible && b.object.visible) {
    const span = FAY_SPAN * B.scale;
    const d = a.object.position.distanceTo(b.object.position);
    k = 1 - 0.5 * (1 - smoothstep(B.twinOverlap[0] * span, B.twinOverlap[1] * span, d));
  }
  a.setLightScale(k * scale);
  b?.setLightScale(k * scale);
}

/** 绘制顺序：轨迹 0、星尘 5、碎开 6 之后先画两翼暗膜，再画所有发光部分（发光部分不会被另一翼的暗膜盖住） */
export const SHADE_ORDER = 8;
export const RENDER_ORDER = 9;
const DEG = Math.PI / 180;

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export class GlowButterfly {
  /** 放到场景里的根节点：位置、朝向、缩放每帧更新 */
  readonly object = new THREE.Group();
  private readonly left = new THREE.Group();
  private readonly right = new THREE.Group();
  private readonly uniforms = lookUniforms();
  private readonly materials: THREE.Material[] = [];
  /** 暗膜材质：切换仪式里随显现进度淡入（setPresence） */
  private shade: THREE.ShaderMaterial | null = null;

  private hasPose = false;
  private flapPhase = 0;
  private speedPx = 0;
  private readonly pos = new THREE.Vector3();
  private readonly lastPos = new THREE.Vector3();
  private readonly forward = new THREE.Vector3(0, 1, 0);
  private readonly dorsal = new THREE.Vector3(0, 0, 1);
  private readonly target = new THREE.Quaternion();
  private readonly basis = new THREE.Matrix4();
  // 临时量
  private readonly a = { x: 0, y: 0, z: 0 };
  private readonly b = { x: 0, y: 0, z: 0 };
  private readonly va = new THREE.Vector3();
  private readonly vb = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor(look: ButterflyLook) {
    shared ??= buildShared();
    const g = shared;
    const u = this.uniforms;
    const wingHalo = lineMaterial(true, B.halo.widthPx, B.halo.alpha, u);
    const wingCore = lineMaterial(false, B.core.widthPx, B.core.alpha, u);
    const bodyHalo = lineMaterial(true, B.halo.widthPx * B.body.widthScale, B.halo.alpha, u);
    const bodyCore = lineMaterial(false, B.core.widthPx * B.body.widthScale, B.core.alpha, u);
    const membrane = membraneMaterial(u);
    const shade = shadeMaterial();
    this.materials.push(wingHalo, wingCore, bodyHalo, bodyCore, membrane, shade);
    this.shade = shade;

    const add = (parent: THREE.Object3D, obj: THREE.Object3D, order = RENDER_ORDER): void => {
      obj.frustumCulled = false;
      obj.renderOrder = order;
      parent.add(obj);
    };
    [this.left, this.right].forEach((wing, side) => {
      add(wing, new THREE.Mesh(g.membranes[side], shade), SHADE_ORDER);
      add(wing, new THREE.Mesh(g.membranes[side], membrane));
      add(wing, new LineSegments2(g.wingLines[side], wingHalo));
      add(wing, new LineSegments2(g.wingLines[side], wingCore));
      this.object.add(wing);
    });
    add(this.object, new LineSegments2(g.antennae, wingHalo));
    add(this.object, new LineSegments2(g.antennae, wingCore));
    add(this.object, new LineSegments2(g.body, bodyHalo));
    add(this.object, new LineSegments2(g.body, bodyCore));
    this.object.scale.setScalar(B.scale);
    this.object.visible = false;
    this.setLook(look);
  }

  setLook(look: ButterflyLook): void {
    const u = this.uniforms;
    u.uInner.value.set(...rgb(look.inner));
    u.uRim.value.set(...rgb(look.rim));
    u.uTip.value.set(...rgb(look.tip));
    u.uBody.value.set(...rgb(look.body));
  }

  /**
   * 暗膜的显现比例（0 … 1）：切换仪式里蝴蝶跟着轨迹一起亮起来，暗膜也要跟着淡入，
   * 否则一只黑色剪影会比轨迹先出现（2026-11-06 看切回洛伦兹的连拍时发现，第 1 步就有）。1 = 原来的透明度。
   */
  setPresence(f: number): void {
    if (this.shade) this.shade.uniforms.uAlpha.value = B.membrane.shade.alpha * Math.min(Math.max(f, 0), 1);
  }

  /** 整体亮度倍数（1 = BUTTERFLY.intensity）；双生两只重叠时由 balanceTwinOverlap 压低 */
  setLightScale(k: number): void {
    this.uniforms.uLight.value = B.intensity * k;
  }

  /**
   * 每帧调用（渲染之前）。source = 这只蝴蝶跟的轨迹（null 时隐藏）；dt = 本帧真实时长（秒）；
   * stepPhase = 不足一步的累计进度（在最新两个点之间插值，避免每帧一步两步交替时一顿一顿）；
   * stepsPerSecond = 当前推进速率（把每步的屏幕位移换算成像素/秒）；viewHeightPx = 画布 CSS 高度。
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
    if (!source || source.length < 1 || !source.pointBehind(0, this.a)) {
      this.object.visible = false;
      this.hasPose = false;
      return;
    }
    const step = Math.min(Math.max(dt, 0), 0.1);

    // 位置：最新点与前一点之间按累计进度插值（落后最新点不到一步）
    const head = this.va.set(this.a.x, this.a.y, this.a.z);
    if (source.length >= 2 && source.pointBehind(1, this.b)) {
      const t = Math.min(Math.max(stepPhase, 0), 1);
      this.pos.set(lerp(this.b.x, head.x, t), lerp(this.b.y, head.y, t), lerp(this.b.z, head.z, t));
    } else {
      this.pos.copy(head);
    }
    const jumped = !this.hasPose || this.pos.distanceTo(this.lastPos) > B.teleport;

    // 速度方向与屏幕速度：最新点减去往回 lookBehind 个点
    const back = Math.min(B.lookBehind, source.length - 1);
    if (back >= 1 && source.pointBehind(back, this.b)) {
      const tail = this.vb.set(this.b.x, this.b.y, this.b.z);
      const dir = this.side.subVectors(head, tail);
      if (dir.lengthSq() > 1e-12) this.forward.copy(dir).normalize();
      const px = this.screenDistance(head, tail, camera, viewWidthPx, viewHeightPx) / back;
      const targetSpeed = px * stepsPerSecond;
      this.speedPx = jumped ? targetSpeed : lerp(this.speedPx, targetSpeed, 1 - Math.exp(-step / B.speedSeconds));
    } else if (jumped) {
      this.speedPx = 0;
    }

    // 朝向：头 = 速度方向（纵深压低）；背面 = 视线方向去掉头的分量；右 = 头 × 背面
    const view = this.view.subVectors(camera.position, this.pos).normalize();
    const f = this.va.copy(this.forward).addScaledVector(view, -B.depthFlatten * this.forward.dot(view));
    if (f.lengthSq() > 1e-8) f.normalize();
    else f.copy(this.forward);
    const n = this.vb.copy(view).addScaledVector(f, -view.dot(f));
    if (n.lengthSq() > 1e-6) this.dorsal.copy(n.normalize());
    else this.dorsal.addScaledVector(f, -this.dorsal.dot(f)).normalize();
    const s = this.side.crossVectors(f, this.dorsal);
    this.basis.makeBasis(s, f, this.dorsal);
    this.target.setFromRotationMatrix(this.basis);
    if (jumped) this.object.quaternion.copy(this.target);
    else this.object.quaternion.slerp(this.target, 1 - Math.exp(-step / B.turnSeconds));

    // 扇翅：频率与角度在「歇着」和「飞」之间按屏幕速度插值
    const fly = smoothstep(B.flap.speedPx[0], B.flap.speedPx[1], this.speedPx);
    const { rest, fly: air } = B.flap;
    this.flapPhase = (this.flapPhase + 2 * Math.PI * lerp(rest.hz, air.hz, fly) * step) % (2 * Math.PI);
    const wave = Math.sin(this.flapPhase);
    const theta = (lerp(rest.midDeg, air.midDeg, fly) + lerp(rest.ampDeg, air.ampDeg, fly) * wave) * DEG;
    this.right.rotation.y = -theta;
    this.left.rotation.y = theta;

    // 身体随扇翅沿镜头的上方向轻微起伏：翅膀往上扇时身体往下沉
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.object.position.copy(this.pos).addScaledVector(this.up, -B.bob * B.scale * wave * fly);

    this.lastPos.copy(this.pos);
    this.hasPose = true;
    this.object.visible = true;
  }

  /** 两个场景点投影到画布上的距离（CSS 像素） */
  private screenDistance(
    p: THREE.Vector3,
    q: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
  ): number {
    const a = this.up.copy(p).project(camera);
    const ax = a.x * width * 0.5;
    const ay = a.y * height * 0.5;
    const b = this.up.copy(q).project(camera);
    return Math.hypot(ax - b.x * width * 0.5, ay - b.y * height * 0.5);
  }

  /** 皮肤重新打开时调用：下一帧直接落到轨迹头上，不从旧姿态平滑过去 */
  reset(): void {
    this.hasPose = false;
    this.object.visible = false;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
  }
}
