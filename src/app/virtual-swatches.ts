/**
 * TRIAL ONLY (#265): colors for the virtual orbit to compare on the map, while it is being shaped. To remove: revert the
 * commit that added this file, and put the one chosen in MAP.virtual (palette.ts).
 */
import { el } from './dom';
import { MAP } from './palette';

const KEY = 'sendit.trial.virtual-color';
const COLORS = [['Cyan', MAP.virtual], ['Rose', '#e6508c'], ['Lime', '#caff99'], ['Magenta', '#cc5ca3'], ['Ivory', '#ece0c4']] as const;

export function swatches(paint: (color: string) => void): HTMLElement {
  let picked: string = MAP.virtual;
  try { picked = COLORS.find((c) => c[0] === localStorage.getItem(KEY))?.[1] ?? picked; } catch { /* no storage: cyan */ }
  const buttons = COLORS.map(([name, color]) => {
    const b = el('button', { type: 'button', className: 'vo-swatch', title: `${name} (trial)`, onclick: () => {
      try { localStorage.setItem(KEY, name); } catch { /* not remembered */ }
      show(color);
    } });
    b.setAttribute('aria-label', `${name} virtual orbit`);
    b.style.setProperty('--swatch', color);
    return b;
  });
  const show = (color: string) => {
    paint(color);
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(COLORS[i][1] === color)));
  };
  show(picked);
  return el('div', { className: 'vo-swatches' }, el('span', { textContent: 'Color (trial)' }), ...buttons);
}
