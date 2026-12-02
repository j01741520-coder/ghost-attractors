import * as THREE from 'three';
import type { ParamSlider } from './registry';

/** 导出分辨率 = 当前画布（帧缓冲）的 2 倍 */
const POSTER_SCALE = 2;
/** 2D 画布单边上限（主流浏览器 16384），与 WebGL 渲染缓冲上限取小 */
const CANVAS_2D_MAX_SIDE = 16384;

/** 水印样式：字号、边距是 CSS 像素口径，导出时乘以渲染像素比 */
export interface WatermarkStyle {
  readonly titleFont: string;
  readonly textFont: string;
  readonly titlePx: number;
  readonly textPx: number;
  readonly lineHeight: number;
  /** 距画面边缘 */
  readonly marginPx: number;
  readonly titleColor: string;
  readonly textColor: string;
  readonly shadowColor: string;
  readonly shadowBlurPx: number;
}

/** 默认水印样式（普通皮肤）；幽灵皮肤的样式见 skin/theme.ts 的 POSTER_WATERMARK */
const DEFAULT_WATERMARK: WatermarkStyle = {
  titleFont: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  textFont: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  titlePx: 14,
  textPx: 12,
  lineHeight: 1.6,
  marginPx: 20,
  titleColor: 'rgba(166, 250, 255, 0.62)',
  textColor: 'rgba(166, 250, 255, 0.46)',
  shadowColor: 'rgba(0, 0, 0, 0.6)',
  shadowBlurPx: 3,
};

/** 选角时忽略的暗像素：亮度（RGB 均值）不超过此值视为背景 */
const INK_THRESHOLD = 24;

export type Corner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
/** 选角优先顺序：几个角一样空时取靠前的 */
const CORNER_ORDER: readonly Corner[] = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];

export interface PosterInfo {
  /** 系统名 */
  readonly title: string;
  /** 一行公式 */
  readonly formula: string;
  /** 当前参数，一行 */
  readonly params: string;
  /** 文件名（含 .png） */
  readonly fileName: string;
}

export interface PosterTarget {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** 渲染像素比变化时通知（按像素定尺寸的对象需同步） */
  readonly onPixelRatio: (pixelRatio: number) => void;
  /** 渲染一帧到画布；不填 = renderer.render(scene, camera)。幽灵皮肤走后期合成 */
  readonly render?: () => void;
}

export interface PosterResult {
  readonly width: number;
  readonly height: number;
  /** 实际倍数（相对当前画布）；低于 2 表示受 GPU / 浏览器尺寸上限压低 */
  readonly scale: number;
  readonly corner: Corner;
  /** 四个角水印区域内的亮像素量（选角依据） */
  readonly inkByCorner: Readonly<Record<Corner, number>>;
}

/** 参数一行：有滑杆的用滑杆符号与小数位，其余用参数键名、最多 6 位有效数字 */
export function formatParams(
  params: Readonly<Record<string, number>>,
  sliders: readonly ParamSlider[],
): string {
  return Object.entries(params)
    .map(([key, value]) => {
      const slider = sliders.find((s) => s.key === key);
      const text = slider ? value.toFixed(slider.decimals) : String(Number(value.toPrecision(6)));
      return `${slider?.symbol ?? key} = ${text}`;
    })
    .join('   ');
}

/** 文件名用的本地时间戳：yyyyMMdd-HHmmss */
export function timestamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

/**
 * 把当前画面按画布 2 倍分辨率导出为 PNG 并触发下载。
 *
 * 做法：临时把渲染像素比调到 2 倍，在同一任务内渲染一帧并拷到 2D 画布，随即恢复并重渲染一帧，
 * 屏幕上不会出现放大的那一帧。只导出 WebGL 画面，页面上的按钮与面板不进海报。
 * 水印放在内容最少的一角：量四个角水印区域内的亮像素，取最少的一角。
 */
export async function exportPoster(
  target: PosterTarget,
  info: PosterInfo,
  style: WatermarkStyle = DEFAULT_WATERMARK,
): Promise<PosterResult> {
  const { renderer, scene, camera, onPixelRatio } = target;
  const render = target.render ?? (() => renderer.render(scene, camera));
  // 水印用网页字体时先等它加载完，否则画布会退回后备字体
  await document.fonts?.load(`${style.titlePx}px ${style.titleFont}`).catch(() => undefined);
  const basePixelRatio = renderer.getPixelRatio();
  const css = renderer.getSize(new THREE.Vector2());

  // 单边上限：WebGL 渲染缓冲、视口、2D 画布三者取小；超限时按比例压低倍数
  const gl = renderer.getContext();
  const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
  const maxSide = Math.min(
    gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    maxViewport[0],
    maxViewport[1],
    CANVAS_2D_MAX_SIDE,
  );
  const pixelRatio = Math.min(basePixelRatio * POSTER_SCALE, maxSide / css.x, maxSide / css.y);

  const out = document.createElement('canvas');
  // 选角要读四次像素，按浏览器建议声明频繁回读
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 2D 画布');

  try {
    renderer.setPixelRatio(pixelRatio);
    onPixelRatio(pixelRatio);
    render();
    const src = renderer.domElement;
    out.width = src.width;
    out.height = src.height;
    // 未开 preserveDrawingBuffer：必须与 render 在同一任务内拷贝
    ctx.drawImage(src, 0, 0);
  } finally {
    renderer.setPixelRatio(basePixelRatio);
    onPixelRatio(basePixelRatio);
    render();
  }

  const { corner, inkByCorner } = drawWatermark(ctx, out.width, out.height, pixelRatio, info, style);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG 编码失败');
  download(blob, info.fileName);

  return {
    width: out.width,
    height: out.height,
    scale: pixelRatio / basePixelRatio,
    corner,
    inkByCorner,
  };
}

interface Line {
  readonly text: string;
  readonly px: number;
  readonly color: string;
  readonly family: string;
}

function drawWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pixelRatio: number,
  info: PosterInfo,
  w: WatermarkStyle,
): { corner: Corner; inkByCorner: Record<Corner, number> } {
  const lines: Line[] = [
    { text: info.title, px: w.titlePx * pixelRatio, color: w.titleColor, family: w.titleFont },
    { text: info.formula, px: w.textPx * pixelRatio, color: w.textColor, family: w.textFont },
    { text: info.params, px: w.textPx * pixelRatio, color: w.textColor, family: w.textFont },
  ];
  const fontOf = (line: Line) => `${line.px}px ${line.family}`;

  let blockW = 0;
  let blockH = 0;
  for (const line of lines) {
    ctx.font = fontOf(line);
    blockW = Math.max(blockW, ctx.measureText(line.text).width);
    blockH += line.px * w.lineHeight;
  }
  blockW = Math.ceil(blockW);
  blockH = Math.ceil(blockH);
  const margin = w.marginPx * pixelRatio;

  const rectOf = (corner: Corner) => ({
    x: corner.endsWith('left') ? margin : width - margin - blockW,
    y: corner.startsWith('top') ? margin : height - margin - blockH,
  });

  // 量各角水印区域内的亮像素（此时画布上只有渲染画面）
  const inkByCorner = {} as Record<Corner, number>;
  for (const corner of CORNER_ORDER) {
    const { x, y } = rectOf(corner);
    const data = ctx.getImageData(Math.max(0, Math.floor(x)), Math.max(0, Math.floor(y)), blockW, blockH).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (lum > INK_THRESHOLD) ink += lum - INK_THRESHOLD;
    }
    inkByCorner[corner] = Math.round(ink);
  }
  const minInk = Math.min(...CORNER_ORDER.map((c) => inkByCorner[c]));
  // 差别在 5% 以内视为一样空，按优先顺序取
  const corner = CORNER_ORDER.find((c) => inkByCorner[c] <= minInk * 1.05) ?? 'bottom-left';

  const { x, y } = rectOf(corner);
  const alignRight = corner.endsWith('right');
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = alignRight ? 'right' : 'left';
  ctx.shadowColor = w.shadowColor;
  ctx.shadowBlur = w.shadowBlurPx * pixelRatio;
  let cy = y;
  for (const line of lines) {
    ctx.font = fontOf(line);
    ctx.fillStyle = line.color;
    // 行内垂直居中：行高多出的部分上下均分
    ctx.fillText(line.text, alignRight ? x + blockW : x, cy + (line.px * (w.lineHeight - 1)) / 2);
    cy += line.px * w.lineHeight;
  }
  ctx.restore();

  return { corner, inkByCorner };
}

function download(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // 立即回收可能打断下载，稍后再回收
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
