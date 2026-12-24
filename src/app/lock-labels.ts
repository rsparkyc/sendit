/**
 * The locked labels on the map (issue #224): each keeps its place on the screen, with an arrow to where its point is now. DOM over the
 * canvas, under the maneuver gizmo and the panels. What they follow is in locks.ts; main.ts gives them their text and points.
 */
import { el } from './dom';
import { arrow, inside, within, type Rect } from './locks';

export interface LockView {
  /** Stays the same while this lock exists. */
  id: number;
  text: string;
  title: string;
  color: string;
  /** Wished top left corner, px. */
  x: number;
  y: number;
  /** Where its point is on the screen, or null: behind the camera (`dir` says which way), or there is none. */
  point: { x: number; y: number } | null;
  dir?: { x: number; y: number };
  /** Behind a body: the line is dashed. */
  hidden: boolean;
  /** The orbit has no such point now. */
  none: boolean;
  /** On a part of the line that is still an edit old (a drag). */
  old: boolean;
}

export interface LockHandlers {
  pick(id: number): void;
  unlock(id: number): void;
  moved(id: number, x: number, y: number): void;
}

const NS = 'http://www.w3.org/2000/svg';
const SLOP = 4;
const HEAD = 9;

interface Entry {
  box: HTMLDivElement;
  text: HTMLSpanElement;
  line: SVGPathElement;
  head: SVGPathElement;
  /** Size of the box, read when its text changes. */
  w: number;
  h: number;
  shown: string;
  at: Rect;
}

export class LockLabels {
  private readonly svg = document.createElementNS(NS, 'svg');
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly root: HTMLElement, private readonly map: HTMLElement, private readonly h: LockHandlers) {
    this.svg.setAttribute('class', 'lock-lines');
    this.svg.setAttribute('aria-hidden', 'true');
    root.append(this.svg);
  }

  /** The boxes as they are on the screen. */
  boxes(): Rect[] {
    return [...this.entries.values()].map((e) => e.at);
  }

  /** `under`: what the windows cover; a label there is not drawn, or it would show through their text. */
  update(views: readonly LockView[], area: Rect, under: readonly Rect[]): void {
    for (const [id, e] of this.entries) if (!views.some((v) => v.id === id)) {
      for (const x of [e.box, e.line, e.head]) x.remove();
      this.entries.delete(id);
    }
    for (const v of views) {
      const e = this.entries.get(v.id) ?? this.make(v.id);
      if (e.shown !== v.text) {
        e.shown = e.text.textContent = v.text;
        e.box.setAttribute('aria-label', `${v.text}. Locked label.`);
        e.w = e.box.offsetWidth;
        e.h = e.box.offsetHeight;
      }
      if (e.text.title !== v.title) e.text.title = v.title;
      const cls = `lock-label${v.none ? ' none' : ''}${v.old ? ' old' : ''}`;
      if (e.box.className !== cls) e.box.className = cls;
      if (e.box.style.getPropertyValue('--mc') !== v.color) e.box.style.setProperty('--mc', v.color);
      e.at = inside({ x: v.x, y: v.y, w: e.w, h: e.h }, area);
      const tf = `translate(${Math.round(e.at.x)}px, ${Math.round(e.at.y)}px)`;
      if (e.box.style.transform !== tf) e.box.style.transform = tf;
      const covered = under.some((r) => within(r, e.at.x + e.at.w / 2, e.at.y + e.at.h / 2));
      e.box.style.visibility = covered ? 'hidden' : '';
      const a = v.none || covered ? null : arrow(e.at, v.point, area, v.dir);
      e.line.style.display = e.head.style.display = a ? '' : 'none';
      if (!a) continue;
      const l = Math.hypot(a.x1 - a.x0, a.y1 - a.y0), ux = (a.x1 - a.x0) / l, uy = (a.y1 - a.y0) / l;
      const n = Math.min(HEAD, l), bx = a.x1 - ux * n, by = a.y1 - uy * n;
      e.line.setAttribute('d', `M${a.x0.toFixed(1)} ${a.y0.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`);
      e.head.setAttribute('d', `M${a.x1.toFixed(1)} ${a.y1.toFixed(1)}L${(bx - uy * 4).toFixed(1)} ${(by + ux * 4).toFixed(1)}L${(bx + uy * 4).toFixed(1)} ${(by - ux * 4).toFixed(1)}Z`);
      const lc = `${v.hidden ? 'behind' : ''}${a.off ? ' off' : ''}${v.old ? ' old' : ''}`;
      if (e.line.getAttribute('class') !== lc) for (const x of [e.line, e.head]) x.setAttribute('class', lc);
      if (e.line.style.stroke !== v.color) {
        e.line.style.stroke = v.color;
        e.head.style.fill = v.color;
      }
    }
  }

  private make(id: number): Entry {
    const line = document.createElementNS(NS, 'path'), head = document.createElementNS(NS, 'path');
    this.svg.append(line, head);
    const text = el('span', { className: 'lk-text' });
    const open = el('button', { className: 'lk-lock', type: 'button', title: 'Unlock (or right-click the label)', ariaLabel: 'Unlock this label' });
    open.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 5.5V4a2.5 2.5 0 0 1 5 0v1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><rect x="2.2" y="5.4" width="7.6" height="5.4" rx="1" fill="currentColor"/></svg>';
    const box = el('div', { className: 'lock-label', tabIndex: 0 }, open, text);
    box.setAttribute('role', 'group');
    box.dataset.lock = String(id);
    const e: Entry = { box, text, line, head, w: 0, h: 0, shown: '', at: { x: 0, y: 0, w: 0, h: 0 } };
    this.entries.set(id, e);
    this.root.append(box);
    this.wire(id, e, open);
    return e;
  }

  private wire(id: number, e: Entry, open: HTMLElement): void {
    const { box } = e;
    let press: { ev: PointerEvent; x: number; y: number; moved: boolean; menu: boolean } | null = null;
    box.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (press) press.menu = true; // Ctrl+click or a two-finger click on a Mac
    });
    box.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.button !== 2) return;
      press = { ev, x: e.at.x, y: e.at.y, moved: false, menu: ev.button === 2 };
    });
    window.addEventListener('pointermove', (ev) => {
      if (!press || ev.pointerId !== press.ev.pointerId || !box.isConnected) return;
      const dx = ev.clientX - press.ev.clientX, dy = ev.clientY - press.ev.clientY;
      if (!press.moved && Math.hypot(dx, dy) <= SLOP) return;
      if (press.ev.button === 2) {
        // A right-drag is the camera's, wherever it starts.
        const p = press.ev;
        press = null;
        this.map.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: p.pointerId, pointerType: p.pointerType, isPrimary: p.isPrimary, clientX: p.clientX, clientY: p.clientY, button: p.button, buttons: p.buttons }));
        return;
      }
      press.moved = true;
      box.classList.add('moving');
      this.h.moved(id, press.x + dx, press.y + dy);
    });
    window.addEventListener('pointerup', (ev) => {
      if (!press || ev.pointerId !== press.ev.pointerId) return;
      const p = press;
      press = null;
      box.classList.remove('moving');
      if (p.moved) return;
      if (p.menu || open.contains(ev.target as Node)) this.h.unlock(id);
      else if (box.contains(ev.target as Node)) this.h.pick(id);
    });
    window.addEventListener('pointercancel', () => { press = null; });
    box.addEventListener('keydown', (ev) => {
      const step = ev.shiftKey ? 40 : 8;
      const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[ev.key];
      const enter = ev.key === 'Enter' || ev.key === ' ';
      if (d) this.h.moved(id, e.at.x + d[0] * step, e.at.y + d[1] * step);
      else if (ev.key === 'Delete' || ev.key === 'Backspace' || (enter && ev.target === open)) this.h.unlock(id);
      else if (enter) this.h.pick(id);
      else return;
      ev.preventDefault();
      ev.stopPropagation();
    });
  }
}
