import * as THREE from 'three';
import { between, seededRandom } from './random';
import { BACKDROP as B, css } from './theme';

/* ------------------------------------------------------------------ *
 * 背景底板：Canvas 2D 程序绘制的暗场，贴到一块全屏四边形上，最先画、不写深度，不随相机转动。
 * v2（2026-11-06）：去掉 v1 的剪贴画式装饰，只留深色渐变、轨迹背后的淡紫光晕、远处星点、地面渐暗与暗角。
 * 所有位置、尺寸、颜色见 theme.ts 的 BACKDROP。
 * ------------------------------------------------------------------ */

type Ctx = CanvasRenderingContext2D;

/** 按画布尺寸重画一张底板；withAura = false 时不画轨迹背后的淡紫光晕（其余完全一样） */
function paint(ctx: Ctx, w: number, h: number, withAura: boolean): void {
  ctx.save();
  paintBase(ctx, w, h);
  if (withAura) paintAura(ctx, w, h);
  paintStars(ctx, w, h);
  paintFloor(ctx, w, h);
  paintVignette(ctx, w, h);
  ctx.restore();
}

function paintBase(ctx: Ctx, w: number, h: number): void {
  const [cx, cy] = [B.base.center[0] * w, B.base.center[1] * h];
  const r = Math.hypot(w, h) / 2;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, B.base.inner);
  g.addColorStop(B.base.midStop, B.base.mid);
  g.addColorStop(1, B.base.outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/** 轨迹背后的一团淡紫：中心最浓，按平滑曲线淡到 0 */
function paintAura(ctx: Ctx, w: number, h: number): void {
  const a = B.aura;
  const [cx, cy] = [a.center[0] * w, a.center[1] * h];
  const r = a.radius * h;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  const stops = 8;
  for (let i = 0; i <= stops; i++) {
    const t = i / stops;
    // smoothstep 形状的衰减，避免线性渐变在边缘出现一圈硬边
    const k = 1 - t * t * (3 - 2 * t);
    g.addColorStop(t, css(a.color, a.alpha * k));
  }
  ctx.fillStyle = g;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
}

/** 远处星点：只在上半部分，越往下越稀；种子固定，每次画面一致（单独再画一张只有星点的图时位置也一样） */
function paintStars(ctx: Ctx, w: number, h: number): void {
  const s = B.stars;
  const random = seededRandom(B.seed);
  const scale = h / 1080;
  ctx.save();
  for (let i = 0; i < s.count; i++) {
    const x = random() * w;
    // 纵向按平方分布偏向上方，到画面 3/4 处基本没有
    const y = random() * random() * h * 0.78;
    const d = between(random, s.sizePx) * scale;
    ctx.fillStyle = css(s.color, between(random, s.alpha));
    ctx.beginPath();
    ctx.arc(x, y, Math.max(d / 2, 0.35), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function paintFloor(ctx: Ctx, w: number, h: number): void {
  const top = B.floor.top * h;
  const g = ctx.createLinearGradient(0, top, 0, h);
  g.addColorStop(0, css(B.floor.color, 0));
  g.addColorStop(1, css(B.floor.color, B.floor.alpha));
  ctx.fillStyle = g;
  ctx.fillRect(0, top, w, h - top);
}

function paintVignette(ctx: Ctx, w: number, h: number): void {
  const r = Math.hypot(w, h) / 2;
  const g = ctx.createRadialGradient(w / 2, h / 2, r * B.vignette.inner, w / 2, h / 2, r);
  g.addColorStop(0, 'rgba(0, 0, 0, 0)');
  g.addColorStop(1, `rgba(0, 0, 0, ${B.vignette.alpha})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

/**
 * 全屏底板：最先画（不透明队列、renderOrder 最小）、不测深度也不写深度，按原值输出纹理颜色。
 * 存两张贴图：带光晕的（原来的样子）和不带光晕的，着色器按光晕强度在两者之间混合（haunted-rollout 起，
 * 每个系统的光晕强度不同，见 theme.ts 的 SystemLook.aura）。强度 1 时输出的就是带光晕那张，与改动前逐像素相同。
 * 第三张只有星点（透明底），给「笔头照亮的空气」用（BACKDROP.penLight，2026-11-06）：最多 3 个光源，
 * 每个是画面上的一点、一个颜色、一个强度；空气按到光源的距离提亮，星点按同样的光再亮出 glint 倍。没有光源时跳过，输出不变。
 */
export class Backdrop {
  readonly mesh: THREE.Mesh;
  /** [带光晕, 不带光晕] */
  private readonly canvases = [document.createElement('canvas'), document.createElement('canvas'), document.createElement('canvas')] as const;
  private readonly textures: readonly [THREE.CanvasTexture, THREE.CanvasTexture, THREE.CanvasTexture];
  private readonly uniforms: {
    uMap: { value: THREE.Texture };
    uMapBare: { value: THREE.Texture };
    uStars: { value: THREE.Texture };
    uAura: { value: number };
    uLightOn: { value: number };
    uLightPos: { value: THREE.Vector3[] };
    uLightColor: { value: THREE.Vector3[] };
    uRadius: { value: number };
    uAir: { value: number };
    uGlint: { value: number };
    uAspect: { value: number };
  };
  private painted = false;

  constructor() {
    const make = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
      const texture = new THREE.CanvasTexture(canvas);
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      return texture;
    };
    this.textures = [make(this.canvases[0]), make(this.canvases[1]), make(this.canvases[2])];
    this.uniforms = {
      uMap: { value: this.textures[0] },
      uMapBare: { value: this.textures[1] },
      uStars: { value: this.textures[2] },
      uAura: { value: 1 },
      uLightOn: { value: 0 },
      uLightPos: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uLightColor: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uRadius: { value: B.penLight.radius },
      uAir: { value: B.penLight.air },
      uGlint: { value: B.penLight.glint },
      uAspect: { value: 16 / 9 },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform sampler2D uMapBare;
        uniform sampler2D uStars;
        uniform float uAura;
        uniform float uLightOn;
        uniform vec3 uLightPos[3];
        uniform vec3 uLightColor[3];
        uniform float uRadius;
        uniform float uAir;
        uniform float uGlint;
        uniform float uAspect;
        varying vec2 vUv;
        void main() {
          // uAura 是整帧统一的值：1（洛伦兹）和 0 只取一张贴图，耗时与加这个功能之前一样；只有过渡中和中间值才取两张
          vec3 color;
          if (uAura >= 1.0) color = texture2D(uMap, vUv).rgb;
          else if (uAura <= 0.0) color = texture2D(uMapBare, vUv).rgb;
          else color = mix(texture2D(uMapBare, vUv).rgb, texture2D(uMap, vUv).rgb, uAura);
          // 笔头照亮的空气：uLightOn 也是整帧统一的值，没有光源时整段跳过
          if (uLightOn > 0.5) {
            vec3 light = vec3(0.0);
            for (int i = 0; i < 3; i++) {
              vec2 d = (vUv - uLightPos[i].xy) * vec2(uAspect, 1.0);
              light += uLightColor[i] * (uLightPos[i].z * exp(-dot(d, d) / (uRadius * uRadius)));
            }
            float star = texture2D(uStars, vUv).a;
            color += light * (uAir + uGlint * star);
          }
          gl_FragColor = vec4(color, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100;
  }

  /** 光晕强度：1 = 原来的样子，0 = 没有光晕；输入来自皮肤（登记值与过渡），钳到 [0, 1] */
  setAura(strength: number): void {
    this.uniforms.uAura.value = Math.min(Math.max(strength, 0), 1);
  }

  /**
   * 笔头照亮的空气（BACKDROP.penLight）：每个光源 = 画面上的位置（0 … 1，左下为原点）、颜色（线性 RGB）、强度（0 … 1）。
   * 最多 3 个，多出的不用；空数组 = 关。radius / air / glint 每帧传进来（开发服务器上可以临时改 theme 的值看效果）。
   */
  setPenLights(
    lights: readonly { readonly x: number; readonly y: number; readonly color: readonly [number, number, number]; readonly strength: number }[],
    radius: number,
    air: number,
    glint: number,
    aspect: number,
  ): void {
    const u = this.uniforms;
    const on = lights.length > 0 && (air > 0 || glint > 0) && lights.some((l) => l.strength > 0);
    u.uLightOn.value = on ? 1 : 0;
    if (!on) return;
    for (let i = 0; i < 3; i++) {
      const l = lights[i];
      u.uLightPos.value[i].set(l?.x ?? 0, l?.y ?? 0, l ? Math.min(Math.max(l.strength, 0), 1) : 0);
      u.uLightColor.value[i].set(l?.color[0] ?? 0, l?.color[1] ?? 0, l?.color[2] ?? 0);
    }
    u.uRadius.value = Math.max(radius, 1e-3);
    u.uAir.value = air;
    u.uGlint.value = glint;
    u.uAspect.value = aspect;
  }

  /** 按帧缓冲尺寸重画（长边不超过 maxTextureSide） */
  resize(bufferWidth: number, bufferHeight: number): void {
    const k = Math.min(1, B.maxTextureSide / Math.max(bufferWidth, bufferHeight));
    const w = Math.max(1, Math.round(bufferWidth * k));
    const h = Math.max(1, Math.round(bufferHeight * k));
    if (w === this.canvases[0].width && h === this.canvases[0].height && this.painted) return;
    this.canvases.forEach((canvas, i) => {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('背景底板：无法创建 2D 画布');
      // 第三张只有星点（透明底），位置与前两张里的星点相同（同一个种子）
      if (i === 2) {
        ctx.clearRect(0, 0, w, h);
        paintStars(ctx, w, h);
      } else paint(ctx, w, h, i === 0);
      // 尺寸变了要先释放旧的 GPU 纹理（three 用不可变纹理存储），下次渲染按新尺寸重建
      if (this.painted) this.textures[i].dispose();
      this.textures[i].needsUpdate = true;
    });
    this.painted = true;
  }
}
