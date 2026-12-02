import type { ParamSlider, SystemEntry } from '../registry';

export interface ParamPanel {
  /** 切换系统时调用：按该系统的滑杆登记重建控件，值取登记默认参数；无滑杆则隐藏面板 */
  show(entry: SystemEntry): void;
  /** 启用 / 禁用全部滑杆（双生模式只在默认参数下运行，期间锁定） */
  setEnabled(enabled: boolean): void;
}

/**
 * 洛伦兹的临界 ρ：定点 C± 失稳（亚临界 Hopf）处 ρc = σ(σ + β + 3) / (σ − β − 1)，默认参数下约 24.74。
 * σ ≤ β + 1 时没有这个临界点，返回 null。只用于界面提示，不参与积分。
 */
export function lorenzCriticalRho(sigma: number, beta: number): number | null {
  const denom = sigma - beta - 1;
  return denom > 0 ? (sigma * (sigma + beta + 3)) / denom : null;
}

/** 临界附近的半宽（ρ 单位）：|ρ − ρc| 不超过它时显示「临界附近」 */
const NEAR_CRITICAL = 1;

/**
 * 参数滑杆面板。拖动（或键盘方向键）触发 input 事件即调用 onChange，实时生效；
 * 面板只负责显示与转发，参数校验、生效与清空轨迹由 Simulation.setParam 负责。
 *
 * 幽灵皮肤 v2（2026-11-06）：每根滑杆把当前位置写进 CSS 变量 --fill（左侧填充南瓜橙用）；
 * 洛伦兹另加一行「临界 ρc」与当前状态（有序 / 临界附近 / 混沌），随 σ、β、ρ 实时更新。
 */
export function mountParamPanel(
  container: HTMLElement,
  onChange: (key: string, value: number) => void,
): ParamPanel {
  return {
    show(entry) {
      container.replaceChildren();
      container.hidden = entry.sliders.length === 0;
      if (container.hidden) return;

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = '参数 Parameters';
      container.append(title);

      const values: Record<string, number> = { ...entry.defaultParams };
      const regime = entry.id === 'lorenz' ? createRegime() : null;
      const refresh = (): void => regime?.update(values.sigma, values.beta, values.rho);
      for (const slider of entry.sliders) {
        container.append(
          createRow(slider, entry.defaultParams[slider.key], (key, value) => {
            values[key] = value;
            refresh();
            onChange(key, value);
          }),
        );
        if (regime && slider.key === 'rho') container.append(regime.element);
      }
      refresh();
    },
    setEnabled(enabled) {
      container.classList.toggle('locked', !enabled);
      for (const input of container.querySelectorAll('input')) input.disabled = !enabled;
    },
  };
}

function createRow(
  slider: ParamSlider,
  initial: number,
  onChange: (key: string, value: number) => void,
): HTMLElement {
  const row = document.createElement('label');
  row.className = 'param';

  const symbol = document.createElement('span');
  symbol.className = 'symbol';
  symbol.textContent = slider.symbol;

  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(slider.min);
  input.max = String(slider.max);
  input.step = String(slider.step);
  input.value = String(initial);
  input.dataset.param = slider.key;

  const readout = document.createElement('output');
  readout.textContent = initial.toFixed(slider.decimals);

  const setFill = (value: number): void => {
    const pct = ((value - slider.min) / (slider.max - slider.min)) * 100;
    input.style.setProperty('--fill', `${Math.min(Math.max(pct, 0), 100)}%`);
  };
  setFill(initial);

  input.addEventListener('input', () => {
    const value = input.valueAsNumber;
    if (!Number.isFinite(value)) return;
    readout.textContent = value.toFixed(slider.decimals);
    setFill(value);
    onChange(slider.key, value);
  });

  row.append(symbol, input, readout);
  return row;
}

/** 洛伦兹临界提示行：徽标「临界 ρc = …」+ 当前状态 */
function createRegime(): { element: HTMLElement; update(sigma: number, beta: number, rho: number): void } {
  const element = document.createElement('div');
  element.className = 'regime';
  const badge = document.createElement('span');
  badge.className = 'badge';
  const state = document.createElement('span');
  state.className = 'state';
  element.append(badge, state);

  return {
    element,
    update(sigma, beta, rho) {
      const critical = lorenzCriticalRho(sigma, beta);
      if (critical === null) {
        badge.textContent = '临界 ρc —';
        state.textContent = '此 σ、β 下无此临界点 No threshold';
        element.dataset.state = 'none';
        return;
      }
      badge.textContent = `临界 Critical ρc = ${critical.toFixed(2)}`;
      const gap = rho - critical;
      const kind = Math.abs(gap) <= NEAR_CRITICAL ? 'near' : gap < 0 ? 'ordered' : 'chaotic';
      element.dataset.state = kind;
      state.textContent =
        kind === 'near' ? '临界附近 Near threshold' : kind === 'ordered' ? '有序 · 收敛到定点 Ordered' : '混沌 Chaotic';
    },
  };
}
