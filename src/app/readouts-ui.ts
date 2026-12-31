/**
 * "My readouts": the numbers the player has picked from the readouts list
 * (readouts.ts), nothing else. "Choose" turns the window into the whole list,
 * by group and searchable, each with its value now, to tick or untick; new
 * ones go at the end. The choice is remembered.
 */
import { button, checkbox, el, note, setText, unbroken, valueRow } from './dom';
import { DEFAULT_PICKS, parsePicks, readout, searchReadouts, type ReadoutDef, type ReadoutSource } from './readouts';

const KEY = 'sendit.readouts.v1';

export class ReadoutsPanel {
  readonly root = el('div', { className: 'panel my-readouts' });
  /** Chooses, for the window's title bar. */
  readonly chooseBtn = button('Choose', null, 'small mr-choose');
  private readonly list = el('div', { className: 'mr-list' });
  private readonly search = el('input', { type: 'search', className: 'ui-input mr-search', placeholder: 'Find a number', spellcheck: false, autocomplete: 'off' });
  private readonly choices = el('div', { className: 'mr-choices' });
  private readonly reset = button('Back to the usual five', () => this.pick([...DEFAULT_PICKS]), 'small');
  private readonly chooser: HTMLElement;
  private picks: string[];
  /** Choosing began or is over: the window's height changed. */
  onResize: () => void = () => {};
  private rows: { def: ReadoutDef; value: HTMLElement }[] = [];
  private raf = 0;

  constructor(private readonly source: () => ReadoutSource) {
    let saved: unknown = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    } catch { /* the default */ }
    this.picks = parsePicks(saved);
    this.search.setAttribute('aria-label', 'Find a number');
    this.search.oninput = () => this.build();
    this.chooseBtn.onclick = () => {
      this.choose(!!this.chooser.hidden);
      this.onResize();
    };
    this.chooser = el('div', { className: 'mr-chooser', hidden: true }, this.search, this.choices, this.reset);
    this.root.append(this.list, this.chooser);
    this.choose(false);
  }

  private choose(on: boolean): void {
    this.chooser.hidden = !on;
    this.list.hidden = on;
    this.chooseBtn.textContent = on ? 'Done' : 'Choose';
    this.chooseBtn.title = on ? 'Show only the numbers picked' : 'Pick the numbers shown here';
    this.chooseBtn.setAttribute('aria-pressed', String(on));
    this.search.value = '';
    this.build();
    if (on) this.search.focus({ preventScroll: true });
  }

  private pick(ids: string[]): void {
    this.picks = ids;
    try {
      localStorage.setItem(KEY, JSON.stringify(ids));
    } catch { /* not kept */ }
    this.build();
  }

  private build(): void {
    this.rows = [];
    const row = (def: ReadoutDef) => {
      const r = valueRow(def.name);
      if (def.otherTime) r.value.dataset.timeOther = '';
      this.rows.push({ def, ...r });
      return r;
    };
    if (!this.chooser.hidden) {
      const groups = searchReadouts(this.search.value).map(({ group, items }) => el('fieldset', { className: 'mr-group' },
        el('legend', { textContent: group }),
        ...items.map((def) => {
          const box = checkbox({ checked: this.picks.includes(def.id) });
          box.dataset.readout = def.id;
          box.onchange = () => {
            this.pick(box.checked ? [...this.picks, def.id] : this.picks.filter((x) => x !== def.id));
            this.choices.querySelector<HTMLElement>(`[data-readout="${def.id}"]`)?.focus({ preventScroll: true });
          };
          const { label, value } = row(def);
          return el('label', { className: 'ui-kv mr-pick' }, box, label, value);
        })));
      this.choices.replaceChildren(...(groups.length ? groups : [note('hint', 'Nothing by that name.')]));
    } else {
      this.list.replaceChildren(...(this.picks.length
        ? this.picks.map((id) => { const { root } = row(readout(id)); root.dataset.readout = id; return root; })
        : [note('hint', 'Nothing picked. Choose the numbers to keep in view.')]));
    }
    this.show();
  }

  /** The state or the orbit changed: show it on the next frame, if anyone is looking. */
  update(): void {
    if (this.raf || !this.root.isConnected) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.show();
    });
  }

  private show(): void {
    if (!this.root.isConnected) return;
    const x = this.source();
    for (const { def, value } of this.rows) {
      const v = def.value(x);
      setText(value, unbroken(v ?? '—'));
      const row = value.parentElement!; // (its row, or the row of the chooser)
      row.classList.toggle('na', v === null);
      row.classList.toggle('bad', v !== null && !!def.bad?.(x));
    }
  }

  /** The window has just been put on the map. */
  opened(): void {
    this.show();
  }
}
