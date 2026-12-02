import * as THREE from 'three';
import type { TrailPointSource } from '../trail';
import { randomUnit } from './ghostDust';
import { glowHeadPoints } from './glowTrail';
import { between, seededRandom } from './random';
import { RITUAL as R, SHATTER as S, TRAIL_GLOW, rgb, type RGB } from './theme';

/* ------------------------------------------------------------------ *
 * 碎成余烬（幽灵皮肤 v2）：拖参数滑杆清空轨迹之前，从旧轨迹分层取点变成火星，
 * 沿「原点 → 该点」方向向外飘散（带阻尼）、慢慢上浮、由亮转暗，约 2 秒内消失；新轨迹同时从当前点长出。
 *
 * 切换系统的仪式（2026-11-06，haunted-rollout）用同一个粒子池：sink() 同样从旧轨迹取点，
 * 但火星几乎不往外飞，加速度向下，沉进画面下方的雾带里（参数见 theme.ts 的 RITUAL.sink）。
 * 阻尼与上下加速度因此改成每个粒子自带（aMotion），两种运动可以同时存在。
 *
 * 粒子池是环形的：每次碎开从游标处写入，写满回绕覆盖最老的。位置、透明度、颜色都在着色器里按时间算，
 * CPU 只在碎开那一刻写一次属性。颜色沿用轨迹的「亮头 → 南瓜橙 → 幽灵紫」排位渐变。
 * 一次拖动里连续的 input 事件只碎一次（最短间隔 minIntervalMs），旧轨迹太短（拖动中途）也不碎。
 * 只读轨迹缓冲里已画出的点，不碰积分状态。参数见 theme.ts 的 SHATTER。
 * ------------------------------------------------------------------ */

/** 一种运动：一次取多少点，初速、随机初速、阻尼、上下加速度（正 = 上浮，负 = 下沉）、寿命、大小 */
interface Motion {
  readonly maxPoints: number;
  readonly speed: readonly [number, number];
  readonly jitter: number;
  readonly drag: number;
  readonly rise: number;
  readonly life: readonly [number, number];
  readonly sizePx: readonly [number, number];
}

const SHATTER_MOTION: Motion = {
  maxPoints: S.maxPerBurst,
  speed: S.speed,
  jitter: S.jitter,
  drag: S.drag,
  rise: S.rise,
  life: S.life,
  sizePx: S.sizePx,
};

const SINK_MOTION: Motion = {
  maxPoints: R.sink.maxPoints,
  speed: R.sink.speed,
  jitter: R.sink.jitter,
  drag: R.sink.drag,
  rise: R.sink.rise,
  life: R.sink.life,
  sizePx: R.sink.sizePx,
};

export class ShatterBurst {
  readonly points: THREE.Points;
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly spawn: Float32Array;
  private readonly velocity: Float32Array;
  private readonly timing: Float32Array; // 出生时刻（秒）, 寿命（秒）
  private readonly motion: Float32Array; // 阻尼（/ 秒）, 上下加速度（正 = 上浮，负 = 下沉）
  private readonly color: Float32Array;
  private readonly look: Float32Array; // 直径（CSS 像素）, 闪烁相位
  private readonly random = seededRandom(97);
  private readonly bufferSize = new THREE.Vector2();
  private readonly point = { x: 0, y: 0, z: 0 };
  private readonly orange = rgb(TRAIL_GLOW.orange);
  private readonly purple = rgb(TRAIL_GLOW.purple);
  private readonly hot = rgb(S.hot);
  private cursor = 0;
  private lastBurst = -Infinity;

  constructor() {
    const n = S.pool;
    this.spawn = new Float32Array(n * 3);
    this.velocity = new Float32Array(n * 3);
    this.timing = new Float32Array(n * 2).fill(-1e9);
    this.motion = new Float32Array(n * 2).fill(1);
    this.color = new Float32Array(n * 3);
    this.look = new Float32Array(n * 2);

    const g = this.geometry;
    g.setAttribute('position', new THREE.BufferAttribute(this.spawn, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aVelocity', new THREE.BufferAttribute(this.velocity, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aTiming', new THREE.BufferAttribute(this.timing, 2).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aMotion', new THREE.BufferAttribute(this.motion, 2).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aLook', new THREE.BufferAttribute(this.look, 2).setUsage(THREE.DynamicDrawUsage));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uBufferHeight: { value: 1080 },
        uMaxPoint: { value: S.maxPointPx },
        uAsh: { value: new THREE.Vector3(...rgb(S.ash)) },
        uIntensity: { value: S.intensity },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aVelocity;
        attribute vec2 aTiming;
        attribute vec2 aMotion;
        attribute vec3 aColor;
        attribute vec2 aLook;
        uniform float uTime;
        uniform float uBufferHeight;
        uniform float uMaxPoint;
        uniform vec3 uAsh;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          float t = max(uTime - aTiming.x, 0.0);
          float life = max(aTiming.y, 1e-3);
          float k = clamp(t / life, 0.0, 1.0);
          // 带阻尼的外飘 + 匀加速上浮（加速度为负时是下沉）
          float drag = max(aMotion.x, 1e-3);
          vec3 p = position + aVelocity * (1.0 - exp(-drag * t)) / drag + vec3(0.0, 0.5 * aMotion.y * t * t, 0.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float px = aLook.x * (1.0 - 0.5 * k) * (uBufferHeight / 1080.0) * (26.0 / max(-mv.z, 1.0));
          gl_PointSize = clamp(px, 1.0, uMaxPoint);
          float flicker = 0.7 + 0.3 * sin(uTime * 23.0 + aLook.y);
          vAlpha = pow(1.0 - k, 1.6) * flicker * step(uTime - aTiming.x, life) * step(0.0, uTime - aTiming.x);
          // 刚碎开时更亮更白，越往后越暗、偏向灰紫
          vColor = mix(aColor * (1.0 + 1.5 * pow(1.0 - k, 4.0)), uAsh, smoothstep(0.35, 1.0, k));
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
          float core = exp(-9.0 * r2);
          float glow = 0.4 * exp(-3.0 * r2) * (1.0 - r2);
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
    this.points.renderOrder = 6;
    this.points.onBeforeRender = (renderer) => {
      renderer.getDrawingBufferSize(this.bufferSize);
      this.material.uniforms.uBufferHeight.value = this.bufferSize.y;
    };
  }

  update(time: number): void {
    this.material.uniforms.uTime.value = time;
  }

  /**
   * 从这些轨迹的旧点里分层取点碎开。time = 秒（与 update 同一时钟）。
   * 返回实际碎开的点数；被节流或旧轨迹太短时返回 0。
   */
  burst(time: number, sources: readonly TrailPointSource[]): number {
    if ((time - this.lastBurst) * 1000 < S.minIntervalMs) return 0;
    const total = sources.reduce((sum, s) => sum + s.length, 0);
    if (total < S.minTrailPoints) return 0;
    this.lastBurst = time;
    return this.emit(time, sources, total, SHATTER_MOTION);
  }

  /**
   * 切换系统的仪式：从旧轨迹分层取点，变成往下沉的火星。不受节流限制（切换本来就是单次操作），
   * 旧轨迹太短（刚开始、没什么可沉）时返回 0。
   */
  sink(time: number, sources: readonly TrailPointSource[]): number {
    const total = sources.reduce((sum, s) => sum + s.length, 0);
    if (total < S.minTrailPoints) return 0;
    return this.emit(time, sources, total, SINK_MOTION);
  }

  private emit(time: number, sources: readonly TrailPointSource[], total: number, motion: Motion): number {
    const r = this.random;
    const want = Math.min(motion.maxPoints, total);
    let written = 0;
    for (const source of sources) {
      // 熄掉的轨迹（三体里被甩出去的那颗星）已经看不见了，不碎；其余系统恒为 1，取法不变
      if ((source.presence ?? 1) <= 0.25) continue;
      const count = source.length;
      const share = Math.round((want * count) / total);
      if (share === 0) continue;
      const stride = count / share;
      for (let j = 0; j < share; j++) {
        const behind = Math.floor((j + r()) * stride);
        const age = behind / source.capacityNow;
        const rank = behind / count;
        // 本来就看不见的点（年龄渐隐到 5% 以下、或在尾端淡出段）不碎
        if (Math.pow(1 - age, 1.7) < 0.05 || rank > TRAIL_GLOW.tailTo) continue;
        if (!source.pointBehind(behind, this.point)) continue;
        this.write(time, rank, behind, motion);
        written++;
      }
    }
    if (written > 0) {
      for (const name of ['position', 'aVelocity', 'aTiming', 'aMotion', 'aColor', 'aLook']) {
        this.geometry.getAttribute(name).needsUpdate = true;
      }
    }
    return written;
  }

  private write(time: number, rank: number, behind: number, motion: Motion): void {
    const r = this.random;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % S.pool;
    const { x, y, z } = this.point;
    this.spawn.set([x, y, z], i * 3);

    // 沿「原点 → 该点」向外，加随机初速
    const len = Math.hypot(x, y, z) || 1;
    const speed = between(r, motion.speed);
    const [jx, jy, jz] = randomUnit(r);
    this.velocity.set(
      [
        (x / len) * speed + jx * motion.jitter,
        (y / len) * speed + jy * motion.jitter,
        (z / len) * speed + jz * motion.jitter,
      ],
      i * 3,
    );
    this.timing[i * 2] = time;
    this.timing[i * 2 + 1] = between(r, motion.life);
    this.motion[i * 2] = motion.drag;
    this.motion[i * 2 + 1] = motion.rise;
    this.color.set(this.colorAt(rank, behind), i * 3);
    this.look.set([between(r, motion.sizePx), r() * Math.PI * 2], i * 2);
  }

  /** 与轨迹同口径的排位渐变：最新一段是亮头色，然后南瓜橙 → 幽灵紫 */
  private colorAt(rank: number, behind: number): RGB {
    if (behind < glowHeadPoints.value) return this.hot;
    const t = smoothstep(TRAIL_GLOW.orangeUntil, TRAIL_GLOW.purpleFrom, rank);
    const [a, b] = [this.orange, this.purple];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}
