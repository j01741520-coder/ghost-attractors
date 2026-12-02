import * as THREE from 'three';
import { FADE_EXPONENT, type TrailPointSource } from '../trail';
import { glowExposure, glowReveal } from './glowTrail';
import { ORB, rgb, TRAIL_GLOW } from './theme';

/* ------------------------------------------------------------------ *
 * 相泽的球（haunted-rollout，口径与参数见 theme.ts 的 ORB）：一层罩住整条轨迹的透明球壳，自己没有任何亮度，
 * 只被轨迹照亮。
 *
 * 做法：每帧从轨迹上均匀取 ORB.samples 个点（只读 pointBehind，不碰积分状态），连同权重写进一张浮点贴图；
 * 球面每个顶点在顶点着色器里遍历这些点，按距离算出光（(1 − (d / reach)²)²，到 reach 为 0），
 * 颜色按点的新旧排位取（与辉光轨迹同一套：亮头 → 南瓜橙 → 幽灵紫）。轨迹上一点光都没有时球是纯黑。
 * 片元着色器只做两件事：按视线与球面的夹角把边缘提亮（菲涅尔），和轮廓线上最后一个像素的抗锯齿；
 * 切换系统时跟轨迹用同一道自下而上的显现前沿（glowReveal），自动曝光也与轨迹共用（glowExposure）。
 *
 * 权重 = 样本代表的点数 × 轨迹本身的渐隐（与辉光轨迹的透明度同一条曲线，含尾端淡出）× 亮头倍数，
 * 所以新的一段照得亮、旧的一段照得淡，笔尖附近的球面上有一块跟着笔尖走的亮斑。
 * 球里的水母（jellyHead.ts）也算一个光源（setExtraLight）：贴近球壁时把那一块球面照亮，随它的搏动一明一暗。
 * ------------------------------------------------------------------ */

/** 采样点贴图的宽度（纹素）；第 j 个样本在 (j & 1023, j >> 10)，着色器里按同样的位运算取 */
const TEX_WIDTH = 1024;

const VERTEX = /* glsl */ `
uniform sampler2D uSamples;
uniform int uCount;
uniform float uInvLast;
uniform float uHeadFrac;
uniform float uReach2;
uniform float uGain;
uniform float uExposure;
uniform vec3 uHeadColor;
uniform vec3 uOrange;
uniform vec3 uPurple;
uniform float uOrangeUntil;
uniform float uPurpleFrom;
uniform vec3 uExtraPos;
uniform vec3 uExtraColor;
uniform float uExtraReach2;
varying vec3 vLight;
varying vec3 vPos;
varying vec4 vClip;
void main() {
	// 球里另一个发光体（相泽的水母）：同一条衰减曲线；uExtraColor = 0 时加的是整 0，输出与没有这几行时一样
	vec3 de = position - uExtraPos;
	float ue = max( 1.0 - dot( de, de ) / uExtraReach2, 0.0 );
	vec3 acc = uExtraColor * ( ue * ue );
	for ( int j = 0; j < uCount; j ++ ) {
		vec4 s = texelFetch( uSamples, ivec2( j & 1023, j >> 10 ), 0 );
		vec3 d = position - s.xyz;
		float u = 1.0 - dot( d, d ) / uReach2;
		if ( u <= 0.0 ) continue;
		// 排位：0 = 最新点，1 = 现有最旧点；颜色同辉光轨迹：亮头过渡到本色，本色按排位由橙变紫
		float rank = float( j ) * uInvLast;
		vec3 body = mix( uOrange, uPurple, smoothstep( uOrangeUntil, uPurpleFrom, rank ) );
		vec3 c = mix( uHeadColor, body, min( rank / uHeadFrac, 1.0 ) );
		acc += c * ( u * u * s.w );
	}
	vLight = acc * uGain * uExposure;
	vPos = position;
	vec4 clip = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	vClip = clip;
	gl_Position = clip;
}
`;

const FRAGMENT = /* glsl */ `
uniform float uBase;
uniform float uRim;
uniform float uRimPower;
uniform vec2 uReveal;
varying vec3 vLight;
varying vec3 vPos;
varying vec4 vClip;
void main() {
	vec3 n = normalize( vPos );
	vec3 v = normalize( cameraPosition - vPos );
	float ndv = abs( dot( n, v ) );
	// 边缘提亮：正对视线处只有 uBase，越靠近轮廓越亮
	float rim = uBase + uRim * pow( 1.0 - ndv, uRimPower );
	// 轮廓线上 ndv 趋于 0：最后一个像素左右淡出，球的边缘不出台阶
	float edge = smoothstep( 0.0, 1.5 * fwidth( ndv ) + 1e-5, ndv );
	// 与辉光轨迹同一道显现前沿（切换系统时自下而上浮现）
	float screenY = vClip.y / vClip.w * 0.5 + 0.5;
	float reveal = 1.0 - smoothstep( uReveal.x - uReveal.y, uReveal.x, screenY );
	gl_FragColor = vec4( vLight * rim * edge * reveal, 1.0 );
}
`;

export class GlowOrb {
  readonly object: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly texture: THREE.DataTexture;
  private readonly data: Float32Array<ArrayBuffer>;
  private readonly point = { x: 0, y: 0, z: 0 };

  constructor() {
    const rows = Math.ceil(ORB.samples / TEX_WIDTH);
    this.data = new Float32Array(TEX_WIDTH * rows * 4);
    this.texture = new THREE.DataTexture(this.data, TEX_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
    // 32 位浮点贴图不能线性过滤；着色器里用 texelFetch 按整数坐标取，不插值
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;

    const v = (c: readonly [number, number, number]): THREE.Vector3 => new THREE.Vector3(c[0], c[1], c[2]);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSamples: { value: this.texture },
        uCount: { value: 0 },
        uInvLast: { value: 1 },
        uHeadFrac: { value: 0.01 },
        uReach2: { value: ORB.reach * ORB.reach },
        uGain: { value: ORB.gain },
        uExposure: glowExposure,
        uHeadColor: { value: v(rgb(TRAIL_GLOW.head)) },
        uOrange: { value: v(rgb(TRAIL_GLOW.orange)) },
        uPurple: { value: v(rgb(TRAIL_GLOW.purple)) },
        uOrangeUntil: { value: TRAIL_GLOW.orangeUntil },
        uPurpleFrom: { value: TRAIL_GLOW.purpleFrom },
        uBase: { value: ORB.base },
        uRim: { value: ORB.rim },
        uRimPower: { value: ORB.rimPower },
        uReveal: glowReveal,
        uExtraPos: { value: new THREE.Vector3() },
        uExtraColor: { value: new THREE.Vector3() },
        uExtraReach2: { value: 1 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.DoubleSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const geometry = new THREE.SphereGeometry(ORB.radius, ORB.segments.width, ORB.segments.height);
    this.object = new THREE.Mesh(geometry, this.material);
    this.object.frustumCulled = false;
    this.object.visible = false;
  }

  /**
   * 每帧调用（渲染之前）。source = 球罩着的那条轨迹，null 时球隐藏；stepsPerSecond = 当前推进速率
   * （亮头长度按「秒 × 速率」换算成点数，与辉光轨迹一致）。
   */
  update(source: TrailPointSource | null, stepsPerSecond: number): void {
    if (!source || source.length < 2) {
      this.object.visible = false;
      return;
    }
    const n = source.length;
    const capacity = source.capacityNow;
    const count = Math.min(ORB.samples, n);
    const last = Math.max(count - 1, 1);
    const stride = (n - 1) / last;
    const headPoints = Math.max(1, TRAIL_GLOW.headSeconds * stepsPerSecond);
    const data = this.data;
    let used = 0;
    for (let j = 0; j < count; j++) {
      const behind = Math.round((j * (n - 1)) / last);
      if (!source.pointBehind(behind, this.point)) break;
      // 与辉光轨迹的透明度同一条曲线：年龄渐隐 × 尾端淡出；亮头那一段再乘 headBoost（最新点处满倍数）
      const age = Math.min(behind / capacity, 1);
      const rank = behind / (n - 1);
      let w = Math.pow(1 - age, FADE_EXPONENT) * (1 - smoothstep(TRAIL_GLOW.tailFrom, TRAIL_GLOW.tailTo, rank));
      if (behind < headPoints) w *= 1 + (ORB.headBoost - 1) * (1 - behind / headPoints);
      w *= stride / ORB.strideRef;
      const k = j * 4;
      data[k] = this.point.x;
      data[k + 1] = this.point.y;
      data[k + 2] = this.point.z;
      data[k + 3] = w;
      used++;
    }
    const u = this.material.uniforms;
    u.uCount.value = used;
    u.uInvLast.value = 1 / last;
    u.uHeadFrac.value = Math.max(headPoints / (n - 1), 1e-6);
    this.texture.needsUpdate = true;
    this.object.visible = used > 0;
  }

  /**
   * 球里另一个发光体照到球面上的光（相泽的水母）：pos = 场景坐标；color = 颜色 × 权重（与轨迹样本的权重同一个口径）；
   * reach = 照得到多远（场景单位）。pos 为 null 时关掉（颜色置 0）。
   */
  setExtraLight(pos: THREE.Vector3 | null, color: readonly [number, number, number] = [0, 0, 0], weight = 0, reach = 1): void {
    const u = this.material.uniforms;
    if (!pos || weight <= 0) {
      (u.uExtraColor.value as THREE.Vector3).set(0, 0, 0);
      return;
    }
    (u.uExtraPos.value as THREE.Vector3).copy(pos);
    (u.uExtraColor.value as THREE.Vector3).set(color[0] * weight, color[1] * weight, color[2] * weight);
    u.uExtraReach2.value = reach * reach;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}
