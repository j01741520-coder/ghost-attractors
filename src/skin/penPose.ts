import * as THREE from 'three';
import type { TrailPointSource } from '../trail';
import { lerp } from './butterfly';
import { BUTTERFLY as B } from './theme';

/* ------------------------------------------------------------------ *
 * 笔头角色的位姿跟踪（haunted-rollout 的雾蛇起，之后的角色共用）：
 * 只读轨迹缓冲，不碰积分状态。位置 = 最新点与前一点之间按「不足一步的累计进度」插值（落后最新点不到一步，
 * 免得每帧一步两步交替时一顿一顿）；方向 = 最新点减去往回 lookBehind 个点；
 * 屏幕速度 = 这段位移投影到画布上的像素数 × 当前推进速率，再平滑。参数沿用蝴蝶的（theme.ts 的 BUTTERFLY）。
 *
 * 蝴蝶自己的同一套逻辑仍写在 butterfly.ts 里，没有改成用它：改了要再证一遍洛伦兹逐像素不变，不值得。
 * 两份公式相同，要合并留到收尾。
 * ------------------------------------------------------------------ */
export class PenPose {
  /** 插值后的位置（场景坐标） */
  readonly pos = new THREE.Vector3();
  /** 速度方向（单位向量，场景坐标） */
  readonly forward = new THREE.Vector3(0, 1, 0);
  /** 往回看的那几步里，每步在场景 y 方向（竖直）上的位移：> 0 = 往上走 */
  rise = 0;
  /** 笔头的屏幕速度（像素 / 秒，已平滑） */
  speedPx = 0;
  /** 本帧位置是不是突然跳了（第一帧、切系统、开双生、安全阀重置）：角色要直接落过去，不平滑 */
  jumped = true;

  private hasPose = false;
  private readonly last = new THREE.Vector3();
  private readonly a = { x: 0, y: 0, z: 0 };
  private readonly b = { x: 0, y: 0, z: 0 };
  private readonly head = new THREE.Vector3();
  private readonly tail = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Vector3();

  /**
   * 每帧调用（渲染之前）。dt = 本帧真实时长（秒）；stepPhase = 不足一步的累计进度（0 … 1）；
   * stepsPerSecond = 当前推进速率。source 为空或没有点时返回 false（角色隐藏）。
   */
  update(
    source: TrailPointSource | null,
    dt: number,
    stepPhase: number,
    stepsPerSecond: number,
    camera: THREE.PerspectiveCamera,
    viewWidthPx: number,
    viewHeightPx: number,
  ): boolean {
    if (!source || source.length < 1 || !source.pointBehind(0, this.a)) {
      this.hasPose = false;
      return false;
    }
    const step = Math.min(Math.max(dt, 0), 0.1);
    this.head.set(this.a.x, this.a.y, this.a.z);
    if (source.length >= 2 && source.pointBehind(1, this.b)) {
      const t = Math.min(Math.max(stepPhase, 0), 1);
      this.pos.set(lerp(this.b.x, this.head.x, t), lerp(this.b.y, this.head.y, t), lerp(this.b.z, this.head.z, t));
    } else {
      this.pos.copy(this.head);
    }
    this.jumped = !this.hasPose || this.pos.distanceTo(this.last) > B.teleport;

    const back = Math.min(B.lookBehind, source.length - 1);
    if (back >= 1 && source.pointBehind(back, this.b)) {
      this.tail.set(this.b.x, this.b.y, this.b.z);
      this.dir.subVectors(this.head, this.tail);
      if (this.dir.lengthSq() > 1e-12) this.forward.copy(this.dir).normalize();
      this.rise = (this.head.y - this.tail.y) / back;
      const px = this.screenDistance(this.head, this.tail, camera, viewWidthPx, viewHeightPx) / back;
      const targetSpeed = px * stepsPerSecond;
      this.speedPx = this.jumped ? targetSpeed : lerp(this.speedPx, targetSpeed, 1 - Math.exp(-step / B.speedSeconds));
    } else {
      this.rise = 0;
      if (this.jumped) this.speedPx = 0;
    }
    this.last.copy(this.pos);
    this.hasPose = true;
    return true;
  }

  /** 皮肤重新打开、换了笔头种类时调用：下一帧直接落到轨迹头上 */
  reset(): void {
    this.hasPose = false;
  }

  /** 两个场景点投影到画布上的距离（CSS 像素） */
  private screenDistance(
    a: THREE.Vector3,
    b: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
  ): number {
    this.p.copy(a).project(camera);
    this.q.copy(b).project(camera);
    return Math.hypot((this.p.x - this.q.x) * width * 0.5, (this.p.y - this.q.y) * height * 0.5);
  }
}
