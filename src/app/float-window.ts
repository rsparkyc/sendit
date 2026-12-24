/**
 * The app's one window over the map. layout.ts makes them (addWindow) around a
 * body that is built once and only shown and hidden, so inputs keep their
 * state. Not modal: the map stays live around it, and pointer and wheel events
 * over the window stay in it (they never reach the canvas, which only listens
 * on itself).
 *
 * Title bar: drag to move (pointer events: mouse, pen and touch); a move grip
 * (arrow keys move it, Shift for larger steps), an opacity slider and collapse
 * to the title bar, which show while the pointer or the keyboard is in the
 * window; and close. Resize by the right and bottom edges and the corner
 * (corner: arrow keys too). Only the background is translucent; the text keeps
 * full opacity, with a blur behind it so it stays readable.
 *
 * A window that fits (`state.fit`) is as tall as its content, up to `state.h`
 * and the viewport, until the player drags its lower edge.
 */
import { el } from './dom';
import { onTap } from './tap';
import { DEFAULT_OPACITY, EDGE, FLOAT_MIN, OPACITY_MIN, clampRect, type FloatState, type MinSize, type Rect } from './float-geom';

export interface FloatHooks {
  /** State changed by the user (drag end, resize end, opacity, collapse): persist it. */
  changed(): void;
  front(): void;
  /** It is somewhere else, or of another size (also in the middle of a drag). */
  moved(): void;
  /** Escape in the window. */
  escape(e: KeyboardEvent): void;
  close(): void;
  /** The lowest a window may reach, px from the top of the viewport. */
  floor(): number;
}

export class FloatWindow {
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly collapseBtn: HTMLButtonElement;
  private readonly opacityIn: HTMLInputElement;

  constructor(readonly key: string, label: string, readonly state: FloatState, private readonly hooks: FloatHooks, private readonly min: MinSize = FLOAT_MIN, tools: readonly HTMLElement[] = []) {
    const titleId = `fw-title-${key}`;
    const grip = el('button', { className: 'ui-btn icon fw-move', type: 'button', textContent: '⠿', title: 'Drag the title bar to move; arrow keys move (Shift: faster)' });
    grip.setAttribute('aria-label', `Move the ${label} window (arrow keys)`);
    this.opacityIn = el('input', { className: 'fw-opacity', type: 'range', min: String(OPACITY_MIN * 100), max: '100', step: '5', title: 'Background opacity' });
    this.opacityIn.setAttribute('aria-label', `${label} window background opacity`);
    this.collapseBtn = el('button', { className: 'ui-btn icon fw-collapse', type: 'button' });
    const close = el('button', { className: 'ui-btn icon fw-close', type: 'button', textContent: '✕', title: 'Close (Esc)' });
    close.setAttribute('aria-label', `Close ${label.toLowerCase()}`);
    onTap(close, () => this.hooks.close());
    this.bar = el('div', { className: 'fw-bar' },
      this.titleEl = el('h2', { className: 'fw-title', id: titleId, textContent: label }),
      grip, this.opacityIn, ...tools, this.collapseBtn, close);
    this.body = el('div', { className: 'fw-body' });
    const handles = (['e', 's', 'se'] as const).map((d) => this.resizer(d, label));
    this.root = el('section', { className: 'float-win', tabIndex: -1 }, this.bar, this.body, ...handles);
    this.root.dataset.panel = key;
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-labelledby', titleId);

    this.root.addEventListener('pointerdown', () => this.hooks.front(), true);
    this.root.addEventListener('focusin', () => this.hooks.front());
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hooks.escape(e);
    });
    // Space and Enter on a fold's title or the title bar's buttons are theirs; anywhere else in the window they are the
    // map's shortcuts. A mouse click leaves the focus on the window, so Space goes on playing after it.
    const own = 'summary, .fw-bar button';
    this.root.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest(own)) e.stopPropagation();
    });
    this.root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest(own);
      if (e.detail > 0 && b?.contains(document.activeElement)) this.root.focus({ preventScroll: true });
    });
    new ResizeObserver(() => { if (this.state.fit && this.root.isConnected) this.place(); }).observe(this.root);
    // Belt and braces: nothing inside a window counts as a map gesture.
    for (const t of ['pointerdown', 'wheel', 'contextmenu'] as const) this.root.addEventListener(t, (e) => e.stopPropagation());

    this.opacityIn.addEventListener('input', () => {
      this.state.opacity = Number(this.opacityIn.value) / 100;
      this.render();
    });
    this.opacityIn.addEventListener('change', () => this.hooks.changed());
    onTap(this.collapseBtn, () => {
      this.state.collapsed = !this.state.collapsed;
      this.render();
      this.clamp();
      this.hooks.changed();
    });
    this.wireDrag();
    grip.addEventListener('keydown', (e) => {
      const d = this.arrow(e);
      if (!d) return;
      this.state.x += d[0];
      this.state.y += d[1];
      this.clamp();
      this.hooks.changed();
    });
    this.render();
  }

  rename(title: string): void {
    this.titleEl.textContent = title;
  }

  /** Arrow key step [dx, dy], or null (and the event is left alone). */
  private arrow(e: KeyboardEvent): [number, number] | null {
    const s = e.shiftKey ? 40 : 10;
    const d: Record<string, [number, number]> = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] };
    const v = d[e.key];
    if (!v) return null;
    e.preventDefault();
    e.stopPropagation();
    return v;
  }

  private wireDrag(): void {
    let drag: { px: number; py: number; x: number; y: number; id: number; moved: boolean } | null = null;
    this.bar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('input, button:not(.fw-move)') || e.button > 0) return;
      const r = this.rect();
      drag = { px: e.clientX, py: e.clientY, x: r.x, y: r.y, id: e.pointerId, moved: false };
      try { this.bar.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      this.root.classList.add('dragging');
      e.preventDefault();
    });
    this.bar.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!drag.moved && e.clientX === drag.px && e.clientY === drag.py) return;
      drag.moved = true;
      this.state.x = drag.x + e.clientX - drag.px;
      this.state.y = drag.y + e.clientY - drag.py;
      this.clamp();
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { moved } = drag;
      drag = null;
      this.root.classList.remove('dragging');
      if (moved) this.hooks.changed();
    };
    this.bar.addEventListener('pointerup', end);
    this.bar.addEventListener('pointercancel', end);
  }

  private resizer(dir: 'e' | 's' | 'se', label: string): HTMLElement {
    const h = el('div', { className: `fw-rz ${dir}` });
    if (dir === 'se') {
      h.tabIndex = 0;
      h.setAttribute('role', 'button');
      h.setAttribute('aria-label', `Resize the ${label} window (arrow keys)`);
      h.title = 'Drag to resize; arrow keys resize (Shift: faster)';
      h.addEventListener('keydown', (e) => {
        const d = this.arrow(e);
        if (!d) return;
        if (d[1]) this.unfit();
        this.state.w += d[0];
        this.state.h += d[1];
        this.clamp();
        this.hooks.changed();
      });
    }
    let drag: { px: number; py: number; w: number; h: number; id: number } | null = null;
    h.addEventListener('pointerdown', (e) => {
      drag = { px: e.clientX, py: e.clientY, w: this.state.w, h: this.height(), id: e.pointerId };
      try { h.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      this.root.classList.add('resizing');
      e.preventDefault();
    });
    h.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      // Grow toward the pointer, but never past the viewport edge (the position stays put).
      const maxW = window.innerWidth - 4 - this.state.x;
      const maxH = window.innerHeight - 4 - this.state.y;
      if (dir !== 's') this.state.w = Math.max(this.min.w, Math.min(maxW, drag.w + e.clientX - drag.px));
      if (dir !== 'e' && (e.clientY !== drag.py || !this.state.fit)) {
        this.unfit();
        this.state.h = Math.max(this.min.h, Math.min(maxH, drag.h + e.clientY - drag.py));
      }
      this.clamp();
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      this.root.classList.remove('resizing');
      this.hooks.changed();
    };
    h.addEventListener('pointerup', end);
    h.addEventListener('pointercancel', end);
    return h;
  }

  /** The height on screen now (before it is on screen: the stored one). */
  height(): number {
    return (this.root.isConnected && this.root.getBoundingClientRect().height) || this.state.h;
  }

  rect(): Rect {
    const r = this.root.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }

  /** From here on the height is the player's, starting from what it is. */
  private unfit(): void {
    if (!this.state.fit) return;
    this.state.h = this.height();
    this.state.fit = false;
  }

  /** Keep the window in the viewport (also after the browser window changes size). */
  clamp(): void {
    const shown = this.state.collapsed ? (this.bar.getBoundingClientRect().height || 34) + 2 : this.state.fit ? this.height() : undefined;
    const r = clampRect(this.state, window.innerWidth, window.innerHeight, shown, this.min);
    // (A window that fits keeps its limit: only its place and width are clamped.)
    Object.assign(this.state, this.state.fit ? { x: r.x, y: r.y, w: r.w } : r);
    this.place();
  }

  private place(): void {
    const s = this.root.style, st = this.state;
    const fit = st.fit && !st.collapsed;
    this.root.classList.toggle('fit', fit);
    s.left = `${st.x}px`;
    s.width = `${st.w}px`;
    s.height = st.collapsed || fit ? '' : `${st.h}px`;
    s.maxHeight = fit ? `${Math.min(st.h, this.hooks.floor() - EDGE)}px` : '';
    // Content that grew past the bottom moves the window up, without forgetting where it was put.
    s.top = `${fit && this.root.isConnected ? Math.max(EDGE, Math.min(st.y, this.hooks.floor() - this.height())) : st.y}px`;
    s.zIndex = String(st.z);
    this.hooks.moved();
  }

  render(): void {
    const st = this.state;
    if (!(st.opacity >= OPACITY_MIN && st.opacity <= 1)) st.opacity = DEFAULT_OPACITY;
    this.root.style.setProperty('--fw-alpha', String(st.opacity));
    const pct = String(Math.round(st.opacity * 100));
    if (this.opacityIn.value !== pct && document.activeElement !== this.opacityIn) this.opacityIn.value = pct;
    this.opacityIn.setAttribute('aria-valuetext', `${pct} %`);
    this.root.classList.toggle('collapsed', st.collapsed);
    this.body.hidden = st.collapsed;
    const label = this.root.querySelector('.fw-title')?.textContent ?? '';
    this.collapseBtn.textContent = st.collapsed ? '▸' : '▾';
    this.collapseBtn.setAttribute('aria-label', `${st.collapsed ? 'Expand' : 'Collapse'} the ${label} window`);
    this.collapseBtn.title = st.collapsed ? 'Expand' : 'Collapse to the title bar';
    this.collapseBtn.setAttribute('aria-expanded', String(!st.collapsed));
    this.place();
  }

  /** Draw the eye to the window (something asked for it while it was open). */
  flash(): void {
    this.root.classList.remove('flash');
    void this.root.offsetWidth;
    this.root.classList.add('flash');
    setTimeout(() => this.root.classList.remove('flash'), 700);
  }
}
