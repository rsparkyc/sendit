/**
 * The Target window: the picker, how the launch and the orbit at the time
 * cursor compare with the target's orbit, and the rest in a fold. Its numbers
 * are readouts (readouts.ts, group Target). And the target's mark on the map.
 */
import { el, fillBodySelect, setText, setValue } from './dom';
import { keptFold } from './folds';
import { foldNote } from './planner-widgets';
import { BODIES } from './physics';
import { readout, type ReadoutSource } from './readouts';
import { VIRTUAL, isNone, withThe, type TargetNow } from './target';

/** In a sentence, why the orbits are not compared at the cursor; '' where they are. */
function whyNot(x: TargetNow): string {
  if (isNone(x.now) || !x.now.apart) return '';
  const { about } = x.now;
  const { name, center } = x.target;
  const it = withThe(name);
  if (!center) return `${it[0].toUpperCase()}${it.slice(1)} orbits nothing, so there is no orbit to compare yours with.`;
  if (about.id === x.target.id) return `You are at ${it}: the Orbit window has your orbit around it.`;
  return `${it[0].toUpperCase()}${it.slice(1)} orbits ${withThe(center.name)}, and here you are around ${withThe(about.name)}. The orbits can be compared where you orbit ${withThe(center.name)} too.`;
}

export class TargetPanel {
  readonly root = el('section', { className: 'panel target-panel', ariaLabel: 'Target' });
  private readonly pick = el('select', { className: 'ui-input target-sel', title: 'What to compare your orbit with' });
  private readonly hint = el('p', { className: 'hint', textContent: 'Pick a planet or moon to compare your orbit with, here or by right-clicking it on the map. Or shape an orbit of your own and compare with that.' });
  private readonly why = el('p', { className: 'hint target-why' });
  private readonly startHead = el('div', { className: 'orbit-h' });
  private readonly startRow: HTMLElement;
  private readonly body: HTMLElement;
  private readonly fold: HTMLDetailsElement;
  private readonly rows: { id: string; row: HTMLElement; value: HTMLElement }[] = [];
  private raf = 0;
  /** Which of its parts show. */
  private parts = 'none';
  /** What shows has changed so much that the window's height did. */
  onResize: () => void = () => {};

  constructor(private readonly source: () => ReadoutSource, choose: (id: string) => void, private readonly virtual: { readonly root: HTMLElement; show(): void }) {
    this.pick.setAttribute('aria-label', 'Target');
    fillBodySelect(this.pick, (i) => BODIES[i].id, [{ value: '', label: 'No target' }, { value: VIRTUAL, label: 'Virtual orbit' }]);
    this.pick.onchange = () => choose(this.pick.value);
    const row = (id: string, name: string) => {
      const value = el('b', { className: 'sel' });
      const e = el('div', { className: 'kv orbit-kv', dataset: { readout: id } }, el('span', { textContent: name }), value);
      this.rows.push({ id, row: e, value });
      return e;
    };
    this.startRow = row('tstart', 'Relative inclination');
    this.fold = keptFold('target-more', 'Nodes and passes', false, el('div', {},
      row('tan', 'Ascending node'), row('tdn', 'Descending node'), row('tclosing', 'Closing speed'), row('tnext', 'Next pass')));
    this.body = el('div', { className: 'orbit-grid' },
      this.startHead, this.startRow,
      el('div', { className: 'orbit-h', textContent: 'At the cursor' }),
      this.why,
      row('tinc', 'Relative inclination'), row('tperiod', 'Period'), row('tphase', 'Phase angle'), row('tdist', 'Distance'), row('tspeed', 'Relative speed'), row('tclosest', 'Closest pass'),
      this.fold);
    this.root.append(this.pick, this.hint, virtual.root, this.body);
  }

  update(): void {
    if (this.raf || !this.root.isConnected) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.show();
    });
  }

  show(): void {
    if (!this.root.isConnected) return;
    const x = this.source(), t = x.target;
    setValue(this.pick, t?.target.id ?? '');
    this.hint.hidden = !!t;
    this.body.hidden = !t;
    this.virtual.show();
    if (t) {
      const why = whyNot(t);
      setText(this.why, why);
      this.why.hidden = !why;
      setText(this.startHead, t.start.kind === 'launch' ? 'At launch' : 'At the start');
      this.startHead.hidden = this.startRow.hidden = t.start.apart; // (nothing to line up a launch from Earth with)
      for (const r of this.rows) {
        const v = readout(r.id).value(x) ?? '—';
        setText(r.value, v);
        r.row.classList.toggle('na', v.startsWith('—'));
        if (['tinc', 'tperiod', 'tan', 'tdn', 'tphase'].includes(r.id)) r.row.hidden = !!why;
        if (r.id === 'tnext') r.row.hidden = isNone(t.next) || (!isNone(t.closest) && t.next.in === t.closest.in); // (the closest one, above)
      }
      foldNote(this.fold, why ? 'Closing speed' : 'AN, DN, closing speed');
    }
    const parts = !t ? 'none' : t.target.id === VIRTUAL ? 'virtual' : 'body';
    if (parts !== this.parts) this.onResize();
    this.parts = parts;
  }
}

/** The target's mark on the map: a reticle around it, as large as it is drawn. */
export class TargetMark {
  private readonly mark = el('div', { className: 'target-mark', hidden: true });

  constructor(root: HTMLElement) {
    this.mark.setAttribute('aria-hidden', 'true');
    this.mark.append(...['tl', 'tr', 'bl', 'br'].map((c) => el('i', { className: c })));
    root.append(this.mark);
  }

  /** `at`: its place and radius on the map, px; null: not in view. */
  update(at: { x: number; y: number; r: number; behind: boolean } | null): void {
    // Closer than this the body fills the map and needs no pointing at.
    this.mark.hidden = !at || at.r > 400;
    if (!at || this.mark.hidden) return;
    const r = Math.max(10, at.r + 6);
    this.mark.style.transform = `translate(${(at.x - r).toFixed(1)}px, ${(at.y - r).toFixed(1)}px)`;
    this.mark.style.width = this.mark.style.height = `${(2 * r).toFixed(1)}px`;
    this.mark.classList.toggle('behind', at.behind);
  }
}
