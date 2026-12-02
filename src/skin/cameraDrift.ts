import type * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DRIFT } from './theme';

const DEG = Math.PI / 180;

/* ------------------------------------------------------------------ *
 * 镜头漂移（幽灵皮肤 v2，2026-11-06 用户批准）：闲置时绕竖直轴在当前视角附近左右缓慢摆动，
 * 偏移 = 幅度 × sin(2π t / 周期)，每帧只转「本帧偏移 − 上帧偏移」，所以摆动的中心就是开始漂移时的视角。
 * 用户拖拽或缩放（OrbitControls 的 start）立即停；停手（end）后等 resumeAfterSeconds 秒，从 0 相位重新开始，
 * 不会跳回原来的视角。调用方在视角过渡期间传 allowed = false。参数见 theme.ts 的 DRIFT。
 * ------------------------------------------------------------------ */
export class CameraDrift {
  private interacting = false;
  private idleSince = -Infinity;
  private cycleStart: number | null = null;
  private lastOffset = 0;
  private now = 0;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly controls: OrbitControls,
  ) {
    controls.addEventListener('start', () => {
      this.interacting = true;
      this.cycleStart = null;
    });
    controls.addEventListener('end', () => {
      this.interacting = false;
      this.idleSince = this.now;
    });
  }

  /** 每帧在 controls.update() 之前调用；now = 秒 */
  update(now: number, allowed: boolean): void {
    this.now = now;
    if (!allowed || this.interacting || now - this.idleSince < DRIFT.resumeAfterSeconds) {
      this.cycleStart = null;
      return;
    }
    if (this.cycleStart === null) {
      this.cycleStart = now;
      this.lastOffset = 0;
    }
    const offset = DRIFT.amplitudeDeg * DEG * Math.sin((2 * Math.PI * (now - this.cycleStart)) / DRIFT.periodSeconds);
    const delta = offset - this.lastOffset;
    this.lastOffset = offset;
    if (delta === 0) return;

    // 绕目标点的竖直轴转 delta：方位角口径同 CameraRig（0° 在 +Z，正值转向 +X）
    const target = this.controls.target;
    const p = this.camera.position;
    const dx = p.x - target.x;
    const dz = p.z - target.z;
    const c = Math.cos(delta);
    const s = Math.sin(delta);
    p.x = target.x + dx * c + dz * s;
    p.z = target.z + dz * c - dx * s;
    this.camera.lookAt(target);
  }
}
