import * as THREE from 'three';
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { TrailPointSource } from '../trail';
import {
  lineMaterial,
  type LookUniforms,
  lookUniforms,
  RENDER_ORDER,
  SHADE_ORDER,
  segmentsGeometry,
  smoothstep,
} from './butterfly';
import { PenPose } from './penPose';
import { darkFill, fillGeometry, lineGeometry, type Pt } from './penShapes';
import { HEART as H, rgb, type SystemLook } from './theme';

/* ------------------------------------------------------------------ *
 * 陈氏的笔头：会翻面的心（haunted-rollout，口径与参数见 theme.ts 的 HEART）。
 * 一枚有厚度的心形牌贴在轨迹最新点上，面朝镜头、正立在屏幕上；一面紫、一面橙，绕竖直轴翻。
 * 翻转角与颜色取同一个量：笔尖在两个涡旋连线上的投影 s（与轨迹按位置着色用的是同一个）。
 * 目标角 = π × smoothstep(−soft, +soft, s)，实际角度过一根弹簧，所以每次跳边都看得见翻一下。
 * 局部坐标：心高 1、中心在原点、+y 朝上、+z 朝向镜头；两面线在 z = ±depth，暗膜在 z = 0。
 * 整枚牌放在 pivot 里整体转，所以两面怎么叠、哪面近哪面远，都由透视自己决定；
 * 亮度只按转角分近远：近的一面满亮，远的一面淡出。
 * ------------------------------------------------------------------ */

type Side = NonNullable<SystemLook['side']>;

/** 心形轮廓（经典参数曲线），缩放成高 1、中心在原点（y 在 −0.5 … 0.5）；闭合折线，n 段 */
function heartOutline(n: number): Pt[] {
  const raw: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    raw.push([16 * Math.sin(t) ** 3, 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)]);
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of raw) {
    lo = Math.min(lo, p[1]);
    hi = Math.max(hi, p[1]);
  }
  const k = 1 / (hi - lo);
  const mid = (hi + lo) / 2;
  return raw.map(([x, y]): Pt => [x * k, (y - mid) * k]);
}

const OUTLINE = heartOutline(72);

export class HeartHead {
  /** 放到场景里的根节点：位置与朝向（跟着镜头）每帧更新 */
  readonly object = new THREE.Group();
  /** 绕竖直轴翻的那一层 */
  private readonly pivot = new THREE.Group();
  /** 牌的边：转到侧面时两面之间的短线 */
  private readonly edge = new THREE.Group();
  /** 紫面、橙面、牌边各一份配色 */
  private readonly minus = lookUniforms();
  private readonly plus = lookUniforms();
  private readonly rim = lookUniforms();
  private readonly shade = darkFill(H.shade.color, H.shade.alpha);
  private readonly materials: THREE.Material[] = [this.shade];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly pose = new PenPose();

  /** 翻转角（0 = 紫面朝镜头，π = 橙面朝镜头）与角速度 */
  private angle = 0;
  private vel = 0;
  /** 切换仪式里的显现进度（0 … 1） */
  private presence = 1;

  constructor() {
    const setLook = (u: LookUniforms, look: { inner: string; rim: string; tip: string }, body: string): void => {
      u.uCenter.value = 1;
      u.uBodyLight.value = 1;
      u.uInner.value.set(...rgb(look.inner));
      u.uRim.value.set(...rgb(look.rim));
      u.uTip.value.set(...rgb(look.tip));
      u.uBody.value.set(...rgb(body));
    };
    setLook(this.minus, H.looks.minus, H.edge.color);
    setLook(this.plus, H.looks.plus, H.edge.color);
    setLook(this.rim, H.looks.minus, H.edge.color);
    this.applyLight();

    const material = (halo: boolean, u: LookUniforms): LineMaterial => {
      const m = halo
        ? lineMaterial(true, H.halo.widthPx, H.halo.alpha, u)
        : lineMaterial(false, H.core.widthPx, H.core.alpha, u);
      this.materials.push(m);
      return m;
    };
    const add = (parent: THREE.Object3D, obj: THREE.Object3D, order = RENDER_ORDER): void => {
      obj.frustumCulled = false;
      obj.renderOrder = order;
      parent.add(obj);
    };
    const pairOf = (g: LineSegmentsGeometry, u: LookUniforms, parent: THREE.Object3D): void => {
      add(parent, new LineSegments2(g, material(true, u)));
      add(parent, new LineSegments2(g, material(false, u)));
    };

    // 两面：心尖（y = −0.5）取 inner，两个鼓包的顶取 tip
    const faceU = (p: Pt): number => p[1] + 0.5;
    const faceMinus = lineGeometry([OUTLINE], 0, { z: H.depth, u: faceU });
    const facePlus = lineGeometry([OUTLINE], 0, { z: -H.depth, u: faceU });
    this.geometries.push(faceMinus, facePlus);
    pairOf(faceMinus, this.minus, this.pivot);
    pairOf(facePlus, this.plus, this.pivot);

    // 暗膜
    const fill = fillGeometry([0, -0.04], OUTLINE, true);
    this.geometries.push(fill);
    add(this.pivot, new THREE.Mesh(fill, this.shade), SHADE_ORDER);

    // 牌的边：每隔几个点一根，连起两面
    const pos: number[] = [];
    const par: number[] = [];
    for (let i = 0; i < OUTLINE.length - 1; i += 3) {
      const [x, y] = OUTLINE[i];
      pos.push(x, y, H.depth, x, y, -H.depth);
      par.push(0, 1, 1, 0, 1, 1);
    }
    const rimGeometry = segmentsGeometry(pos, par);
    this.geometries.push(rimGeometry);
    pairOf(rimGeometry, this.rim, this.edge);
    this.pivot.add(this.edge);

    this.object.add(this.pivot);
    this.object.scale.setScalar(H.scale);
    this.object.visible = false;
  }

  /** 亮度：转角决定哪面近哪面远（近的满亮、远的淡出），牌的边在侧面时才亮；整体随显现进度淡入 */
  private applyLight(): void {
    const k = this.presence;
    const c = Math.cos(this.angle);
    const far = (m: number): number => 1 - smoothstep(H.far[0], H.far[1], m);
    // 紫面在 z = +depth，转角 0 时朝向镜头；橙面在 z = −depth，转角 π 时朝向镜头
    const wMinus = c >= 0 ? 1 : far(-c);
    const wPlus = c <= 0 ? 1 : far(c);
    this.minus.uLight.value = H.intensity * wMinus * k;
    this.plus.uLight.value = H.intensity * wPlus * k;
    this.rim.uLight.value = H.edge.intensity * Math.abs(Math.sin(this.angle)) * k;
    this.shade.uniforms.uAlpha.value = H.shade.alpha * k;
  }

  /** 切换仪式里随显现进度淡入（0 … 1）：线和暗膜一起淡，免得黑影先于轨迹出现 */
  setPresence(f: number): void {
    this.presence = Math.min(Math.max(f, 0), 1);
    this.applyLight();
  }

  /**
   * 每帧调用（渲染之前）。source = 心跟的轨迹（null 时隐藏）；dt = 本帧真实时长（秒）；
   * stepPhase = 不足一步的累计进度；stepsPerSecond = 当前推进速率；viewWidthPx / viewHeightPx = 画布 CSS 尺寸；
   * side = 系统登记的按位置着色（CHEN_LOOK.side）：翻转角取笔尖在 side.dir 上的投影。
   */
  update(
    dt: number,
    source: TrailPointSource | null,
    stepPhase: number,
    stepsPerSecond: number,
    camera: THREE.PerspectiveCamera,
    viewWidthPx: number,
    viewHeightPx: number,
    side: Side,
  ): void {
    const pose = this.pose;
    if (!pose.update(source, dt, stepPhase, stepsPerSecond, camera, viewWidthPx, viewHeightPx)) {
      this.object.visible = false;
      return;
    }
    const step = Math.min(Math.max(dt, 0), 0.1);

    // 翻转角：目标由投影 s 定（与轨迹着色同一个量），实际角度过弹簧
    const s = pose.pos.x * side.dir[0] + pose.pos.y * side.dir[1] + pose.pos.z * side.dir[2];
    const target = Math.PI * smoothstep(-side.soft, side.soft, s);
    if (pose.jumped) {
      this.angle = target;
      this.vel = 0;
    } else {
      const w = 2 * Math.PI * H.flip.hz;
      let left = step;
      while (left > 1e-6) {
        const h = Math.min(left, 1 / 120);
        left -= h;
        this.vel += (w * w * (target - this.angle) - 2 * H.flip.damping * w * this.vel) * h;
        this.angle += this.vel * h;
      }
      this.angle = Math.min(Math.max(this.angle, -0.4), Math.PI + 0.4);
    }

    this.object.position.copy(pose.pos);
    this.object.quaternion.copy(camera.quaternion);
    this.pivot.rotation.y = this.angle;
    this.edge.visible = Math.abs(Math.sin(this.angle)) > 0.04;
    this.applyLight();
    this.object.visible = true;
  }

  /** 皮肤重新打开、换了笔头种类时调用：下一帧直接落到轨迹头上 */
  reset(): void {
    this.pose.reset();
    this.angle = 0;
    this.vel = 0;
    this.object.visible = false;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
