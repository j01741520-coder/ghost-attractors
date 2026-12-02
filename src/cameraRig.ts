import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CameraPose } from './registry';

/** 切换系统时的视角过渡时长（毫秒）：1.2 秒、ease-in-out（2026-11-06 裁定） */
const TRANSITION_MS = 1200;
/** 极角下限：正俯视时不取 0，避免 lookAt 的视线与 up 平行 */
const MIN_POLAR = 1e-3;

const DEG = Math.PI / 180;
const ORIGIN = new THREE.Vector3(0, 0, 0);

function poseToSpherical(pose: CameraPose, out: THREE.Spherical): THREE.Spherical {
  const phi = Math.PI / 2 - pose.elevationDeg * DEG;
  return out.set(
    pose.distance,
    Math.min(Math.max(phi, MIN_POLAR), Math.PI - MIN_POLAR),
    pose.azimuthDeg * DEG,
  );
}

/** 把角度差折到 (−π, π]，让方位角走最短路径 */
function wrapAngle(a: number): number {
  return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * 相机位姿过渡：在球坐标里插值距离、极角、方位角，目标点同时回到原点。
 * 过渡期间禁用 OrbitControls 的输入；每帧须在 controls.update() 之前调用 update()。
 */
export class CameraRig {
  private readonly from = new THREE.Spherical();
  private readonly to = new THREE.Spherical();
  private readonly current = new THREE.Spherical();
  private readonly fromTarget = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private startTime: number | null = null;
  private active = false;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly controls: OrbitControls,
  ) {}

  /** 视角过渡是否进行中（幽灵皮肤的镜头漂移此时让路） */
  get transitioning(): boolean {
    return this.active;
  }

  /** 无动画，直接就位（首屏用） */
  jumpTo(pose: CameraPose): void {
    poseToSpherical(pose, this.to);
    this.controls.target.copy(ORIGIN);
    this.camera.position.setFromSpherical(this.to).add(this.controls.target);
    this.camera.lookAt(this.controls.target);
    this.active = false;
    this.controls.enabled = true;
  }

  /** 从当前位姿平滑过渡到目标位姿；过渡中再次调用会从当时的位姿重新起步 */
  transitionTo(pose: CameraPose): void {
    poseToSpherical(pose, this.to);
    this.startTime = null;
    this.active = true;
    this.controls.enabled = false;
  }

  update(now: number): void {
    if (!this.active) return;

    if (this.startTime === null) {
      this.startTime = now;
      this.fromTarget.copy(this.controls.target);
      this.offset.copy(this.camera.position).sub(this.controls.target);
      this.from.setFromVector3(this.offset);
      this.to.theta = this.from.theta + wrapAngle(this.to.theta - this.from.theta);
    }

    const t = Math.min(Math.max((now - this.startTime) / TRANSITION_MS, 0), 1);
    const e = easeInOutCubic(t);
    this.current.set(
      THREE.MathUtils.lerp(this.from.radius, this.to.radius, e),
      THREE.MathUtils.lerp(this.from.phi, this.to.phi, e),
      THREE.MathUtils.lerp(this.from.theta, this.to.theta, e),
    );
    this.controls.target.lerpVectors(this.fromTarget, ORIGIN, e);
    this.camera.position.setFromSpherical(this.current).add(this.controls.target);

    if (t >= 1) {
      this.active = false;
      this.controls.enabled = true;
    }
  }
}
