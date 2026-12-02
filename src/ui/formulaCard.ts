import type { SystemEntry } from '../registry';
import { CARD_CONTENT, type CardContent, type CardEquation } from './cardContent';
import { derivative, displayMath, mfrac, mn, mo, mrow, parseExpr } from './mathml';

export interface FormulaCard {
  /** 切换系统时调用：按该系统的卡片内容重建 */
  show(entry: SystemEntry): void;
}

/** 启动时校验内容表与登记表一致：每个系统都有卡片，参数键齐全，分数等于默认值 */
export function validateCardContent(entries: readonly SystemEntry[]): void {
  for (const entry of entries) {
    const card = CARD_CONTENT[entry.id];
    if (!card) throw new Error(`公式卡片缺少系统「${entry.id}」`);
    const keys = Object.keys(entry.defaultParams).sort().join(',');
    const listed = card.params.map((p) => p.key).sort().join(',');
    if (keys !== listed) throw new Error(`公式卡片「${entry.id}」参数键 ${listed} 与登记表 ${keys} 不一致`);
    for (const p of card.params) {
      if (p.fraction && Math.abs(p.fraction[0] / p.fraction[1] - entry.defaultParams[p.key]) > 1e-12) {
        throw new Error(`公式卡片「${entry.id}」${p.key} 的分数 ${p.fraction.join('/')} 不等于默认值`);
      }
    }
  }
}

const BODY_ID = 'card-body';

/**
 * 公式卡片：卡片头（系统名 + 折叠钮）/ 公式（MathML 排版）/ 人话（中英）/ 默认参数（含滑杆范围）。
 * 折叠后只剩系统名一行；折叠状态跨系统保留，切换系统不会自动展开。
 */
export function mountFormulaCard(container: HTMLElement): FormulaCard {
  let collapsed = false;

  const apply = (body: HTMLElement, toggle: HTMLButtonElement): void => {
    body.hidden = collapsed;
    container.classList.toggle('collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? '展开 Show' : '收起 Hide';
    // 折叠时量不到宽度，展开后再按卡片宽度缩放长方程
    if (!collapsed) fitEquations(body);
  };

  return {
    show(entry) {
      const card = CARD_CONTENT[entry.id];
      container.replaceChildren();
      container.hidden = !card;
      if (!card) return;
      container.dataset.system = entry.id;

      const head = document.createElement('div');
      head.className = 'card-head';
      const title = document.createElement('div');
      title.className = 'card-title';
      title.textContent = entry.label;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.dataset.action = 'card-toggle';
      toggle.setAttribute('aria-controls', BODY_ID);
      head.append(title, toggle);

      const body = document.createElement('div');
      body.className = 'card-body';
      body.id = BODY_ID;
      body.append(
        section('公式 Formula', formulaBlock(card)),
        section('人话 In plain words', plainBlock(card)),
        section('默认参数 Default parameters', paramsBlock(entry, card)),
      );

      toggle.addEventListener('click', () => {
        collapsed = !collapsed;
        apply(body, toggle);
      });

      container.append(head, body);
      apply(body, toggle);
    },
  };
}

/** 方程比卡片宽时按比例缩小该行字号（相泽 dz/dt 最长），不换行、不裁切 */
function fitEquations(container: HTMLElement): void {
  for (const row of container.querySelectorAll<HTMLElement>('.card-eq')) {
    const math = row.querySelector('math');
    if (!math) continue;
    const available = row.clientWidth;
    // 部分间距不随字号等比缩放，按比例缩一次可能不够，最多迭代 5 次
    for (let i = 0; i < 5; i++) {
      const width = math.getBoundingClientRect().width;
      if (width <= available || width === 0) break;
      const size = parseFloat(getComputedStyle(math).fontSize);
      math.style.fontSize = `${Math.floor(((size * available) / width) * 10) / 10}px`;
    }
  }
}

function section(label: string, body: HTMLElement): HTMLElement {
  const el = document.createElement('section');
  el.className = 'card-section';
  const head = document.createElement('div');
  head.className = 'card-label';
  head.textContent = label;
  el.append(head, body);
  return el;
}

function equationMath(eq: CardEquation): Element {
  const lhs = 'derivativeOf' in eq.lhs ? [derivative(eq.lhs.derivativeOf)] : parseExpr(eq.lhs.expr);
  const lhsText = 'derivativeOf' in eq.lhs ? `d${eq.lhs.derivativeOf}/dt` : eq.lhs.expr;
  return displayMath([...lhs, mo('='), ...parseExpr(eq.rhs)], `${lhsText} = ${eq.rhs}`);
}

function formulaBlock(card: CardContent): HTMLElement {
  const box = document.createElement('div');
  box.className = 'card-formula';
  for (const eq of card.equations) {
    const row = document.createElement('div');
    row.className = 'card-eq';
    row.append(equationMath(eq));
    box.append(row);
  }
  return box;
}

function plainBlock(card: CardContent): HTMLElement {
  const box = document.createElement('div');
  box.className = 'card-plain';
  const line = (text: string | null, lang: 'zh-CN' | 'en', pending: string) => {
    const p = document.createElement('p');
    p.lang = lang;
    if (text === null) {
      p.className = 'pending';
      p.textContent = pending;
    } else {
      p.textContent = text;
    }
    return p;
  };
  box.append(
    line(card.plain.zh, 'zh-CN', '中文文案待补 · ZH copy pending'),
    line(card.plain.en, 'en', '英文文案待补 · EN copy pending'),
  );
  return box;
}

function paramsBlock(entry: SystemEntry, card: CardContent): HTMLElement {
  const box = document.createElement('div');
  box.className = 'card-params';
  for (const p of card.params) {
    const value = entry.defaultParams[p.key];
    const valueNode = p.fraction
      ? mfrac(mn(String(p.fraction[0])), mn(String(p.fraction[1])))
      : mn(String(Number(value.toPrecision(6))));

    const row = document.createElement('div');
    row.className = 'card-param';
    row.append(displayMath([...parseExpr(p.symbol), mo('='), mrow([valueNode])]));

    const slider = entry.sliders.find((s) => s.key === p.key);
    if (slider) {
      const range = document.createElement('span');
      range.className = 'card-range';
      range.textContent = `滑杆 slider ${slider.min} – ${slider.max}`;
      row.append(range);
    }
    box.append(row);
  }
  return box;
}
