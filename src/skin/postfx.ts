import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BLOOM, TONE } from './theme';

/* ------------------------------------------------------------------ *
 * 辉光后期（幽灵皮肤 v2）：RenderPass → UnrealBloomPass → 高光压缩，直接写屏。
 *
 * 颜色口径同皮肤其余部分：着色器按 sRGB 原值输出。EffectComposer 的渲染目标是半浮点，
 * 加色叠加可以超过 1；Bloom 在这块 HDR 画面上取亮部做光晕；最后一道高光压缩把超过拐点的部分
 * 平滑压回屏幕范围，拐点以下原样输出，所以底板与雾的颜色与直出时一致。不经 OutputPass（不做色彩空间转换）。
 * 参数见 theme.ts 的 BLOOM / TONE。
 * ------------------------------------------------------------------ */

const ShoulderShader = {
  name: 'GhostShoulderShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uKnee: { value: TONE.knee as number },
    uHotFrom: { value: TONE.hotFrom as number },
    uHotTo: { value: TONE.hotTo as number },
    uHotMix: { value: TONE.hotMix as number },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uKnee;
    uniform float uHotFrom;
    uniform float uHotTo;
    uniform float uHotMix;
    varying vec2 vUv;
    void main() {
      vec3 c = max(texture2D(tDiffuse, vUv).rgb, 0.0);
      // 逐通道柔和压缩：拐点以下不变，以上按指数趋近 1，在拐点处一阶连续
      float range = 1.0 - uKnee;
      vec3 over = max(c - uKnee, 0.0);
      vec3 compressed = uKnee + range * (1.0 - exp(-over / range));
      vec3 col = mix(c, compressed, step(uKnee, c));
      // 白热：最亮通道过曝越多，其余通道越往它拉
      float peak = max(max(c.r, c.g), c.b);
      float hot = smoothstep(uHotFrom, uHotTo, peak) * uHotMix;
      float top = max(max(col.r, col.g), col.b);
      col = mix(col, vec3(top), hot);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/**
 * UnrealBloomPass 最后一步（blendMaterial，原是 CopyShader）把模糊后的光晕加回原画面，这里换成同样的输出再乘一道球内遮罩
 * （相泽的球，见 theme.ts 的 ORB：球面是光的边界，光晕不能漏到球外）。
 * 遮罩按精确的透视轮廓算：从相机经这个像素发一条射线，球心到射线的距离小于球半径就在球内；轮廓上用 fwidth 柔化约 1.5 个像素。
 * uClipOn = 0（没有球的系统）时不进分支，输出与 CopyShader 逐位相同。
 */
const BLEND_FRAGMENT = /* glsl */ `
  uniform float opacity;
  uniform sampler2D tDiffuse;
  uniform float uClipOn;
  uniform vec3 uClipCenter;
  uniform float uClipRadius;
  uniform vec2 uClipTan;
  varying vec2 vUv;
  void main() {
    vec4 texel = texture2D( tDiffuse, vUv );
    if ( uClipOn > 0.5 ) {
      vec3 ray = normalize( vec3( ( vUv * 2.0 - 1.0 ) * uClipTan, -1.0 ) );
      float d = length( cross( uClipCenter, ray ) );
      texel *= smoothstep( 0.0, 1.5 * fwidth( d ) + 1e-6, uClipRadius - d );
    }
    gl_FragColor = opacity * texel;
  }
`;

export class HauntedPostFX {
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly shoulder: ShaderPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const size = renderer.getSize(new THREE.Vector2());
    // EffectComposer 默认用半浮点渲染目标（three r153 起），加色叠加不会在 1 处截断
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(size, BLOOM.strength, BLOOM.radius, BLOOM.threshold);
    const blend = this.bloom.blendMaterial;
    Object.assign(blend.uniforms, {
      uClipOn: { value: 0 },
      uClipCenter: { value: new THREE.Vector3() },
      uClipRadius: { value: 0 },
      uClipTan: { value: new THREE.Vector2(1, 1) },
    });
    blend.fragmentShader = BLEND_FRAGMENT;
    blend.needsUpdate = true;
    this.composer.addPass(this.bloom);
    this.shoulder = new ShaderPass(ShoulderShader);
    this.composer.addPass(this.shoulder);
    this.composer.setPixelRatio(renderer.getPixelRatio());
    this.composer.setSize(size.x, size.y);
  }

  /**
   * 光晕只叠在以原点为心、半径 radius 的球的轮廓以内（每帧在渲染之前调用）；radius ≤ 0 = 不限制。
   * 球心的相机空间坐标每帧按相机重算，所以相机怎么转、怎么缩放、怎么平移，遮罩都贴着球的真实轮廓。
   */
  setSphereClip(radius: number, camera: THREE.PerspectiveCamera): void {
    const u = this.bloom.blendMaterial.uniforms;
    u.uClipOn.value = radius > 0 ? 1 : 0;
    if (!(radius > 0)) return;
    camera.updateMatrixWorld();
    (u.uClipCenter.value as THREE.Vector3).set(0, 0, 0).applyMatrix4(camera.matrixWorldInverse);
    u.uClipRadius.value = radius;
    const t = Math.tan((camera.fov * Math.PI) / 360);
    (u.uClipTan.value as THREE.Vector2).set(t * camera.aspect, t);
  }

  render(): void {
    this.composer.render();
  }

  /** 画布 CSS 尺寸变化时调用 */
  setSize(width: number, height: number): void {
    this.composer.setSize(width, height);
  }

  /** 渲染像素比变化时调用（海报按 2 倍渲染） */
  setPixelRatio(pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
  }

  dispose(): void {
    this.bloom.dispose();
    this.shoulder.dispose();
    this.composer.dispose();
  }
}
