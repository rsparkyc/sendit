/**
 * Folds that stay as the player left them: a part of a window folded away
 * behind its title and, in a few words, what is in it (planner-widgets.ts
 * fold, `ui-fold` in window.css).
 */
import { summaryOf } from './dom';
import { fold } from './planner-widgets';

const KEY = 'sendit.folds.v1';

function load(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).filter((x): x is [string, boolean] => typeof x[1] === 'boolean'));
  } catch { /* none kept */ }
  return {};
}
const state = load();

/** A fold that remembers being open under `key`; `open`: how it starts. */
export function keptFold(key: string, title: string, open: boolean, ...children: HTMLElement[]): HTMLDetailsElement {
  const f = fold(title, ...children);
  f.dataset.fold = key;
  f.open = state[key] ?? open;
  f.addEventListener('toggle', () => {
    if ((state[key] ?? open) === f.open) return;
    state[key] = f.open;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch { /* not kept */ }
  });
  return f;
}

/** A whole panel as a fold, titled as the panel is, its one-line summary (dom.ts setSummary) on the fold line. */
export function panelFold(key: string, panel: HTMLElement, open = false): HTMLDetailsElement {
  const f = keptFold(key, panel.getAttribute('aria-label') ?? '', open, panel);
  f.querySelector('.ui-fold-note')!.replaceWith(summaryOf(panel));
  return f;
}
