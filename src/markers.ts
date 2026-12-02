import * as THREE from 'three';
import { TRAIL_HEAD_RGB } from './trail';

/**
 * 标记点直径 24 CSS 像素（2026-11-06 裁定），写死不许临场改。
 */
const MARKER_SIZE_PX = 24;

const ndc = new THREE.Vector3();

/**
 * 标记点是否还有一部分在画面里（离屏自动重开用）：中心投到 NDC，画面四边各向外放宽半个标记点直径；
 * 在相机背后、近裁剪面以内或远裁剪面以外都算不在画面里。
 * 用相机当前矩阵，应在渲染之后调用；width / height 为画布 CSS 像素尺寸。
 */
export function isMarkerInView(
  camera: THREE.Camera,
  width: number,
  height: number,
  x: number,
  y: number,
  z: number,
): boolean {
  ndc.set(x, y, z).project(camera);
  if (!(ndc.z >= -1 && ndc.z <= 1)) return false;
  return (
    Math.abs(ndc.x) <= 1 + MARKER_SIZE_PX / width && Math.abs(ndc.y) <= 1 + MARKER_SIZE_PX / height
  );
}

/**
 * 发光位置标记点：每条轨迹的当前位置一个点，全部同色同款。
 * 用 THREE.Points + 圆形辉光着色器（白色亮芯 + 头部色光晕），叠加混合，不写深度。
 * 点的尺寸按屏幕像素固定，缩放视角时大小不变。
 */
export class BodyMarkers {
  readonly points: THREE.Points;
  readonly capacity: number;
  private readonly positions: Float32Array;
  private readonly positionAttr: THREE.BufferAttribute;
  /** 每个标记点的亮度倍数（0 … 1，默认 1）：三体里被甩出去的那颗星熄灭时跟着淡掉（haunted-rollout 第 8 步） */
  private readonly presence: Float32Array;
  private readonly presenceAttr: THREE.BufferAttribute;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;

  /** pixelRatio：渲染器像素比，用于把 CSS 像素换算成帧缓冲像素 */
  constructor(capacity: number, pixelRatio: number) {
    this.capacity = capacity;
    this.positions = new Float32Array(capacity * 3);
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttr);
    this.presence = new Float32Array(capacity).fill(1);
    this.presenceAttr = new THREE.BufferAttribute(this.presence, 1);
    this.presenceAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aPresence', this.presenceAttr);
    this.geometry.setDrawRange(0, capacity);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: MARKER_SIZE_PX * pixelRatio },
        uColor: { value: new THREE.Vector3(...TRAIL_HEAD_RGB) },
      },
      vertexShader: /* glsl */ `
        uniform float uSize;
        attribute float aPresence;
        varying float vPresence;
        void main() {
          vPresence = aPresence;
          gl_PointSize = uSize;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vPresence;
        void main() {
          if (vPresence <= 0.0) discard;
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;
          float core = 1.0 - smoothstep(0.0, 0.12, r2);
          float halo = exp(-4.0 * r2) * (1.0 - r2);
          float alpha = clamp(core + 0.8 * halo, 0.0, 1.0);
          gl_FragColor = vec4(mix(uColor, vec3(1.0), core), alpha * vPresence);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 1;
  }

  /** 渲染像素比变化时同步点的帧缓冲尺寸（海报按 2 倍渲染时用），保持 24 CSS 像素不变 */
  setPixelRatio(pixelRatio: number): void {
    this.material.uniforms.uSize.value = MARKER_SIZE_PX * pixelRatio;
  }

  /** 设置第 index 个标记点的场景坐标（映射已由调用方完成） */
  set(index: number, x: number, y: number, z: number): void {
    const o = index * 3;
    this.positions[o] = x;
    this.positions[o + 1] = y;
    this.positions[o + 2] = z;
  }

  /** 第 index 个标记点的亮度倍数（0 … 1）；颜色与尺寸不变，加色叠加下透明度就是亮度 */
  setPresence(index: number, f: number): void {
    const k = Math.min(Math.max(f, 0), 1);
    if (!(index >= 0 && index < this.capacity) || this.presence[index] === k) return;
    this.presence[index] = k;
    this.presenceAttr.needsUpdate = true;
  }

  /** 只画前 count 个标记点 */
  setCount(count: number): void {
    this.geometry.setDrawRange(0, Math.min(count, this.capacity));
  }

  commit(): void {
    this.positionAttr.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
