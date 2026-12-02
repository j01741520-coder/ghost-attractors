import * as THREE from 'three';
import type { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import type { TrailPointSource } from '../trail';
import { lineMaterial, lookUniforms, RENDER_ORDER, SHADE_ORDER, smoothstep } from './butterfly';
import { PenPose } from './penPose';
import { circle, darkFill, fillGeometry, lineGeometry, type Pt } from './penShapes';
import { rgb, SNAKE as S } from './theme';

/* ------------------------------------------------------------------ *
 * 罗斯勒的笔头：雾蛇的蛇头（haunted-rollout，口径与参数见 theme.ts 的 SNAKE）。
 * 蛇身就是轨迹；这里只画头：俯视的头部轮廓（细颈、鼓起的颊、圆钝的吻）、两只琥珀色发光的眼睛，和一条分叉的信子。
 * 局部坐标：+y 朝前（头长 = 1，颈端在 y = 0，轨迹最新点就落在原点），+x 是右侧，+z 朝向镜头；
 * 头贴在屏幕平面上，随速度方向整体转动，左右对称，所以怎么转都不会倒过来。
 * 两个动作取方程里的真实量：笔头往上窜时嘴张开（吻前亮起一个口、头胀大一圈、眼睛更亮）；绕洞每转一圈吐一次信子。
 * 看样经过见 theme.ts 的 SNAKE（侧面 → 俯视尖吻 → 现在这版）。
 * 发光线和暗膜沿用蝴蝶的材质（butterfly.ts 导出的 lineMaterial 等）；头的轮廓按位置从颈到吻尖渐变，
 * 眼睛、张开的口和信子各有自己的一份颜色（lookUniforms 每份独立）。
 * ------------------------------------------------------------------ */

/** 右半边的头部轮廓：细颈 → 鼓起的颊（最宽在 0.38 处）→ 圆钝的吻尖（x = 0）；左半边镜像 */
const HALF: readonly Pt[] = [
  [0.075, 0],
  [0.085, 0.07],
  [0.125, 0.15],
  [0.185, 0.23],
  [0.235, 0.31],
  [0.25, 0.38],
  [0.24, 0.47],
  [0.215, 0.57],
  [0.185, 0.67],
  [0.155, 0.77],
  [0.125, 0.86],
  [0.09, 0.935],
  [0.045, 0.98],
  [0, 0.995],
];
/** 整圈轮廓：左颈 → 吻尖 → 右颈（颈端那一条边不画，轨迹从那里接上） */
const OUTLINE: readonly Pt[] = [
  ...HALF.map(([x, y]): Pt => [-x, y]),
  ...HALF.slice(0, -1).reverse(),
];
/** 眼睛：斜放的发光短线（后外端 → 前内端），在颊的前上方；左眼镜像 */
const EYE: readonly Pt[] = [[0.165, 0.53], [0.125, 0.61]];
const EYES: readonly (readonly Pt[])[] = [EYE, EYE.map(([x, y]): Pt => [-x, y])];
/** 张开的口：单位圆，放在吻里面（整圈都在头的轮廓以内），按 S.mouth.size 缩放；毒牙用同一套单位坐标，嘴张得越大伸得越长 */
const MOUTH_CENTER: Pt = [0, 0.82];
const FANGS: readonly (readonly Pt[])[] = [
  [[-0.5, 0.667], [-0.667, 2]],
  [[0.5, 0.667], [0.667, 2]],
];
/** 信子：从吻尖伸出，末端分叉（相对吻尖） */
const TONGUE_ROOT: Pt = [0, 0.995];
const TONGUE: readonly (readonly Pt[])[] = [
  [[0, 0], [0, 0.3]],
  [[0, 0.3], [0.07, 0.46]],
  [[0, 0.3], [-0.07, 0.46]],
];

export class SnakeHead {
  /** 放到场景里的根节点：位置、朝向、缩放每帧更新 */
  readonly object = new THREE.Group();
  private readonly mouth = new THREE.Group();
  private readonly tongue = new THREE.Group();
  /** 头的轮廓与信子的配色（信子取 uBody） */
  private readonly uniforms = lookUniforms();
  /** 眼睛与张开的口的配色（一律取 uBody） */
  private readonly warm = lookUniforms();
  private readonly shade = darkFill(S.shade.color, S.shade.alpha);
  private readonly materials: THREE.Material[] = [this.shade];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly pose = new PenPose();

  private open = 0;
  /** 切换仪式里的显现进度（0 … 1） */
  private presence = 1;
  /** 吐信计时：< 0 = 没在吐 */
  private flick = -1;
  private prevAngle = 0;
  private readonly f = new THREE.Vector3(1, 0, 0);
  private readonly right = new THREE.Vector3(0, -1, 0);
  private readonly view = new THREE.Vector3();
  private readonly target = new THREE.Quaternion();
  private readonly basis = new THREE.Matrix4();

  constructor() {
    const u = this.uniforms;
    u.uCenter.value = 1;
    u.uBodyLight.value = 0.9;
    u.uInner.value.set(...rgb(S.look.inner));
    u.uRim.value.set(...rgb(S.look.rim));
    u.uTip.value.set(...rgb(S.look.tip));
    u.uBody.value.set(...rgb(S.tongue.color));
    const w = this.warm;
    w.uCenter.value = 1;
    w.uBodyLight.value = 1;
    w.uBody.value.set(...rgb(S.eye.color));
    this.applyLight();

    const halo = lineMaterial(true, S.halo.widthPx, S.halo.alpha, u);
    const core = lineMaterial(false, S.core.widthPx, S.core.alpha, u);
    const mouthHalo = lineMaterial(true, S.halo.widthPx, S.halo.alpha, w);
    const mouthCore = lineMaterial(false, S.core.widthPx, S.core.alpha, w);
    const eyeHalo = lineMaterial(true, S.eye.halo.widthPx, S.eye.halo.alpha, w);
    const eyeCore = lineMaterial(false, S.eye.core.widthPx, S.eye.core.alpha, w);
    this.materials.push(halo, core, mouthHalo, mouthCore, eyeHalo, eyeCore);

    const add = (parent: THREE.Object3D, obj: THREE.Object3D, order = RENDER_ORDER): void => {
      obj.frustumCulled = false;
      obj.renderOrder = order;
      parent.add(obj);
    };
    const lines = (
      parent: THREE.Object3D,
      polylines: readonly (readonly Pt[])[],
      kind: number,
      haloMaterial: LineMaterial,
      coreMaterial: LineMaterial,
    ): void => {
      const g = lineGeometry(polylines, kind);
      this.geometries.push(g);
      add(parent, new LineSegments2(g, haloMaterial));
      add(parent, new LineSegments2(g, coreMaterial));
    };

    // 头：轮廓 + 暗膜；眼睛压在暗膜上面
    lines(this.object, [OUTLINE], 0, halo, core);
    const fill = fillGeometry([0, 0.4], OUTLINE, true);
    this.geometries.push(fill);
    add(this.object, new THREE.Mesh(fill, this.shade), SHADE_ORDER);
    lines(this.object, EYES, 1, eyeHalo, eyeCore);

    // 张开的口：单位圆，位置在吻前，大小每帧按张开程度设
    this.mouth.position.set(MOUTH_CENTER[0], MOUTH_CENTER[1], 0);
    lines(this.mouth, [circle(0, 0, 1, 14)], 1, mouthHalo, mouthCore);
    lines(this.mouth, FANGS, 0, halo, core);
    this.mouth.visible = false;
    this.object.add(this.mouth);

    // 信子
    this.tongue.position.set(TONGUE_ROOT[0], TONGUE_ROOT[1], 0);
    lines(this.tongue, TONGUE, 1, halo, core);
    this.tongue.visible = false;
    this.object.add(this.tongue);

    this.object.scale.setScalar(S.scale);
    this.object.visible = false;
  }

  /** 亮度与暗膜浓度：随显现进度淡入，眼睛随张嘴程度更亮 */
  private applyLight(): void {
    const k = this.presence;
    this.uniforms.uLight.value = S.intensity * k;
    this.warm.uLight.value = S.eye.intensity * (1 + S.eye.flare * this.open) * k;
    this.shade.uniforms.uAlpha.value = S.shade.alpha * k;
  }

  /** 切换仪式里随显现进度淡入（0 … 1）：线和暗膜一起淡，免得黑影先于轨迹出现 */
  setPresence(f: number): void {
    this.presence = Math.min(Math.max(f, 0), 1);
    this.applyLight();
  }

  /**
   * 每帧调用（渲染之前）。source = 蛇跟的轨迹（null 时隐藏）；dt = 本帧真实时长（秒）；
   * stepPhase = 不足一步的累计进度；stepsPerSecond = 当前推进速率；viewWidthPx / viewHeightPx = 画布 CSS 尺寸。
   */
  update(
    dt: number,
    source: TrailPointSource | null,
    stepPhase: number,
    stepsPerSecond: number,
    camera: THREE.PerspectiveCamera,
    viewWidthPx: number,
    viewHeightPx: number,
  ): void {
    const pose = this.pose;
    if (!pose.update(source, dt, stepPhase, stepsPerSecond, camera, viewWidthPx, viewHeightPx)) {
      this.object.visible = false;
      return;
    }
    const step = Math.min(Math.max(dt, 0), 0.1);

    // 朝向：前进方向压进屏幕平面；右 = 前进方向 × 视线，背朝镜头（+z = 视线），随头整体转动
    const view = this.view.subVectors(camera.position, pose.pos).normalize();
    const f = this.f.copy(pose.forward).addScaledVector(view, -pose.forward.dot(view));
    if (f.lengthSq() > 1e-6) f.normalize();
    this.right.crossVectors(f, view).normalize();
    this.basis.makeBasis(this.right, f, view);
    this.target.setFromRotationMatrix(this.basis);
    if (pose.jumped) this.object.quaternion.copy(this.target);
    else this.object.quaternion.slerp(this.target, 1 - Math.exp(-step / S.turnSeconds));
    this.object.position.copy(pose.pos);

    // 张嘴：笔头往上窜时吻前亮起一个口、头胀大一圈、眼睛更亮
    const m = S.mouth;
    const goal = smoothstep(m.rise[0], m.rise[1], pose.rise);
    const tau = goal > this.open ? m.attackSeconds : m.releaseSeconds;
    this.open = pose.jumped ? 0 : this.open + (goal - this.open) * (1 - Math.exp(-step / tau));
    this.mouth.visible = this.open > 0.04;
    this.mouth.scale.set(Math.max(m.size[0] * this.open, 1e-4), Math.max(m.size[1] * this.open, 1e-4), 1);
    this.object.scale.setScalar(S.scale * (1 + m.swell * this.open));
    this.applyLight();

    // 吐信：绕洞心的角度每从负穿到正一次（转满一圈）吐一次
    const angle = Math.atan2(pose.pos.z - S.hole.z, pose.pos.x - S.hole.x);
    if (pose.jumped) this.flick = -1;
    else if (this.prevAngle < 0 && angle >= 0 && Math.abs(angle - this.prevAngle) < 1) this.flick = 0;
    this.prevAngle = angle;
    const t = S.tongue;
    const total = t.outSeconds + t.holdSeconds + t.backSeconds;
    let out = 0;
    if (this.flick >= 0) {
      this.flick += step;
      if (this.flick > total) this.flick = -1;
      else if (this.flick < t.outSeconds) out = this.flick / t.outSeconds;
      else if (this.flick < t.outSeconds + t.holdSeconds) out = 1;
      else out = 1 - (this.flick - t.outSeconds - t.holdSeconds) / t.backSeconds;
    }
    out *= 1 - smoothstep(0.1, 0.4, this.open);
    this.tongue.visible = out > 0.01;
    this.tongue.scale.set(1, Math.max(out, 1e-4), 1);

    this.object.visible = true;
  }

  /** 皮肤重新打开、换了笔头种类时调用：下一帧直接落到轨迹头上 */
  reset(): void {
    this.pose.reset();
    this.open = 0;
    this.flick = -1;
    this.object.visible = false;
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
