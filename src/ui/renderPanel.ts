export interface RenderPanel {
  /** 切换系统时调用：幽灵皮肤下显示，否则隐藏 */
  show(visible: boolean): void;
  /** 同步辉光开关；auto = 由帧率自动关闭（面板上注明一句） */
  setGlow(on: boolean, auto?: boolean): void;
  /** 切换系统时把滑杆摆到该系统的默认速率（步/秒），只改显示，不触发 onFlow */
  setFlow(rate: number): void;
}

/** 时间流速滑杆的范围与初值（步/秒） */
export interface FlowRange {
  readonly min: number;
  readonly max: number;
  readonly initial: number;
}

/** 滑杆位置 0 … 1000 ↔ 步/秒，按对数刻度（20 → 720 跨 36 倍，线性刻度时常用的低速段太挤） */
const FLOW_TICKS = 1000;

/** 显示用的取整：100 以下取整数，以上取 5 的倍数 */
function roundRate(rate: number): number {
  return rate < 100 ? Math.round(rate) : Math.round(rate / 5) * 5;
}

/**
 * 渲染面板（幽灵皮肤 v2，按参考图）：辉光开关。关掉后走直出画法，低端设备可手动省性能；
 * 帧率持续偏低时皮肤会自动关辉光，这里同步显示。开关只转发 onToggle，实际动作由调用方完成。
 *
 * 时间流速（2026-11-06，笔头蝴蝶）：每秒推进多少步，对数刻度滑杆，只转发 onFlow；
 * 输入值由 Simulation.setStepsPerSecond 再钳一次。
 */
export function mountRenderPanel(
  container: HTMLElement,
  onToggle: (on: boolean) => void,
  onFlow: (stepsPerSecond: number) => void,
  flow: FlowRange,
): RenderPanel {
  container.replaceChildren();

  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = '渲染 Render';

  const row = document.createElement('div');
  row.className = 'head';
  const label = document.createElement('span');
  label.textContent = '辉光 Glow';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.dataset.action = 'glow';
  row.append(label, toggle);

  const note = document.createElement('div');
  note.className = 'note';
  note.textContent = '帧率偏低，已自动关闭 Auto-off: low frame rate';
  note.hidden = true;

  const flowBox = document.createElement('label');
  flowBox.className = 'flow';
  const flowHead = document.createElement('span');
  flowHead.className = 'head';
  const flowLabel = document.createElement('span');
  flowLabel.textContent = '时间流速 Time flow';
  const flowValue = document.createElement('output');
  flowHead.append(flowLabel, flowValue);
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(FLOW_TICKS);
  slider.step = '1';
  slider.dataset.action = 'flow';
  flowBox.append(flowHead, slider);

  const ratio = Math.log(flow.max / flow.min);
  const toRate = (tick: number): number => roundRate(flow.min * Math.exp((tick / FLOW_TICKS) * ratio));
  const toTick = (rate: number): number => Math.round((Math.log(rate / flow.min) / ratio) * FLOW_TICKS);
  const showRate = (rate: number, tick: number): void => {
    flowValue.textContent = `${rate} 步/秒`;
    slider.style.setProperty('--fill', `${(tick / FLOW_TICKS) * 100}%`);
  };
  const initialTick = toTick(flow.initial);
  slider.value = String(initialTick);
  showRate(roundRate(flow.initial), initialTick);
  slider.addEventListener('input', () => {
    const tick = slider.valueAsNumber;
    if (!Number.isFinite(tick)) return;
    const rate = toRate(tick);
    showRate(rate, tick);
    onFlow(rate);
  });

  container.append(title, row, note, flowBox);

  let on = true;
  toggle.addEventListener('click', () => onToggle(!on));

  const panel: RenderPanel = {
    show(visible) {
      container.hidden = !visible;
    },
    setGlow(next, auto = false) {
      on = next;
      toggle.setAttribute('aria-pressed', String(on));
      toggle.textContent = on ? '开 On' : '关 Off';
      note.hidden = on || !auto;
    },
    setFlow(rate) {
      const clamped = Math.min(Math.max(rate, flow.min), flow.max);
      const tick = toTick(clamped);
      slider.value = String(tick);
      showRate(roundRate(clamped), tick);
    },
  };
  panel.setGlow(true);
  return panel;
}
