import * as THREE from 'three';
import { GlowTrailLayers, NEUTRAL_LAYERS, type GlowColors, type GlowLayers } from './skin/glowTrail';
import { rgb, skinOf, TRAIL_GLOW, TWIN_GLOW, type SkinId, type SystemLook } from './skin/theme';

/** 单轨迹默认保留最近 30,000 点（spec 第 3 节）；也是每个缓冲预分配的上限 */
export const TRAIL_CAPACITY = 30000;

/** 渐隐指数 1.7（spec 第 4.2 节定版） */
export const FADE_EXPONENT = 1.7;

export type RGB = readonly [number, number, number];

/** 轨迹配色：尾部色 → 头部色按渐隐程度插值 */
export interface TrailPalette {
  readonly tail: RGB;
  readonly head: RGB;
  /**
   * 万圣节皮肤的辉光画法：改用 Line2 双层（skin/glowTrail.ts），颜色按新旧
   * head → 南瓜橙 → 幽灵紫（见 skin/theme.ts），tail 只作记录。不填 = 原来的 1 像素线。
   */
  readonly glow?: boolean;
  /** 辉光画法的橙、紫两色（双生单色时两者相同）；不填用 TRAIL_GLOW.orange / purple */
  readonly glowBody?: { readonly orange: RGB; readonly purple: RGB };
  /** 辉光画法两层（亮芯、柔光）的浓淡与粗细倍数；不填 = 洛伦兹的样子（全是 1） */
  readonly glowLayers?: GlowLayers;
  /** 辉光画法的渐隐指数（三体，见 theme.ts 的 SystemLook.fade）；不填 = FADE_EXPONENT */
  readonly glowFade?: number;
  /** 辉光画法按位置着色（陈氏）：沿 dir 方向的两侧各一色；不填 = 按新旧排位由橙变紫 */
  readonly glowSide?: {
    readonly plus: RGB;
    readonly minus: RGB;
    readonly soft: number;
    readonly dir: readonly [number, number, number];
  };
}

/** 只读环形缓冲里已画出的点（星尘、碎成余烬用；皮肤不碰积分状态） */
export interface TrailPointSource {
  /** 现有点数（不超过当前容量） */
  readonly length: number;
  /** 当前逻辑容量（年龄 = 距最新点的点数 / 容量） */
  readonly capacityNow: number;
  /** 取距最新点 behind 个点处的场景坐标（0 = 最新点）；超出现有点数返回 false */
  pointBehind(behind: number, out: { x: number; y: number; z: number }): boolean;
  /**
   * 整条轨迹的亮度倍数（0 … 1；不填 = 1）。三体里熄掉的那颗星（haunted-rollout 第 8 步）的轨迹淡到 0，
   * 星尘与切换时的余烬就不再从它上面取点（见 ghostDust.ts、shatter.ts）。
   */
  readonly presence?: number;
  /**
   * 自动曝光按多少个点算（不填 = length）。渐隐指数是 1.7 时就是 length；三体的辉光轨迹渐隐得快（theme.ts 的 SystemLook.fade），
   * 老的点看不见，按「看得见的长度」= 容量 × (1.7 + 1) / (fade + 1) 封顶，免得轨迹越长整体越暗。
   */
  readonly exposurePoints?: number;
}

/* ---- 配色常量集中在此（皮肤阶段统一替换） ---- */

/** 轨迹头部色（青白）。三体标记点、双生轨迹 A 沿用此色 */
export const TRAIL_HEAD_RGB: RGB = [0.65, 0.98, 1.0];
/** 默认轨迹：尾部蓝 → 头部青白 */
export const DEFAULT_TRAIL_PALETTE: TrailPalette = { tail: [0.1, 0.35, 0.85], head: TRAIL_HEAD_RGB };
/** 双生轨迹 B 的暖橙（占位色） */
export const TWIN_ORANGE_RGB: RGB = [1.0, 0.58, 0.22];
/** 双生轨迹两色（占位）：A 青白、B 暖橙，各自单色，只按渐隐变暗 */
export const TWIN_PALETTES: readonly [TrailPalette, TrailPalette] = [
  { tail: TRAIL_HEAD_RGB, head: TRAIL_HEAD_RGB },
  { tail: TWIN_ORANGE_RGB, head: TWIN_ORANGE_RGB },
];
/**
 * 万圣节皮肤（样板只给洛伦兹）：辉光渐变。
 * v2（2026-11-06）亮头改用皮肤自己的暖白 TRAIL_GLOW.head；共用的 TRAIL_HEAD_RGB 不变（三体标记点、普通皮肤照用）。
 */
export const HAUNTED_TRAIL_PALETTE: TrailPalette = {
  tail: rgb(TRAIL_GLOW.purple),
  head: rgb(TRAIL_GLOW.head),
  glow: true,
};

/** 万圣节皮肤的双生轨迹（v2）：两条都用辉光画法、各自单色，A 南瓜橙、B 幽灵紫 */
export const HAUNTED_TWIN_PALETTES: readonly [TrailPalette, TrailPalette] = [TWIN_GLOW.a, TWIN_GLOW.b].map(
  (c): TrailPalette => ({
    tail: rgb(c.body),
    head: rgb(c.head),
    glow: true,
    glowBody: { orange: rgb(c.body), purple: rgb(c.body) },
  }),
) as [TrailPalette, TrailPalette];

/** 普通模式（非双生）的轨迹配色按系统登记的皮肤取 */
export function trailPaletteForSkin(skin: SkinId): TrailPalette {
  return skin === 'haunted' ? HAUNTED_TRAIL_PALETTE : DEFAULT_TRAIL_PALETTE;
}

/**
 * 普通模式的轨迹配色，先看这个系统有没有自己的外观（theme.ts 的 SystemSkin.look，haunted-rollout 起），
 * 没有就按皮肤取。外观只改新旧两段的颜色和两层辉光的浓淡粗细，亮头不变。
 */
export function trailPaletteForSystem(skin: SkinId, systemId: string): TrailPalette {
  const look = skin === 'haunted' ? skinOf(systemId).look : undefined;
  return look ? paletteOfLook(look) : trailPaletteForSkin(skin);
}

/**
 * 普通模式下每条轨迹的配色（按轨迹顺序，共 count 条）：系统登记了 trailLooks（三体，haunted-rollout 第 8 步）时
 * 每条用自己的外观（不够的按最后一个补），否则每条都是 trailPaletteForSystem。
 */
export function trailPalettesForSystem(skin: SkinId, systemId: string, count: number): TrailPalette[] {
  const looks = skin === 'haunted' ? skinOf(systemId).trailLooks : undefined;
  return Array.from({ length: count }, (_, i) =>
    looks && looks.length > 0 ? paletteOfLook(looks[Math.min(i, looks.length - 1)]) : trailPaletteForSystem(skin, systemId),
  );
}

/** 系统外观 → 辉光轨迹配色：只换新旧两段的颜色、两层辉光的浓淡粗细与按位置着色，亮头不变 */
function paletteOfLook(look: SystemLook): TrailPalette {
  return {
    ...HAUNTED_TRAIL_PALETTE,
    ...(look.body.head && { head: rgb(look.body.head) }),
    tail: rgb(look.body.old),
    glowBody: { orange: rgb(look.body.fresh), purple: rgb(look.body.old) },
    glowLayers: look.layers,
    ...(look.fade !== undefined && { glowFade: look.fade }),
    ...(look.side && {
      glowSide: { plus: rgb(look.side.plus), minus: rgb(look.side.minus), soft: look.side.soft, dir: look.side.dir },
    }),
  };
}

/** 双生模式的两条轨迹配色按系统登记的皮肤取 */
export function twinPalettesForSkin(skin: SkinId): readonly [TrailPalette, TrailPalette] {
  return skin === 'haunted' ? HAUNTED_TWIN_PALETTES : TWIN_PALETTES;
}

/** 双生面板图例用的两色：辉光画法取轨迹本色，原画法取头部色 */
export function twinLegendColors(skin: SkinId): readonly [RGB, RGB] {
  const [a, b] = twinPalettesForSkin(skin);
  return [a.glowBody?.orange ?? a.head, b.glowBody?.orange ?? b.head];
}

function glowColorsOf(palette: TrailPalette): GlowColors {
  return {
    head: palette.head,
    orange: palette.glowBody?.orange ?? rgb(TRAIL_GLOW.orange),
    purple: palette.glowBody?.purple ?? rgb(TRAIL_GLOW.purple),
    ...(palette.glowSide && { side: palette.glowSide }),
  };
}

function writeVec3(target: Float32Array, offset: number, x: number, y: number, z: number): void {
  target[offset] = x;
  target[offset + 1] = y;
  target[offset + 2] = z;
}

/**
 * 预分配 BufferGeometry 环形缓冲（双写技巧）。
 *
 * 直接把环形缓冲喂给 THREE.Line 会在「最新点 → 最旧点」处产生一条横穿画面的假线段。
 * 因此缓冲区开成 2×capacity，每个新点同时写到 i 与 i+capacity 两个位置；
 * 填满后用 setDrawRange(head+1, capacity) 取一个连续窗口，窗口内恰好是最近
 * capacity 个点且按时间顺序排列，既没有回绕断线，也不需要每帧搬移内存。
 *
 * 渐隐拖尾用 aBirth 属性记录写入时刻，shader 里按 (uNow − aBirth)/capacity 算年龄，
 * 每帧只更新一个 uniform，不重算顶点颜色。
 *
 * 数组按上限 TRAIL_CAPACITY 一次分配；configure() 可把逻辑容量调小（双生模式每条 15,000 点）
 * 并换配色，缓冲本身复用不重建。
 */
export class TrailBuffer implements TrailPointSource {
  private readonly positions = new Float32Array(2 * TRAIL_CAPACITY * 3);
  private readonly births = new Float32Array(2 * TRAIL_CAPACITY).fill(-1e9);
  private readonly geometry = new THREE.BufferGeometry();
  private readonly positionAttr: THREE.BufferAttribute;
  private readonly birthAttr: THREE.BufferAttribute;
  readonly material: THREE.ShaderMaterial;
  readonly line: THREE.Line;
  private capacity = TRAIL_CAPACITY;
  private head = -1;
  private count = 0;
  private dirty = false;
  clock = 0;
  /** 辉光画法（万圣节皮肤）：按需创建，挂在 line 下面；glowOn 时不画、也不上传原来的 1 像素线 */
  private glow: GlowTrailLayers | null = null;
  private glowOn = false;
  /** 上次 flush 以来新写入的点数；null = 需要整段重传（重置之后） */
  private written: number | null = null;
  /** 整条轨迹的亮度倍数（见 setPresence） */
  private presenceNow = 1;
  /** 辉光画法的渐隐指数（configure 时按配色定） */
  private fade = FADE_EXPONENT;

  constructor() {
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.birthAttr = new THREE.BufferAttribute(this.births, 1);
    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.birthAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttr);
    this.geometry.setAttribute('aBirth', this.birthAttr);
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uNow: { value: 0 },
        uCapacity: { value: TRAIL_CAPACITY },
        uTail: { value: new THREE.Vector3(...DEFAULT_TRAIL_PALETTE.tail) },
        uHead: { value: new THREE.Vector3(...DEFAULT_TRAIL_PALETTE.head) },
      },
      vertexShader: /* glsl */ `
        attribute float aBirth;
        uniform float uNow;
        uniform float uCapacity;
        varying float vFade;
        void main() {
          float age = clamp((uNow - aBirth) / uCapacity, 0.0, 1.0);
          vFade = pow(1.0 - age, ${FADE_EXPONENT.toFixed(1)});
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTail;
        uniform vec3 uHead;
        varying float vFade;
        void main() {
          if (vFade < 0.004) discard;
          gl_FragColor = vec4(mix(uTail, uHead, vFade), vFade);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.line = new THREE.Line(this.geometry, this.material);
    this.line.frustumCulled = false;
  }

  /** 设定逻辑容量与配色，并清空。capacity 须在 [1, TRAIL_CAPACITY] 内 */
  configure(capacity: number, palette: TrailPalette): void {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > TRAIL_CAPACITY) {
      throw new Error(`轨迹容量 ${capacity} 超出 [1, ${TRAIL_CAPACITY}]`);
    }
    this.capacity = capacity;
    const u = this.material.uniforms;
    u.uCapacity.value = capacity;
    (u.uTail.value as THREE.Vector3).set(...palette.tail);
    (u.uHead.value as THREE.Vector3).set(...palette.head);

    this.glowOn = palette.glow === true;
    this.fade = this.glowOn ? (palette.glowFade ?? FADE_EXPONENT) : FADE_EXPONENT;
    this.material.visible = !this.glowOn;
    if (this.glowOn && this.glow?.capacity !== capacity) {
      if (this.glow) {
        this.line.remove(this.glow.object);
        this.glow.dispose();
      }
      this.glow = new GlowTrailLayers(this.positions, capacity, glowColorsOf(palette), FADE_EXPONENT);
      this.line.add(this.glow.object);
    }
    if (this.glow) {
      this.glow.object.visible = this.glowOn;
      if (this.glowOn) {
        this.glow.setColors(glowColorsOf(palette));
        this.glow.setLayers(palette.glowLayers ?? NEUTRAL_LAYERS);
        this.glow.setPresence(1);
        this.glow.setFade(this.fade);
      }
    }
    this.presenceNow = 1;
    this.reset();
  }

  get length(): number {
    return this.count;
  }

  get capacityNow(): number {
    return this.capacity;
  }

  pointBehind(behind: number, out: { x: number; y: number; z: number }): boolean {
    if (!(behind >= 0 && behind < this.count)) return false;
    const slot = (this.head - Math.floor(behind) + this.capacity) % this.capacity;
    out.x = this.positions[slot * 3];
    out.y = this.positions[slot * 3 + 1];
    out.z = this.positions[slot * 3 + 2];
    return true;
  }

  /** 写入一个场景坐标点（映射已由调用方完成） */
  push(x: number, y: number, z: number): void {
    const cap = this.capacity;
    this.clock += 1;
    this.head = (this.head + 1) % cap;
    const i = this.head;

    // 同一份点写入环形槽位与其镜像槽位
    writeVec3(this.positions, i * 3, x, y, z);
    writeVec3(this.positions, (i + cap) * 3, x, y, z);
    this.births[i] = this.clock;
    this.births[i + cap] = this.clock;

    if (this.count < cap) this.count += 1;
    // 未填满时绘制 [0, count)；填满后绘制 [head+1, head+1+capacity)
    this.geometry.setDrawRange(this.count < cap ? 0 : i + 1, this.count);
    this.dirty = true;
    if (this.written !== null) this.written += 1;
  }

  flush(): void {
    if (!this.dirty) return;
    if (this.glowOn && this.glow) {
      this.glow.sync(this.head, this.count, this.written);
    } else {
      this.positionAttr.needsUpdate = true;
      this.birthAttr.needsUpdate = true;
      this.material.uniforms.uNow.value = this.clock;
    }
    this.written = 0;
    this.dirty = false;
  }

  /**
   * 整条轨迹的亮度倍数（0 … 1，只管画法）：三体里被甩出去、再也回不来的那颗星熄灭时，它的轨迹跟着淡掉
   * （haunted-rollout 第 8 步，由皮肤算、经 Simulation.setBodyPresence 设）。只作用于辉光画法；原来的 1 像素线不变。
   */
  setPresence(f: number): void {
    const k = Math.min(Math.max(f, 0), 1);
    if (k === this.presenceNow) return;
    this.presenceNow = k;
    if (this.glowOn) this.glow?.setPresence(k);
  }

  get presence(): number {
    return this.presenceNow;
  }

  get exposurePoints(): number {
    if (this.fade === FADE_EXPONENT) return this.count;
    return Math.min(this.count, Math.round((this.capacity * (FADE_EXPONENT + 1)) / (this.fade + 1)));
  }

  reset(): void {
    this.head = -1;
    this.count = 0;
    this.clock = 0;
    this.births.fill(-1e9);
    this.geometry.setDrawRange(0, 0);
    this.dirty = true;
    this.written = null;
  }
}
