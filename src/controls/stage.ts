/** What is in the page's frame: the app's Layout (layout.ts) with two windows and its toolbar, and no map. */
import { button, el, fact, section } from '../app/dom';
import { DurationField } from '../app/duration-field';
import { keptFold } from '../app/folds';
import { Layout } from '../app/layout';
import { NumberField } from '../app/number-field';
import { DAY } from '../app/time';
import { TOOLS } from '../app/tools';

export function showStage(root: HTMLElement): void {
  document.documentElement.classList.replace('cx', 'cx-stage');
  root.id = 'hud';
  const layout = new Layout(root, ['launch', 'readouts']);

  const alt = new NumberField({ label: 'Altitude', name: 'Altitude, km', buttons: 'Altitude', unit: 'km', digits: [0, 3], step: 1, limits: () => [100, 2000], set: (v) => alt.setValue(v) });
  alt.setValue(185);
  const length = new DurationField({ label: 'Length', name: 'Length', precision: 'minute', part: 'day', limits: () => [60, 400 * DAY], set: (t) => length.setValue(t) });
  length.setValue(12.5 * DAY);
  const more = keptFold('stage-more', 'More', false, el('div', { className: 'hint', textContent: 'A window that fits grows with what is unfolded in it, until its lower edge is dragged.' }));
  layout.addWindow('launch', 'Example', el('div', { className: 'win-page' }, section('Example', 'stage-example', alt.root, length.root), more), { size: { w: 330, h: 360 }, fit: true });

  const facts = [['Periapsis', '185 km'], ['Apoapsis', '35,786 km'], ['Period', '10 h 33 min']].map(([name, value]) => {
    const f = fact(name);
    f.set(value);
    return f.root;
  });
  let count = 0;
  const own: HTMLButtonElement = button('Tool', () => { own.textContent = `Tool (${++count})`; }, 'small');
  own.title = 'A window can have controls of its own in the title bar';
  layout.addWindow('readouts', 'Numbers', section('Numbers', 'stage-numbers', el('div', { className: 'ui-facts' }, ...facts)), { size: { w: 280, h: 300 }, fit: true, side: 'right', tools: [own] });

  for (const [id, label] of [['launch', 'Example'], ['readouts', 'Numbers']]) {
    layout.addTool({ ...TOOLS.find((t) => t.id === id)!, label, title: `The ${label} window` });
  }

  const holds = el('div', { className: 'cx-stage-holds', role: 'status' });
  layout.bottom.append(holds);
  const say = () => {
    const lines = [...root.querySelectorAll<HTMLElement>('.float-win')].map((w) => {
      const r = w.getBoundingClientRect();
      return `${w.querySelector('.fw-title')!.textContent}: ${Math.round(r.width)} × ${Math.round(r.height)} px at ${Math.round(r.x)}, ${Math.round(r.y)}, opacity ${Math.round(100 * Number(w.style.getPropertyValue('--fw-alpha')))} %${w.classList.contains('collapsed') ? ', collapsed' : ''}`;
    });
    holds.replaceChildren(...(lines.length ? lines : ['No window is open.']).map((textContent) => el('div', { textContent })));
  };
  layout.onCover(say);
  layout.onChange(say);
  layout.start();
  say();
}
