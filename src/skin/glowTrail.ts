import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { TRAIL_GLOW, type LayerLook, type RGB } from './theme';

/* ------------------------------------------------------------------ *
 * 辉光轨迹（万圣节皮肤）：Line2 两层（宽柔光 + 细亮芯），加色叠加。
 *
 * 数据直接用 TrailBuffer 的 positions 数组，不另拷一份：
 *   TrailBuffer 双写时每个点同时写到槽位 i 与 i + capacity，所以数组前 capacity + 1 个点
 *   恰好是「环形缓冲 + 槽位 capacity 镜像槽位 0」。实例 i 画槽位 i → i + 1 这一段，
 *   用 stride 3 的实例缓冲让 instanceStart / instanceEnd 错开一个点读同一份数据。
 *
 * 哪些段该画、每个端点多老，都在着色器里按 gl_InstanceID 与 head / count 算：
 *   - 未填满时只画 0 … head − 1；填满后除了 head 那一段（最新点 → 最旧点的回绕）都画；
 *   - 端点年龄 = 距最新点的点数 / 容量，与 trail.ts 的 (uNow − aBirth) / uCapacity 口径相同，管渐隐与亮头；
 *   - 端点排位 = 距最新点的点数 / 现有点数，管橙 → 紫（见 theme.ts 的 TRAIL_GLOW.orangeUntil），
 *     也管最旧一段的尾端淡出（TRAIL_GLOW.tailFrom / tailTo，2026-11-06 样板返修）。
 *
 * v2（2026-11-06）：
 *   - 「火变烟」：线宽与亮度按排位在「新 → 旧」两个倍数之间过渡（TRAIL_GLOW.core / halo 的 rank）；
 *   - 远近：按端点的视空间深度，以相机到原点的距离为中心、± depth.range 映射成「远 … 近」，调线宽与亮度；
 *   - 增益 glowGain 所有辉光线共用：辉光开（HDR 合成）与关（直出）各一档，由皮肤切换；
 *   - 自动曝光 glowExposure 所有辉光线共用：按所有在用轨迹的总点数算，由皮肤每帧更新；
 *   - 配色（亮头、橙、紫）可替换，双生两条各用单色。
 *   - 按位置着色（haunted-rollout 的陈氏）：轨迹本色可改成按端点在方向 dir（场景坐标的单位向量）上的投影取两色、
 *     过 0 前后 soft 内渐变（GlowColors.side）；不填仍按排位由橙变紫。颜色只由位置定，旧的一段不会变色。
 *
 * 只用线段中间的四边形，去掉 LineMaterial 自带的圆帽：轨迹每段只有几个像素长、比柔光层窄，
 * 带圆帽时相邻段在加色下层层重叠，会按速度出现明暗串珠。
 * ------------------------------------------------------------------ */

/** 所有辉光线材质共用的增益 uniform：辉光开时取 TRAIL_GLOW.gain.glow，关时取 gain.flat（皮肤负责切换） */
export const glowGain: { value: number } = { value: TRAIL_GLOW.gain.glow };

/** 所有辉光线材质共用的「远近中心」uniform：相机到原点（吸引子中心）的距离，皮肤每帧渲染前更新 */
export const glowDepthCenter: { value: number } = { value: 26 };

/**
 * 所有辉光线材质共用的自动曝光 uniform，皮肤每帧渲染前按场景里所有在用轨迹的总点数更新（见 exposureForPoints）。
 * 2026-11-06：原先每条轨迹按自己的点数各算一份，双生模式两条各 15,000 点时整体比单轨填满亮约 1.3 倍，
 * 30 秒截图中心白成一片；轨迹是场景唯一的光源，曝光应按总光量算。
 */
export const glowExposure: { value: number } = { value: 1 };

/**
 * 所有辉光线共用的亮头长度（点数）= TRAIL_GLOW.headSeconds × 当前推进速率，皮肤每帧更新。
 * 初值是主 spec 的 720 步/秒 × 0.75 秒。2026-11-06 加时间流速后从固定点数改成按秒换算（见 theme.ts）。
 */
export const glowHeadPoints: { value: number } = { value: 540 };

/**
 * 所有辉光线共用的「显现」uniform（切换系统的仪式，2026-11-06，参数见 theme.ts 的 RITUAL.reveal）：
 * x = 前沿位置（屏幕高度，0 = 下沿 … 1 = 上沿），y = 前沿柔边宽度。前沿以下的轨迹看得见、以上的看不见；
 * 前沿在 1 + 柔边以上时全部可见（平时的值，皮肤每帧更新）。
 */
export const glowReveal: { value: THREE.Vector2 } = { value: new THREE.Vector2(2, 0.3) };

/** 总点数 → 曝光倍数：min(1, (refPoints / 总点数)^power)，参数见 theme.ts 的 TRAIL_GLOW.exposure */
export function exposureForPoints(points: number): number {
  const { refPoints, power } = TRAIL_GLOW.exposure;
  return Math.min(1, Math.pow(refPoints / Math.max(points, 1), power));
}

/** 一条辉光轨迹的配色：亮头、橙（新的一段）、紫（旧的一段）；双生单色时橙紫相同 */
export interface GlowColors {
  readonly head: RGB;
  readonly orange: RGB;
  readonly purple: RGB;
  /**
   * 按位置着色（haunted-rollout 的陈氏）：端点在方向 dir（场景坐标的单位向量）上的投影 > 0 的一侧用 plus、
   * < 0 的一侧用 minus，过 0 前后各 soft（场景单位）内渐变。不填 = 按新旧排位由 orange 变 purple（洛伦兹等）。
   */
  readonly side?: {
    readonly plus: RGB;
    readonly minus: RGB;
    readonly soft: number;
    readonly dir: readonly [number, number, number];
  };
}

/** 两层辉光（亮芯、柔光）的浓淡与粗细倍数；全是 1 就是 TRAIL_GLOW 里洛伦兹的样子 */
export interface GlowLayers {
  readonly core: LayerLook;
  readonly halo: LayerLook;
}

export const NEUTRAL_LAYERS: GlowLayers = {
  core: { gain: 1, width: 1 },
  halo: { gain: 1, width: 1 },
};

/** 在 LineMaterial（three 0.170）着色器的固定锚点处插入代码；锚点不存在就报错，防止升级 three 后静默失效 */
function patch(source: string, anchor: string, replacement: string, label: string): string {
  const at = source.indexOf(anchor);
  if (at < 0 || source.indexOf(anchor, at + anchor.length) >= 0) {
    throw new Error(`辉光轨迹：LineMaterial ${label}着色器里找不到唯一锚点「${anchor}」，three 版本可能变了`);
  }
  return source.replace(anchor, replacement);
}

const VERTEX_DECL = /* glsl */ `
uniform float uHead;
uniform float uCount;
uniform float uCapacity;
uniform vec2 uRankWidth;
uniform vec2 uRankLight;
uniform float uDepthCenter;
uniform float uDepthRange;
uniform vec2 uDepthWidth;
uniform vec2 uDepthLight;
uniform vec3 uSideDir;
varying float vAge;
varying float vRank;
varying float vLight;
varying float vScreenY;
varying float vSide;
`;

/** main 开头：本端点的年龄、排位与「火变烟」进度（线宽要在中途用到，所以提前算） */
const VERTEX_HEAD = /* glsl */ `
	vSide = dot( ( position.y < 0.5 ) ? instanceStart : instanceEnd, uSideDir );
	float glowInst = float( gl_InstanceID );
	float glowSlot = ( position.y < 0.5 ) ? glowInst : mod( glowInst + 1.0, uCapacity );
	float glowBehind = mod( uHead - glowSlot + uCapacity, uCapacity );
	vAge = glowBehind / uCapacity;
	vRank = glowBehind / max( min( uCount, uCapacity ), 1.0 );
	float glowSmoke = smoothstep( 0.0, 1.0, vRank );
`;

/** 替换锚点 offset *= linewidth;：线宽 × 火变烟倍数 × 远近倍数；同时算出亮度倍数 */
const VERTEX_WIDTH = /* glsl */ `
	float glowDepth = - ( ( position.y < 0.5 ) ? start.z : end.z );
	float glowNear = clamp( 0.5 + 0.5 * ( uDepthCenter - glowDepth ) / uDepthRange, 0.0, 1.0 );
	vLight = mix( uRankLight.x, uRankLight.y, glowSmoke ) * mix( uDepthLight.x, uDepthLight.y, glowNear );
	offset *= linewidth * mix( uRankWidth.x, uRankWidth.y, glowSmoke ) * mix( uDepthWidth.x, uDepthWidth.y, glowNear );
`;

/** main 末尾：不该画的段（未写入的、最新点 → 最旧点的回绕）挪到裁剪空间外 */
const VERTEX_TAIL = /* glsl */ `
	vScreenY = gl_Position.y / gl_Position.w * 0.5 + 0.5;
	bool glowValid = glowInst != uHead && ( uCount >= uCapacity || glowInst < uHead );
	if ( ! glowValid ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
`;

const FRAGMENT_DECL = /* glsl */ `
uniform vec3 uHeadColor;
uniform vec3 uOrange;
uniform vec3 uPurple;
uniform float uHeadAge;
uniform float uHeadBoost;
uniform float uOrangeUntil;
uniform float uPurpleFrom;
uniform float uTailFrom;
uniform float uTailTo;
uniform float uFadeExponent;
uniform float uGain;
uniform float uExposure;
uniform vec2 uReveal;
uniform float uSideOn;
uniform vec3 uSidePlus;
uniform vec3 uSideMinus;
uniform float uSideSoft;
varying float vAge;
varying float vRank;
varying float vLight;
varying float vScreenY;
varying float vSide;
`;

/**
 * 颜色：轨迹本色按排位由南瓜橙变幽灵紫，最新一段再由亮头过渡到本色（先算本色再混亮头，轨迹很短时也连续），
 * 亮头一段再乘 uHeadBoost（各系统外观给，默认 1 = 不变），
 * 再乘增益与亮度倍数（辉光开时可超过 1，由高光压缩处理）；
 * 透明度：年龄渐隐 × 尾端淡出（按排位）× 横截面衰减
 */
const FRAGMENT_COLOR = /* glsl */ `
	float age = clamp( vAge, 0.0, 1.0 );
	vec3 body = mix( uOrange, uPurple, smoothstep( uOrangeUntil, uPurpleFrom, vRank ) );
	// 按位置着色（陈氏）：端点在 uSideDir 上的投影 > 0 的一侧与 < 0 的一侧各一色，过 0 前后 uSideSoft 内渐变；uSideOn = 0 时 body 原样
	body = mix( body, mix( uSideMinus, uSidePlus, smoothstep( - uSideSoft, uSideSoft, vSide ) ), uSideOn );
	float headT = min( age / max( uHeadAge, 1e-6 ), 1.0 );
	vec3 glowColor = mix( uHeadColor, body, headT );
	// 亮头再按 uHeadBoost 提亮：最新点处满倍数，到亮头尽头回到 1。uHeadBoost = 1 时乘的是整 1，输出与没有这行时一样
	glowColor *= 1.0 + ( uHeadBoost - 1.0 ) * ( 1.0 - headT );
	float d = abs( vUv.x );
	#ifdef GLOW_HALO
		float profile = exp( - 4.0 * d * d ) * ( 1.0 - d );
	#else
		// 亮芯整条线宽都在衰减（半高宽约为线宽一半），边缘自带抗锯齿，细线不出台阶
		float profile = 1.0 - smoothstep( 0.0, 1.0, d );
	#endif
	float tail = 1.0 - smoothstep( uTailFrom, uTailTo, vRank );
	float reveal = 1.0 - smoothstep( uReveal.x - uReveal.y, uReveal.x, vScreenY );
	gl_FragColor = vec4( glowColor * uGain * uExposure * vLight, alpha * pow( 1.0 - age, uFadeExponent ) * profile * tail * reveal );
`;

const vec3 = (c: RGB): THREE.Vector3 => new THREE.Vector3(c[0], c[1], c[2]);
const vec2 = (pair: readonly [number, number]): THREE.Vector2 => new THREE.Vector2(pair[0], pair[1]);

/** LineMaterial 的辉光版：屏幕空间线宽，按实例号算年龄与颜色；输出原值、不做色彩空间转换（与现有着色器一致） */
class GlowLineMaterial extends LineMaterial {
  /** TRAIL_GLOW 里这一层的基准线宽与透明度；各系统的外观倍数乘在它上面（setLook） */
  private readonly baseWidth: number;
  private readonly baseAlpha: number;
  /** 外观给的浓淡倍数（setLook）与整条轨迹的亮度倍数（setPresence）；透明度 = 基准 × 两者 */
  private lookGain = 1;
  private presence = 1;

  constructor(halo: boolean, colors: GlowColors, fadeExponent: number) {
    super();
    // GLSL 的 smoothstep 在 edge0 ≥ edge1 时结果未定义
    if (!(TRAIL_GLOW.tailFrom >= 0 && TRAIL_GLOW.tailFrom < TRAIL_GLOW.tailTo)) {
      throw new Error('辉光轨迹：TRAIL_GLOW 须满足 0 ≤ tailFrom < tailTo');
    }
    const layer = halo ? TRAIL_GLOW.halo : TRAIL_GLOW.core;
    const depth = TRAIL_GLOW.depth;
    Object.assign(this.uniforms, {
      uHead: { value: -1 },
      uCount: { value: 0 },
      uCapacity: { value: 1 },
      uHeadColor: { value: vec3(colors.head) },
      uOrange: { value: vec3(colors.orange) },
      uPurple: { value: vec3(colors.purple) },
      // 亮头长度按点数登记，着色器里换算成年龄（随容量更新，见 setRing）；橙 → 紫按排位，直接用登记值
      uHeadAge: { value: 0 },
      uHeadBoost: { value: 1 },
      uSideOn: { value: 0 },
      uSidePlus: { value: vec3(colors.orange) },
      uSideMinus: { value: vec3(colors.purple) },
      uSideSoft: { value: 1 },
      uSideDir: { value: new THREE.Vector3(1, 0, 0) },
      uOrangeUntil: { value: TRAIL_GLOW.orangeUntil },
      uPurpleFrom: { value: TRAIL_GLOW.purpleFrom },
      uTailFrom: { value: TRAIL_GLOW.tailFrom },
      uTailTo: { value: TRAIL_GLOW.tailTo },
      uFadeExponent: { value: fadeExponent },
      uGain: glowGain,
      uExposure: glowExposure,
      uReveal: glowReveal,
      uRankWidth: { value: vec2(layer.rank.width) },
      uRankLight: { value: vec2(layer.rank.light) },
      uDepthCenter: glowDepthCenter,
      uDepthRange: { value: depth.range },
      uDepthWidth: { value: new THREE.Vector2(depth.width.far, depth.width.near) },
      uDepthLight: { value: new THREE.Vector2(depth.light.far, depth.light.near) },
    });

    let vs = this.vertexShader;
    vs = patch(vs, 'void main() {', `${VERTEX_DECL}\nvoid main() {\n${VERTEX_HEAD}`, '顶点');
    vs = patch(vs, 'offset *= linewidth;', VERTEX_WIDTH, '顶点');
    vs = patch(vs, '#include <fog_vertex>', `#include <fog_vertex>\n${VERTEX_TAIL}`, '顶点');
    let fs = this.fragmentShader;
    fs = patch(fs, 'void main() {', `${FRAGMENT_DECL}\nvoid main() {`, '片元');
    fs = patch(fs, 'gl_FragColor = vec4( diffuseColor.rgb, alpha );', FRAGMENT_COLOR, '片元');
    fs = patch(fs, '#include <tonemapping_fragment>', '', '片元');
    fs = patch(fs, '#include <colorspace_fragment>', '', '片元');
    this.vertexShader = vs;
    this.fragmentShader = fs;
    if (halo) this.defines.GLOW_HALO = '';

    this.baseWidth = layer.widthPx;
    this.baseAlpha = layer.alpha;
    this.linewidth = layer.widthPx;
    this.opacity = layer.alpha;
    this.transparent = true;
    this.depthWrite = false;
    this.blending = THREE.AdditiveBlending;
  }

  /** 按系统外观调这一层的粗细、浓淡与亮头提亮：加色叠加下，透明度就是亮度的倍数 */
  setLook(look: LayerLook): void {
    this.linewidth = this.baseWidth * look.width;
    this.lookGain = look.gain;
    this.opacity = this.baseAlpha * this.lookGain * this.presence;
    this.uniforms.uHeadBoost.value = look.headBoost ?? 1;
  }

  /** 渐隐指数（见 GlowTrailLayers.setFade） */
  setFade(exponent: number): void {
    this.uniforms.uFadeExponent.value = exponent;
  }

  /** 整条轨迹的亮度倍数（0 … 1）：乘在外观的浓淡上（见 GlowTrailLayers.setPresence） */
  setPresence(f: number): void {
    this.presence = f;
    this.opacity = this.baseAlpha * this.lookGain * this.presence;
  }

  setRing(head: number, count: number, capacity: number): void {
    const u = this.uniforms;
    u.uHead.value = head;
    u.uCount.value = count;
    u.uCapacity.value = capacity;
    u.uHeadAge.value = Math.min(glowHeadPoints.value / capacity, 1);
  }

  setColors(colors: GlowColors): void {
    const u = this.uniforms;
    (u.uHeadColor.value as THREE.Vector3).set(...colors.head);
    (u.uOrange.value as THREE.Vector3).set(...colors.orange);
    (u.uPurple.value as THREE.Vector3).set(...colors.purple);
    const side = colors.side;
    // GLSL 的 smoothstep 在 edge0 ≥ edge1 时结果未定义
    if (side && !(side.soft > 0)) throw new Error('辉光轨迹：按位置着色的渐变宽度 soft 须大于 0');
    u.uSideOn.value = side ? 1 : 0;
    (u.uSidePlus.value as THREE.Vector3).set(...(side?.plus ?? colors.orange));
    (u.uSideMinus.value as THREE.Vector3).set(...(side?.minus ?? colors.purple));
    u.uSideSoft.value = side?.soft ?? 1;
    const dir = side?.dir ?? [1, 0, 0];
    (u.uSideDir.value as THREE.Vector3).set(dir[0], dir[1], dir[2]);
  }
}

/** 只有中间四边形的线段几何（无圆帽）：position.y 0 = 起点、1 = 终点，uv.x 横跨线宽 −1 … 1 */
function bodyOnlyGeometry(): LineGeometry {
  const g = new LineGeometry();
  g.setIndex([0, 2, 1, 2, 3, 1]);
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 1, 0, 1, 1, 0, -1, 0, 0, 1, 0, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([-1, 1, 1, 1, -1, -1, 1, -1], 2));
  // 预先给定包围体：three 给透明物体排序时会算包围球，错开一个点读的实例缓冲按常规算法会读出界得到 NaN
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e4);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e4, -1e4, -1e4), new THREE.Vector3(1e4, 1e4, 1e4));
  return g;
}

/**
 * 一条辉光轨迹：柔光层 + 亮芯两个 Line2，共用一份几何与实例缓冲（每帧只上传一次）。
 * 由 TrailBuffer 持有并驱动；object 挂在 TrailBuffer 的 line 下面，显隐跟随。
 */
export class GlowTrailLayers {
  readonly object = new THREE.Group();
  private readonly geometry = bodyOnlyGeometry();
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly materials: readonly [GlowLineMaterial, GlowLineMaterial];
  readonly capacity: number;
  /**
   * 整段重传已请求、GPU 还没取走（2026-11-06 修）。three 上传时只要更新范围非空就只传这些范围，
   * 所以同一帧渲染之前如果又有一次局部同步（切换系统时 load 末尾 flush 一次、下一帧 flush 一次），
   * 前一次的整段重传就被吞掉，缓冲里留着上一个系统的旧点，画出一条不属于当前轨迹的线。
   * 请求整段重传后保持到 onUpload 回调为止，期间不记局部范围。
   */
  private fullPending = false;

  /** positions：TrailBuffer 的点数组（至少 capacity + 1 个点）；colors：配色；fadeExponent：渐隐指数 */
  constructor(positions: Float32Array, capacity: number, colors: GlowColors, fadeExponent: number) {
    if (positions.length < (capacity + 1) * 3) throw new Error('辉光轨迹：点数组短于 capacity + 1');
    this.capacity = capacity;
    this.buffer = new THREE.InstancedInterleavedBuffer(positions.subarray(0, (capacity + 1) * 3), 3, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    // InterleavedBuffer.onUpload 在 three 0.170 的运行时里有，@types/three 没声明；没有就报错，防止升级后静默失效
    const upload = this.buffer as unknown as { onUpload?: (callback: () => void) => unknown };
    if (typeof upload.onUpload !== 'function') {
      throw new Error('辉光轨迹：InterleavedBuffer 没有 onUpload，three 版本可能变了');
    }
    upload.onUpload(() => {
      this.fullPending = false;
    });
    this.geometry.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    this.geometry.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    this.geometry.instanceCount = 0;

    this.materials = [
      new GlowLineMaterial(true, colors, fadeExponent),
      new GlowLineMaterial(false, colors, fadeExponent),
    ];
    for (const material of this.materials) {
      const line = new Line2(this.geometry, material);
      line.frustumCulled = false;
      this.object.add(line);
    }
  }

  setColors(colors: GlowColors): void {
    for (const material of this.materials) material.setColors(colors);
  }

  /** 两层的浓淡与粗细（materials 的顺序是 [柔光, 亮芯]） */
  setLayers(layers: GlowLayers): void {
    this.materials[0].setLook(layers.halo);
    this.materials[1].setLook(layers.core);
  }

  /** 渐隐指数：透明度 × (1 − 年龄)^exponent。默认是构造时给的（主 spec 的 1.7）；三体按系统外观改（theme.ts 的 SystemLook.fade） */
  setFade(exponent: number): void {
    for (const material of this.materials) material.setFade(exponent);
  }

  /**
   * 整条轨迹的亮度倍数（0 … 1，haunted-rollout 第 8 步：三体里被甩出去的那颗星熄灭时它的轨迹跟着淡掉）。
   * 两层一起乘；为 0 时整条不画。1 = 原样。
   */
  setPresence(f: number): void {
    const k = Math.min(Math.max(f, 0), 1);
    for (const material of this.materials) {
      material.setPresence(k);
      // object.visible 归辉光画法的开关管（TrailBuffer.configure），这里只用材质的 visible 跳过绘制
      material.visible = k > 0;
    }
  }

  /**
   * 同步环形缓冲状态并上传改动的点。head / count 同 TrailBuffer；
   * written = 上次同步以来新写入的点数，null 表示整段重传（重置、换容量之后）。
   */
  sync(head: number, count: number, written: number | null): void {
    const cap = this.capacity;
    if (written === null || written >= cap) this.fullPending = true;
    if (this.fullPending) {
      // 更新范围为空 = three 整段上传；GPU 取走之前不再记局部范围（见 fullPending）
      this.buffer.clearUpdateRanges();
      this.buffer.needsUpdate = true;
    } else if (written !== null && written > 0) {
      const first = (head - written + 1 + cap) % cap;
      if (first + written <= cap) this.buffer.addUpdateRange(first * 3, written * 3);
      else {
        this.buffer.addUpdateRange(first * 3, (cap - first) * 3);
        this.buffer.addUpdateRange(0, (first + written - cap) * 3);
      }
      // 槽位 0 有改动时，镜像槽位 capacity 一起传
      if (first === 0 || first + written > cap) this.buffer.addUpdateRange(cap * 3, 3);
      this.buffer.needsUpdate = true;
    }

    this.geometry.instanceCount = count >= cap ? cap : Math.max(count - 1, 0);
    for (const material of this.materials) material.setRing(head, count, cap);
  }

  dispose(): void {
    this.geometry.dispose();
    for (const material of this.materials) material.dispose();
  }
}
