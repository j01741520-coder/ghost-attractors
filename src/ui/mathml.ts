/**
 * 极简 MathML 生成：把 spec 原文的方程字符串直接排成数学版式，避免手抄 MathML 抄错。
 *
 * 支持的写法（即 spec 第 2.1 / 2.2 节方程里出现的全部记号）：
 *   单个字母（含希腊字母）→ 斜体变量；数字 → 数；+ − - = · , → 运算符；
 *   ( … ) 与 | … | 分组；²、³ 上标作用于前一个整体；_x 下标；
 *   Σ 求和（下标排在正下方）；a/b 分式：分子取「/」左侧直到上一个 + − = , 或 Σ 为止，
 *   分母取「/」右侧一个整体。
 * 只用 createElementNS 与文本节点构建，不经 innerHTML。
 */

const NS = 'http://www.w3.org/1998/Math/MathML';

type Child = Element | string;

function m(tag: string, children: readonly Child[] = [], attrs: Record<string, string> = {}): Element {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

const SUPERSCRIPTS: Readonly<Record<string, string>> = { '²': '2', '³': '3' };
const OPERATORS = new Set(['+', '−', '-', '=', '·', ',']);
/** 分式分子向左扫描到这些运算符为止 */
const TERM_BOUNDARIES = new Set(['+', '−', '=', ',']);

interface Atom {
  readonly node: Element;
  /** 分式分子的左边界（+ − = , 与求和号） */
  readonly boundary: boolean;
}

class Parser {
  private i = 0;

  constructor(private readonly src: string) {}

  parseAll(): Element[] {
    const atoms = this.parseSeq(null);
    if (this.i < this.src.length) throw this.error('多余的字符');
    return atoms.map((a) => a.node);
  }

  private error(msg: string): Error {
    return new Error(`公式解析失败（${msg}）：「${this.src}」第 ${this.i} 个字符`);
  }

  private peek(): string | undefined {
    while (this.src[this.i] === ' ') this.i += 1;
    return this.src[this.i];
  }

  private parseSeq(close: string | null): Atom[] {
    const atoms: Atom[] = [];
    for (;;) {
      const ch = this.peek();
      if (ch === undefined) {
        if (close !== null) throw this.error(`缺少「${close}」`);
        return atoms;
      }
      if (ch === close) return atoms;
      if (ch === ')') throw this.error('多余的「)」');
      if (ch === '/') {
        this.i += 1;
        const den = this.parseOperand();
        let start = atoms.length;
        while (start > 0 && !atoms[start - 1].boundary) start -= 1;
        const num = atoms.splice(start);
        if (num.length === 0) throw this.error('分式缺少分子');
        atoms.push({ node: m('mfrac', [m('mrow', num.map((a) => a.node)), den.node]), boundary: false });
        continue;
      }
      atoms.push(this.parseOperand());
    }
  }

  /** 一个整体 + 其后的下标 / 上标 */
  private parseOperand(): Atom {
    const base = this.parsePrimary();
    let node = base.node;
    for (;;) {
      const ch = this.src[this.i];
      if (ch === '_') {
        this.i += 1;
        const sub = this.parsePrimary().node;
        node = base.boundary ? m('munder', [node, sub]) : m('msub', [node, sub]);
      } else if (ch !== undefined && ch in SUPERSCRIPTS) {
        this.i += 1;
        node = m('msup', [node, m('mn', [SUPERSCRIPTS[ch]])]);
      } else {
        return { node, boundary: base.boundary };
      }
    }
  }

  private parsePrimary(): Atom {
    const ch = this.peek();
    if (ch === undefined) throw this.error('意外结束');
    this.i += 1;
    if (ch === '(' || ch === '|') {
      const close = ch === '(' ? ')' : '|';
      const inner = this.parseSeq(close);
      this.i += 1; // 吃掉右括号 / 右竖线
      const fence = { fence: 'true', stretchy: 'false' };
      return {
        node: m('mrow', [m('mo', [ch], fence), ...inner.map((a) => a.node), m('mo', [close], fence)]),
        boundary: false,
      };
    }
    if (ch === 'Σ') {
      return { node: m('mo', ['∑'], { largeop: 'true', movablelimits: 'false' }), boundary: true };
    }
    if (/[0-9]/.test(ch)) {
      let num = ch;
      while (/[0-9.]/.test(this.src[this.i] ?? '')) num += this.src[this.i++];
      return { node: m('mn', [num]), boundary: false };
    }
    if (OPERATORS.has(ch)) {
      const op = ch === '-' ? '−' : ch;
      return { node: m('mo', [op]), boundary: TERM_BOUNDARIES.has(op) };
    }
    if (/\p{L}/u.test(ch)) return { node: m('mi', [ch]), boundary: false };
    throw this.error(`不支持的字符「${ch}」`);
  }
}

/** 把一段 spec 写法的表达式排成 MathML 节点序列 */
export function parseExpr(src: string): Element[] {
  return new Parser(src).parseAll();
}

/** d v / d t（微分号 d 用正体，与相泽的参数 d 区分） */
export function derivative(v: string): Element {
  const d = () => m('mi', ['d'], { mathvariant: 'normal' });
  return m('mfrac', [m('mrow', [d(), m('mi', [v])]), m('mrow', [d(), m('mi', ['t'])])]);
}

/** 显示样式的数学式（行内排版、分式用全尺寸），由调用方放进块级容器 */
export function displayMath(children: readonly Element[], label?: string): Element {
  const attrs: Record<string, string> = { displaystyle: 'true' };
  if (label) attrs['aria-label'] = label;
  return m('math', [m('mrow', children)], attrs);
}

export function mrow(children: readonly Child[]): Element {
  return m('mrow', children);
}

export function mo(op: string): Element {
  return m('mo', [op]);
}

export function mn(value: string): Element {
  return m('mn', [value]);
}

export function mfrac(num: Element, den: Element): Element {
  return m('mfrac', [num, den]);
}
