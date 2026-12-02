import type { SystemEntry } from '../registry';
import type { Divergence } from '../simulation';
import type { RGB } from '../trail';

export interface TwinPanel {
  /** 切换系统时调用：该系统登记了双生则显示面板（关闭态），否则隐藏 */
  show(entry: SystemEntry): void;
  /** 同步开关状态 */
  setActive(active: boolean): void;
  /** 每帧调用：刷新分歧计时读数；null 表示未开启 */
  update(divergence: Divergence | null): void;
}

function cssColor(rgb: RGB): string {
  return `rgb(${rgb.map((v) => Math.round(v * 255)).join(', ')})`;
}

/** 间距读数：小于 0.01 用科学计数，否则三位小数 */
function formatDistance(d: number): string {
  return d < 0.01 ? d.toExponential(2) : d.toFixed(3);
}

/**
 * 双生轨迹面板：开关按钮、两色图例、分歧计时（当前间距、模拟时间、首次超过阈值的定格时间）。
 * 开关只转发 onToggle，开启 / 关闭的实际动作由调用方完成。
 * 图例两色由 legendColors 按系统给出（幽灵皮肤 v2 的双生轨迹是南瓜橙 / 幽灵紫，见 trail.ts 的 twinLegendColors）。
 */
export function mountTwinPanel(
  container: HTMLElement,
  onToggle: (on: boolean) => void,
  legendColors: (entry: SystemEntry) => readonly [RGB, RGB],
): TwinPanel {
  container.replaceChildren();

  const head = document.createElement('div');
  head.className = 'head';
  const title = document.createElement('span');
  title.textContent = '双生轨迹 Twin Trails';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.dataset.action = 'twin';
  head.append(title, toggle);

  const legend = document.createElement('div');
  legend.className = 'legend';
  /** 图例一项：色条 + 文字，返回两者以便按系统填色、按登记内容填字 */
  const legendItem = (): { swatch: HTMLElement; text: HTMLElement } => {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.className = 'swatch';
    const text = document.createElement('span');
    item.append(swatch, text);
    legend.append(item);
    return { swatch, text };
  };
  const itemA = legendItem();
  const itemB = legendItem();
  const legendB = itemB.text;
  itemA.text.textContent = '初值 initial';

  const readouts = document.createElement('dl');
  const addReadout = (label: string): HTMLElement => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    readouts.append(dt, dd);
    return dd;
  };
  const distanceOut = addReadout('间距 Δ');
  const timeOut = addReadout('模拟时间 t');
  const divergedLabel = document.createElement('dt');
  const divergedOut = document.createElement('dd');
  readouts.append(divergedLabel, divergedOut);

  container.append(head, legend, readouts);

  let active = false;
  toggle.addEventListener('click', () => onToggle(!active));

  const setText = (el: HTMLElement, text: string): void => {
    if (el.textContent !== text) el.textContent = text;
  };

  const panel: TwinPanel = {
    show(entry) {
      container.hidden = entry.twin === null;
      if (entry.twin) {
        const [a, b] = legendColors(entry);
        itemA.swatch.style.background = cssColor(a);
        itemB.swatch.style.background = cssColor(b);
        const AXES = ['x', 'y', 'z'];
        legendB.textContent = entry.twin.offset
          .map((v, i) => (v !== 0 ? `${AXES[i] ?? `s${i}`} + ${v}` : ''))
          .filter((s) => s !== '')
          .join(', ');
        divergedLabel.textContent = `分歧 Δ > ${entry.twin.divergenceThreshold}`;
      }
      panel.setActive(false);
    },
    setActive(on) {
      active = on;
      toggle.setAttribute('aria-pressed', String(on));
      toggle.textContent = on ? '关闭 Off' : '开启 On';
      legend.hidden = !on;
      readouts.hidden = !on;
    },
    update(d) {
      if (!d) return;
      setText(distanceOut, formatDistance(d.distance));
      setText(timeOut, d.simTime.toFixed(3));
      setText(divergedOut, d.divergedAt === null ? '—' : `t = ${d.divergedAt.toFixed(3)}`);
      divergedOut.classList.toggle('frozen', d.divergedAt !== null);
    },
  };
  return panel;
}
