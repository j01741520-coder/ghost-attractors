import * as THREE from 'three';
import type { TrailPointSource } from '../trail';
import { between, seededRandom } from './random';
import { DUST as D, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 星尘（幽灵皮肤 v2）：从轨迹较新的一段上不断飘出的细碎光点，闪烁、慢慢散开，几秒后消失再重生。
 *
 * 位置与透明度在顶点着色器里按「出生点 + 速度 × 已过时间」算；CPU 每帧只给到期的粒子重新取出生点
 * （从轨迹缓冲里已画出的点取，只读，不碰积分状态），改动过的属性整段上传（1500 粒，约 60 KB）。
 * 第一次出生时把出生时刻往前随机错开，免得所有粒子同时亮、同时灭。参数见 theme.ts 的 DUST。
 * ------------------------------------------------------------------ */

const NEVER = -1e9;

export class GhostDust {
  readonly points: THREE.Points;
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly spawn: Float32Array;
  private readonly velocity: Float32Array;
  private readonly timing: Float32Array; // 出生时刻（秒）, 寿命（秒）
  private readonly color: Float32Array;
  private readonly look: Float32Array; // 直径（CSS 像素）, 闪烁频率, 相位
  private readonly random = seededRandom(D.seed);
  private readonly palette = D.colors.map((hex) => rgb(hex));
  private readonly weightSum = D.weights.reduce((a, b) => a + b, 0);
  private readonly bufferSize = new THREE.Vector2();
  private readonly point = { x: 0, y: 0, z: 0 };
  private started = false;

  constructor() {
    const n = D.count;
    this.spawn = new Float32Array(n * 3);
    this.velocity = new Float32Array(n * 3);
    this.timing = new Float32Array(n * 2);
    this.color = new Float32Array(n * 3);
    this.look = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) this.timing[i * 2] = NEVER;

    const g = this.geometry;
    g.setAttribute('position', new THREE.BufferAttribute(this.spawn, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aVelocity', new THREE.BufferAttribute(this.velocity, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aTiming', new THREE.BufferAttribute(this.timing, 2).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aLook', new THREE.BufferAttribute(this.look, 3).setUsage(THREE.DynamicDrawUsage));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uBufferHeight: { value: 1080 },
        uMaxPoint: { value: D.maxPointPx },
        uIntensity: { value: D.intensity },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aVelocity;
        attribute vec2 aTiming;
        attribute vec3 aColor;
        attribute vec3 aLook;
        uniform float uTime;
        uniform float uBufferHeight;
        uniform float uMaxPoint;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          float t = uTime - aTiming.x;
          float life = max(aTiming.y, 1e-3);
          float k = clamp(t / life, 0.0, 1.0);
          vec4 mv = modelViewMatrix * vec4(position + aVelocity * t, 1.0);
          gl_Position = projectionMatrix * mv;
          float px = aLook.x * (uBufferHeight / 1080.0) * (26.0 / max(-mv.z, 1.0));
          gl_PointSize = clamp(px, 1.0, uMaxPoint);
          float twinkle = 0.5 + 0.5 * sin(uTime * aLook.y + aLook.z);
          float alive = step(0.0, t) * step(t, life);
          vAlpha = smoothstep(0.0, 0.15, k) * (1.0 - smoothstep(0.55, 1.0, k)) * (0.35 + 0.65 * twinkle) * alive;
          vColor = aColor;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uIntensity;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vec2 q = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(q, q);
          if (r2 > 1.0 || vAlpha <= 0.0) discard;
          float core = exp(-10.0 * r2);
          float glow = 0.35 * exp(-3.0 * r2) * (1.0 - r2);
          gl_FragColor = vec4(vColor * uIntensity, (core + glow) * vAlpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    // 每次绘制前取当前帧缓冲高度（海报按 2 倍渲染时也对）
    this.points.onBeforeRender = (renderer) => {
      renderer.getDrawingBufferSize(this.bufferSize);
      this.material.uniforms.uBufferHeight.value = this.bufferSize.y;
    };
  }

  /** 每帧调用：time = 秒；sources = 当前在用的轨迹缓冲（只读） */
  update(time: number, sources: readonly TrailPointSource[]): void {
    this.material.uniforms.uTime.value = time;
    // 熄掉的轨迹（三体里被甩出去的那颗星，亮度倍数低于 0.25）不再生星尘；其余系统恒为 1，取法与随机数序列都不变
    const usable = sources.filter((s) => s.length > 50 && (s.presence ?? 1) > 0.25);
    if (usable.length === 0) return;

    const n = D.count;
    let changed = false;
    for (let i = 0; i < n; i++) {
      const birth = this.timing[i * 2];
      const life = this.timing[i * 2 + 1];
      if (birth !== NEVER && time - birth < life) continue;
      if (this.respawn(i, time, usable, !this.started)) changed = true;
    }
    this.started = true;
    if (!changed) return;
    for (const name of ['position', 'aVelocity', 'aTiming', 'aColor', 'aLook']) {
      this.geometry.getAttribute(name).needsUpdate = true;
    }
  }

  /** 给第 i 粒重新取出生点；stagger = 第一次出生时把出生时刻往前随机错开 */
  private respawn(i: number, time: number, sources: readonly TrailPointSource[], stagger: boolean): boolean {
    const r = this.random;
    const source = sources[Math.floor(r() * sources.length) % sources.length];
    const window = Math.min(source.length, D.spawnWindow);
    const behind = Math.floor(window * Math.pow(r(), D.recentBias));
    if (!source.pointBehind(behind, this.point)) return false;

    // 出生点：轨迹上的点 + 球内随机偏移
    const [ux, uy, uz] = randomUnit(r);
    const off = between(r, D.jitter) * Math.cbrt(r());
    this.spawn.set([this.point.x + ux * off, this.point.y + uy * off, this.point.z + uz * off], i * 3);
    // 速度：随机方向飘散 + 一点上浮
    const [vx, vy, vz] = randomUnit(r);
    const speed = between(r, D.speed);
    this.velocity.set([vx * speed, vy * speed + D.rise, vz * speed], i * 3);
    const life = between(r, D.life);
    this.timing[i * 2] = stagger ? time - r() * life : time;
    this.timing[i * 2 + 1] = life;
    this.color.set(this.pickColor(r()), i * 3);
    this.look.set([between(r, D.sizePx), between(r, D.twinkle), r() * Math.PI * 2], i * 3);
    return true;
  }

  private pickColor(u: number): readonly [number, number, number] {
    let acc = 0;
    for (let k = 0; k < this.palette.length; k++) {
      acc += D.weights[k] / this.weightSum;
      if (u <= acc) return this.palette[k];
    }
    return this.palette[this.palette.length - 1];
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/** 球面上均匀分布的单位向量 */
export function randomUnit(r: () => number): [number, number, number] {
  const z = r() * 2 - 1;
  const a = r() * Math.PI * 2;
  const s = Math.sqrt(1 - z * z);
  return [s * Math.cos(a), s * Math.sin(a), z];
}
