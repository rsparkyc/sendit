/**
 * Text painted over its neighbors, measured in the page: the boxes of every visible run of text (Range.getClientRects), cut to
 * what the boxes that scroll or clip around it let through, against the others in the same window and against the controls there.
 */
import type { Locator } from '@playwright/test';

export interface TextProblem {
  /**
   * `over`: runs across another text or a control. `cut`: ends at the edge of a box, or of the field it is the value of, without an
   * ellipsis. `short`: ends in an ellipsis (fine for a name whose tooltip has all of it, not for a time or a number).
   */
  kind: 'over' | 'cut' | 'short';
  text: string;
  /** What it runs across, or the box that cuts it. */
  by: string;
  px: number;
  at: string;
}

/** The text problems under `root`, one line of it against another. What is meant to lie over the rest (`ignore`) is left out. */
export function textProblems(root: Locator, ignore = '.ui-time-said, .ui-number-said, .label, .sr-only'): Promise<TextProblem[]> {
  return root.evaluate((top: Element, skip: string) => {
    interface Box { l: number; t: number; r: number; b: number }
    interface Item { e: Element; s: string; box: Box; svg: boolean; n?: Node }
    const name = (e: Element) => `${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).join('.')}` : ''}`;
    const path = (e: Element) => [e.parentElement?.parentElement, e.parentElement, e].filter((x): x is Element => !!x).map(name).join(' > ');
    const cuts = new Map<Element, { box: Box; x: boolean; y: boolean; ellipsis: boolean; scrolls: boolean } | null>();
    const clipOf = (e: Element) => {
      let c = cuts.get(e);
      if (c !== undefined) return c;
      const s = getComputedStyle(e), x = s.overflowX !== 'visible', y = s.overflowY !== 'visible';
      if (!x && !y) c = null;
      else {
        const r = e.getBoundingClientRect(), h = e as HTMLElement;
        const l = r.left + (h.clientLeft ?? 0), t = r.top + (h.clientTop ?? 0);
        c = { box: { l, t, r: l + (h.clientWidth || r.width), b: t + (h.clientHeight || r.height) }, x, y, ellipsis: s.textOverflow === 'ellipsis', scrolls: /auto|scroll/.test(s.overflowX) };
      }
      cuts.set(e, c);
      return c;
    };
    const out: TextProblem[] = [];
    const texts: Item[] = [];
    const seen = (e: Element) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !e.closest(skip);
    /** The part of a box that shows, or null; `cut` hears of a line that a box ends without saying so. */
    const shown = (e: Element, box: Box, cut?: (by: Element, px: number, short: boolean) => void): Box | null => {
      const b = { ...box };
      for (let a: Element | null = e; a && a !== document.body; a = a.parentElement) {
        const c = clipOf(a);
        if (c?.x) {
          const px = Math.max(b.r - c.box.r, c.box.l - b.l);
          if (px > 1 && !c.scrolls) cut?.(a, px, c.ellipsis);
          b.l = Math.max(b.l, c.box.l);
          b.r = Math.min(b.r, c.box.r);
        }
        if (c?.y) { b.t = Math.max(b.t, c.box.t); b.b = Math.min(b.b, c.box.b); }
        if (b.r - b.l < 1 || b.b - b.t < 1) return null;
        if (getComputedStyle(a).position === 'fixed') break;
      }
      return b;
    };
    const walk = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const e = n.parentElement, s = (n.nodeValue ?? '').trim().replace(/\s+/g, ' ');
      if (!e || !s || ['SCRIPT', 'STYLE', 'OPTION', 'TITLE'].includes(e.tagName.toUpperCase()) || !seen(e)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        // (A line's box is taller than its letters: tight lines under each other are not text over text.)
        const in_ = r.height * 0.22;
        const box = shown(e, { l: r.left, t: r.top + in_, r: r.right, b: r.bottom - in_ }, (by, px, short) => out.push({ kind: short ? 'short' : 'cut', text: s, by: name(by), px: Math.round(px), at: path(e) }));
        if (box) texts.push({ e, s, box, svg: !!e.closest('svg'), n });
      }
    }
    const controls: Item[] = [];
    for (const e of top.querySelectorAll('input, select, button, canvas')) {
      if (!seen(e)) continue;
      const r = e.getBoundingClientRect(), box = shown(e, { l: r.left, t: r.top, r: r.right, b: r.bottom });
      const i = e as HTMLInputElement;
      if (box && e.matches('input:not([type=range], [type=checkbox])') && i.scrollWidth > i.clientWidth + 1) out.push({ kind: 'cut', text: i.value, by: 'its field', px: i.scrollWidth - i.clientWidth, at: path(e) });
      if (box) controls.push({ e, s: `[${name(e)}]`, box, svg: false });
    }
    const said = new Set<string>();
    const meet = (a: Item, b: Item) => {
      if (a.n && a.n === b.n) return; // (lines of one text; one ended by an ellipsis has a box with it and one without)
      const w = Math.min(a.box.r, b.box.r) - Math.max(a.box.l, b.box.l), h = Math.min(a.box.b, b.box.b) - Math.max(a.box.t, b.box.t);
      if (w <= 1 || h <= 1.5) return;
      const key = `${path(a.e)}|${path(b.e)}|${a.s}|${b.s}`;
      if (said.has(key)) return;
      said.add(key);
      out.push({ kind: 'over', text: a.s, by: b.s, px: Math.round(w), at: `${path(a.e)}  ×  ${path(b.e)}` });
    };
    texts.sort((a, b) => a.box.t - b.box.t);
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length && texts[j].box.t < texts[i].box.b; j++) meet(texts[i], texts[j]);
      for (const c of controls) if (!c.e.contains(texts[i].e) && !(texts[i].svg && c.e.tagName === 'CANVAS')) meet(texts[i], c);
    }
    return out;
  }, ignore);
}
