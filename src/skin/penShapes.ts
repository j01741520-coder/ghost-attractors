import * as THREE from 'three';
import type { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { segmentsGeometry } from './butterfly';
import { glowGain } from './glowTrail';
import { rgb } from './theme';

/* ------------------------------------------------------------------ *
 * 笔头角色（雾蛇、会翻面的心……）共用的画图小工具：折线 → 发光线段几何、暗膜三角扇、暗膜材质。
 * 从 snakeHead.ts 里原样搬出来，逻辑没变。
 * ------------------------------------------------------------------ */

export type Pt = readonly [number, number];

export const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);

/** 圆（n 段，闭合折线） */
export function circle(cx: number, cy: number, r: number, n: number): Pt[] {
  return Array.from({ length: n + 1 }, (_, i): Pt => [cx + Math.cos((i / n) * Math.PI * 2) * r, cy + Math.sin((i / n) * Math.PI * 2) * r]);
}

/**
 * 折线 → 发光线段几何：r = 取配色的位置参数（0 … 1，只有 kind 0 用；默认沿 y 方向的位置，opts.u 可改），
 * g = 种类（0 取按位置渐变的配色，1 取 uBody 色），b = 亮度比例（全 1）。opts.z = 整组线所在的深度（默认 0）。
 */
export function lineGeometry(
  polylines: readonly (readonly Pt[])[],
  kind: number,
  opts: { readonly z?: number; readonly u?: (p: Pt) => number; readonly e?: number } = {},
): LineSegmentsGeometry {
  const z = opts.z ?? 0;
  const u = opts.u ?? ((p: Pt): number => clamp01(p[1]));
  const e = opts.e ?? 1;
  const pos: number[] = [];
  const par: number[] = [];
  for (const poly of polylines) {
    for (let i = 1; i < poly.length; i++) {
      for (const p of [poly[i - 1], poly[i]]) {
        pos.push(p[0], p[1], z);
        par.push(kind === 0 ? clamp01(u(p)) : 0, kind, e);
      }
    }
  }
  return segmentsGeometry(pos, par);
}

/** 暗膜：从 center 向 ring 上相邻两点拉三角形（closed = 最后一点与第一点也连） */
export function fillGeometry(center: Pt, ring: readonly Pt[], closed: boolean): THREE.BufferGeometry {
  const pos: number[] = [];
  const n = ring.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    for (const p of [center, ring[i], ring[(i + 1) % n]]) pos.push(p[0], p[1], 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/**
 * 发光膜的三角扇：从 center 向 ring 上相邻两点拉三角形，每个顶点一个 aAlpha（中心 centerAlpha，环上按 ringAlpha 取），
 * 透明度在三角形内线性过渡：中间淡、边上亮，像半透明的伞。closed 同 fillGeometry。
 */
export function glowFillGeometry(
  center: Pt,
  ring: readonly Pt[],
  closed: boolean,
  centerAlpha: number,
  ringAlpha: (p: Pt) => number,
): THREE.BufferGeometry {
  const pos: number[] = [];
  const alpha: number[] = [];
  const n = ring.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    pos.push(center[0], center[1], 0, a[0], a[1], 0, b[0], b[1], 0);
    alpha.push(centerAlpha, ringAlpha(a), ringAlpha(b));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alpha, 1));
  return g;
}

/**
 * 发光膜材质：加色混合，颜色固定，透明度取顶点的 aAlpha；亮度乘全局的辉光增益（与发光线同一个 glowGain），
 * 再乘 uLight（调用方按显现进度与动作改）
 */
export function glowFill(color: string, intensity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Vector3(...rgb(color)) },
      uGain: glowGain,
      uLight: { value: intensity },
    },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uGain;
      uniform float uLight;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4( uColor * uGain * uLight, vAlpha );
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

/** 暗膜材质：普通混合，固定颜色与透明度，压暗角色后面的轨迹 */
export function darkFill(color: string, alpha: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Vector3(...rgb(color)) }, uAlpha: { value: alpha } },
    vertexShader: /* glsl */ `
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uAlpha;
      void main() {
        gl_FragColor = vec4( uColor, uAlpha );
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
  });
}
