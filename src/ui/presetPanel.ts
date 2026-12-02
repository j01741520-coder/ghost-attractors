import type { SystemEntry } from '../registry';

export interface PresetPanel {
  /** 切换系统时调用：该系统登记了初值预设则按登记重建按钮并显示，否则隐藏 */
  show(entry: SystemEntry): void;
  /** 同步当前预设（aria-pressed）；null 表示没有选中的预设 */
  setActive(id: string | null): void;
}

/**
 * 初值预设面板（三体：稳定八字 / 混沌崩解）：每个预设一个按钮，当前预设 aria-pressed="true"。
 * 点任一按钮（含当前预设）都调用 onSelect，从该预设 t=0 重新开始；实际动作由调用方完成。
 */
export function mountPresetPanel(
  container: HTMLElement,
  onSelect: (id: string) => void,
): PresetPanel {
  const buttons: HTMLButtonElement[] = [];

  const panel: PresetPanel = {
    show(entry) {
      container.replaceChildren();
      buttons.length = 0;
      container.hidden = entry.presets.length === 0;
      if (container.hidden) return;

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = '预设 Presets';
      const row = document.createElement('div');
      row.className = 'buttons';
      for (const preset of entry.presets) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.preset = preset.id;
        button.textContent = preset.label;
        button.addEventListener('click', () => onSelect(preset.id));
        buttons.push(button);
        row.append(button);
      }
      container.append(title, row);
      panel.setActive(entry.presets[0].id);
    },
    setActive(id) {
      for (const button of buttons) {
        button.setAttribute('aria-pressed', String(button.dataset.preset === id));
      }
    },
  };
  return panel;
}
