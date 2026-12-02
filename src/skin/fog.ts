import * as THREE from 'three';
import { between, seededRandom } from './random';
import { FOG, rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 体积雾：世界空间里一组面向相机的雾团（一次实例化绘制），各自缓慢横向漂移、上下起伏，
 * 雾团内部用两层平移的噪声翻涌。转动视角时近远雾团有视差，看起来有体积。
 * 普通透明混合，renderOrder 排在余烬与轨迹之前，所以永远不会盖住轨迹。参数见 theme.ts 的 FOG。
 *
 * 只留画面底部一条（2026-11-06 样板返修）：片元按自己在画面里的高度乘一道遮罩，
 * 到 FOG.band.top（下三分之一线）处降为 0。高度用插值后的裁剪坐标 y / w 算，
 * 与画布像素尺寸无关，海报按 2 倍渲染时同样成立。
 *
 * 被轨迹映亮（v2）：光心 = 原点（吸引子中心）的屏幕投影往下挪 FOG.light.offsetY，
 * 片元按到光心的距离（横向按画面宽高比换算）提亮并偏向 FOG.light.color；遮罩照乘，上沿不变。
 * ------------------------------------------------------------------ */

/** 可平铺的值噪声分形（4 个八度），单通道写进 RGBA 的 R */
function makeNoiseTexture(size: number, seed: number): THREE.DataTexture {
  const random = seededRandom(seed);
  const octaves = [4, 8, 16, 32];
  const lattices = octaves.map((n) => Float32Array.from({ length: n * n }, () => random()));
  const data = new Uint8Array(size * size * 4);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      let amp = 0.5;
      let norm = 0;
      octaves.forEach((n, o) => {
        const fx = (x / size) * n;
        const fy = (y / size) * n;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const g = lattices[o];
        const at = (i: number, j: number) => g[((j % n) + n) % n * n + (((i % n) + n) % n)];
        const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
        const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
        v += amp * (a + (b - a) * ty);
        norm += amp;
        amp *= 0.5;
      });
      const i = (y * size + x) * 4;
      data[i] = Math.round((v / norm) * 255);
      data[i + 1] = data[i];
      data[i + 2] = data[i];
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export class FogLayer {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    const random = seededRandom(FOG.seed);
    const centers: number[] = [];
    const params: number[] = []; // size, alpha, drift, phase
    for (const group of FOG.groups) {
      for (let i = 0; i < group.count; i++) {
        centers.push(between(random, group.x), between(random, group.y), between(random, group.z));
        params.push(
          between(random, group.size),
          between(random, group.alpha),
          between(random, group.drift) * (random() < 0.5 ? -1 : 1),
          random() * Math.PI * 2,
        );
      }
    }

    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(centers), 3));
    geometry.setAttribute('aParams', new THREE.InstancedBufferAttribute(new Float32Array(params), 4));
    geometry.instanceCount = centers.length / 3;

    const [r, g, b] = rgb(FOG.color);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uNoise: { value: makeNoiseTexture(FOG.noiseSize, FOG.seed) },
        uColor: { value: new THREE.Vector3(r, g, b) },
        uScroll: { value: new THREE.Vector2(FOG.noiseScroll[0], FOG.noiseScroll[1]) },
        uWrap: { value: new THREE.Vector2(FOG.wrapX[0], FOG.wrapX[1]) },
        uBob: { value: new THREE.Vector2(FOG.bob.amplitude, FOG.bob.speed) },
        uBand: { value: new THREE.Vector2(FOG.band.solid, FOG.band.top) },
        uLightUv: { value: new THREE.Vector2(0.5, 0.3) },
        uLightColor: { value: new THREE.Vector3(...rgb(FOG.light.color)) },
        uLightRadius: { value: FOG.light.radius },
        uLightGain: { value: FOG.light.gain },
        uAspect: { value: 16 / 9 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aCenter;
        attribute vec4 aParams;
        uniform float uTime;
        uniform vec2 uWrap;
        uniform vec2 uBob;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vSeed;
        varying vec4 vClip;
        void main() {
          float span = uWrap.y - uWrap.x;
          vec3 c = aCenter;
          // 横向漂移，出界从另一侧回来；靠近两端淡出，回绕时看不出跳变
          c.x = uWrap.x + mod(c.x - uWrap.x + aParams.z * uTime, span);
          float edge = min(c.x - uWrap.x, uWrap.y - c.x) / (0.12 * span);
          c.y += uBob.x * sin(uTime * uBob.y + aParams.w);
          vec4 mv = modelViewMatrix * vec4(c, 1.0);
          mv.xy += position.xy * aParams.x;
          gl_Position = projectionMatrix * mv;
          vClip = gl_Position;
          vUv = uv;
          vAlpha = aParams.y * clamp(edge, 0.0, 1.0);
          vSeed = aParams.w;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNoise;
        uniform vec3 uColor;
        uniform vec2 uScroll;
        uniform float uTime;
        uniform vec2 uBand;
        uniform vec2 uLightUv;
        uniform vec3 uLightColor;
        uniform float uLightRadius;
        uniform float uLightGain;
        uniform float uAspect;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vSeed;
        varying vec4 vClip;
        void main() {
          // 片元在画面里的位置：0 = 底边 / 左边，1 = 顶边 / 右边；到 uBand.y（下三分之一线）及以上透明度恰为 0
          vec2 screen = vClip.xy / vClip.w * 0.5 + 0.5;
          float screenY = screen.y;
          float band = 1.0 - smoothstep(uBand.x, uBand.y, screenY);
          // 被轨迹映亮：到光心的距离按画面高计（横向乘宽高比）
          vec2 toLight = (screen - uLightUv) * vec2(uAspect, 1.0);
          float light = exp(-dot(toLight, toLight) / (uLightRadius * uLightRadius)) * uLightGain;
          vec2 p = vUv - 0.5;
          float r = length(p) * 2.0;
          float falloff = 1.0 - smoothstep(0.25, 1.0, r);
          vec2 base = vUv * 0.9 + vec2(vSeed * 0.37, vSeed * 0.61);
          float n1 = texture2D(uNoise, base + uScroll * uTime).r;
          float n2 = texture2D(uNoise, base * 1.7 - uScroll.yx * uTime * 1.3).r;
          float wisp = smoothstep(0.32, 0.78, n1 * 0.6 + n2 * 0.4);
          vec3 color = mix(uColor, uLightColor, clamp(light, 0.0, 1.0));
          gl_FragColor = vec4(color, vAlpha * falloff * wisp * band * (1.0 + light));
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -20;
  }

  update(timeSeconds: number): void {
    this.material.uniforms.uTime.value = timeSeconds;
  }

  /** 光心（屏幕坐标 0–1，原点在左下）与画面宽高比；每帧渲染前调用 */
  setLight(u: number, v: number, aspect: number): void {
    (this.material.uniforms.uLightUv.value as THREE.Vector2).set(u, v);
    this.material.uniforms.uAspect.value = aspect;
  }
}
