import * as THREE from 'three';
import { between, seededRandom } from './random';
import { EMBERS as E, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 余烬：橙色微粒从下方缓慢上浮、左右飘散，越往上越暗直到消失，再从底部重生。
 * 位置全在顶点着色器里按时间算，CPU 每帧只更新一个时间 uniform。加色混合、近大远小。
 * 点的大小按帧缓冲高度换算，海报按 2 倍导出时比例不变。参数见 theme.ts 的 EMBERS。
 * ------------------------------------------------------------------ */

const v3 = (hex: string): THREE.Vector3 => new THREE.Vector3(...rgb(hex));

export class EmberField {
  readonly points: THREE.Points;
  private readonly material: THREE.ShaderMaterial;
  private readonly bufferSize = new THREE.Vector2();

  constructor() {
    const random = seededRandom(E.seed);
    const n = E.count;
    const origin = new Float32Array(n * 3); // x, 初始高度进度 0–1, z
    const motion = new Float32Array(n * 4); // 上升速度, 摆幅, 摆动角速度, 相位
    const look = new Float32Array(n * 2); // 尺寸（CSS 像素）, 闪烁频率
    for (let i = 0; i < n; i++) {
      origin.set([between(random, E.x), random(), between(random, E.z)], i * 3);
      motion.set([between(random, E.rise), between(random, E.sway), 0.25 + random() * 0.5, random() * Math.PI * 2], i * 4);
      look.set([between(random, E.sizePx), 1.5 + random() * 3], i * 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(origin, 3));
    geometry.setAttribute('aMotion', new THREE.BufferAttribute(motion, 4));
    geometry.setAttribute('aLook', new THREE.BufferAttribute(look, 2));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uBottom: { value: E.bottom },
        uHeight: { value: E.height },
        uBufferHeight: { value: 1080 },
        uMaxPoint: { value: E.maxPointPx },
        uHot: { value: v3(E.hot) },
        uBody: { value: v3(E.body) },
        uAsh: { value: v3(E.ash) },
        uIntensity: { value: E.intensity },
        uHotMix: { value: E.hotMix },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aMotion;
        attribute vec2 aLook;
        uniform float uTime;
        uniform float uBottom;
        uniform float uHeight;
        uniform float uBufferHeight;
        uniform float uMaxPoint;
        varying float vLife;
        varying float vFlicker;
        void main() {
          // 高度进度 0 → 1 循环；越往上摆幅越大（飘散）
          float life = fract(position.y + aMotion.x * uTime / uHeight);
          float sway = aMotion.y * (0.3 + life);
          vec3 p = vec3(
            position.x + sway * sin(uTime * aMotion.z + aMotion.w),
            uBottom + life * uHeight,
            position.z + sway * cos(uTime * aMotion.z * 0.8 + aMotion.w * 1.3)
          );
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          // 尺寸按 1080 高、距相机 26 登记，换算到当前帧缓冲并做近大远小
          float px = aLook.x * (uBufferHeight / 1080.0) * (26.0 / max(-mv.z, 1.0));
          gl_PointSize = clamp(px, 1.0, uMaxPoint);
          vLife = life;
          vFlicker = 0.65 + 0.35 * sin(uTime * aLook.y + aMotion.w * 3.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uHot;
        uniform vec3 uBody;
        uniform vec3 uAsh;
        uniform float uIntensity;
        uniform float uHotMix;
        varying float vLife;
        varying float vFlicker;
        void main() {
          vec2 q = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(q, q);
          if (r2 > 1.0) discard;
          // 底部淡入、上部渐暗熄灭；颜色从亮芯橙往暗红走
          float fade = smoothstep(0.0, 0.08, vLife) * (1.0 - smoothstep(0.45, 1.0, vLife));
          vec3 body = mix(uBody, uAsh, smoothstep(0.3, 0.95, vLife));
          // 实心亮点（约直径 1/3）+ 外圈柔光，柔光到点边缘衰减到 0
          float core = exp(-12.0 * r2);
          float glow = 0.5 * exp(-3.5 * r2) * (1.0 - r2);
          vec3 color = mix(body, uHot, uHotMix * core * (1.0 - vLife));
          float alpha = (core + glow) * fade * vFlicker * uIntensity;
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = -10;
    // 每次绘制前取当前帧缓冲高度（海报按 2 倍渲染时也对）
    this.points.onBeforeRender = (renderer) => {
      renderer.getDrawingBufferSize(this.bufferSize);
      this.material.uniforms.uBufferHeight.value = this.bufferSize.y;
    };
  }

  update(timeSeconds: number): void {
    this.material.uniforms.uTime.value = timeSeconds;
  }
}
