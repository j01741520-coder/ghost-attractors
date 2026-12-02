import type { SystemEntry } from '../registry';
import { SUMMON_LINES } from '../skin/theme';

/**
 * 系统切换控件：每个登记系统一个按钮，当前系统 aria-pressed="true"。
 * 点击当前系统不做任何事；点击其它系统调用 onSelect。
 *
 * 幽灵皮肤 v2（2026-11-06，按参考图）：控件做成「召唤 System Summoning」竖排列表，
 * 每个按钮带名称与一行公式预览（取登记表的一行纯文本公式）。普通皮肤下样式只显示名称、横排，与原来一样；
 * 标题与公式预览由 index.html 的样式按 body[data-skin] 决定显不显示。
 * 2026-11-06（haunted-rollout 需求 3）：公式预览下面多一行「一句话」，文字原样取 theme.ts 的 SUMMON_LINES，同样只在幽灵皮肤下显示。
 */
export function mountSystemSwitcher(
  container: HTMLElement,
  entries: readonly SystemEntry[],
  activeId: string,
  onSelect: (entry: SystemEntry) => void,
): void {
  const buttons: HTMLButtonElement[] = [];
  let current = activeId;

  const render = (): void => {
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.system === current));
    }
  };

  const title = document.createElement('div');
  title.className = 'sys-title';
  title.textContent = '召唤 System Summoning';
  container.append(title);

  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.system = entry.id;
    const name = document.createElement('span');
    name.className = 'sys-name';
    name.textContent = entry.label;
    const formula = document.createElement('span');
    formula.className = 'sys-formula';
    formula.textContent = entry.formula;
    button.append(name, formula);
    const words = SUMMON_LINES[entry.id];
    if (words) {
      const line = document.createElement('span');
      line.className = 'sys-line';
      line.textContent = words.zh;
      button.append(line);
      if (words.en) {
        const en = document.createElement('span');
        en.className = 'sys-line sys-line-en';
        en.lang = 'en';
        en.textContent = words.en;
        button.append(en);
      }
    }
    button.addEventListener('click', () => {
      if (entry.id === current) return;
      current = entry.id;
      render();
      onSelect(entry);
    });
    buttons.push(button);
    container.append(button);
  }
  render();
}
