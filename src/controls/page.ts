/**
 * The page's content: sections of controls, each with what it is for, the control itself on a window's background, and
 * what it holds. What the fields hold is in this file's closures; nothing is kept.
 */
import { ask, showShareLink } from '../app/ask-dialog';
import { button, buttonHtml, checkbox, checkRow, clockButton, el, entryButton, fact, fillBodySelect, fold, foldNote, note, resizeEdge, section, setSummary, setText, slider, sliderRow, tabStrip, tag, valueRow } from '../app/dom';
import { DurationField } from '../app/duration-field';
import { keptFold, panelFold } from '../app/folds';
import { aboveZero, NumberField, type NumberFieldOptions } from '../app/number-field';
import { wrapDegrees } from '../app/number-parts';
import { GIZMO, MAP, SPACECRAFT_COLOR, stageChip } from '../app/palette';
import { OrbitMap, passLayers } from '../app/pass-map';
import { distance, escapeSize, meets, offText, orbitSize, passFrom, speedsText, type Spot } from '../app/pass-map-view';
import { BODIES } from '../app/physics';
import { circular, orbitAt, orbitPeriod } from '../app/planning-layer';
import { closePopover, showPopover } from '../app/popover';
import { calendarToTdb, DAY, labelTime } from '../app/time';
import { TimeField, type TimeFieldOptions } from '../app/time-field';
import { fmtTime, nextTimeMode, onTimeMode, setTimeMode, TIME_MODE_LABEL, timeMode, type TimeMode } from '../app/timefmt';
import { parseDecimal } from '../app/decimal';
import { openList } from '../app/select-list';
import { systemView } from '../app/system-view';
import { StepChoice, Tuner } from '../app/tuner';

/** 2027-01-10 12:58:50 UTC. */
const EPOCH = labelTime(calendarToTdb({ year: 2027, month: 1, day: 10, hour: 12, minute: 58, second: 50 }), 'utc');

/** One line of an example: what is shown, and beside it what it holds. */
interface Line {
  body: HTMLElement;
  holds?: HTMLElement;
  /** The state it is in, and what brings it back to that. */
  caption?: string;
  again?(): void;
  /** What it says under itself needs room. */
  tall?: boolean;
}

interface Item {
  name: string;
  use: string;
  code: string;
  notes?: readonly string[];
  lines: readonly Line[];
}

function item({ name, use, code, notes, lines }: Item): HTMLElement {
  const back = el('section', { className: 'float-win', ariaHidden: 'true' });
  back.style.gridRow = `1 / span ${lines.length}`;
  return el('article', { className: 'cx-item', ariaLabel: name },
    about(name, use, code, notes),
    el('div', { className: 'cx-live' }, back, ...lines.map(({ body, holds, caption, again, tall }, k) => {
      const head = caption ? el('div', { className: 'cx-caption' }, caption, again ? button('Show', again, 'small') : null) : null;
      const cell = el('div', { className: 'fw-body cx-cell' }, head, body);
      cell.style.gridRow = String(k + 1);
      if (holds) holds.style.gridRow = String(k + 1);
      return el('div', { className: `cx-line${tall ? ' tall' : ''}` }, cell, holds);
    })));
}

function about(name: string, use: string, code: string, notes: readonly string[] = []): HTMLElement {
  return el('div', { className: 'cx-about' }, el('h3', { textContent: name }), el('p', { textContent: use }),
    notes.length ? el('ul', {}, ...notes.map((textContent) => el('li', { textContent }))) : null,
    el('code', { textContent: code }));
}

/** What a control holds: the value itself, and what it is. */
function held(what = ''): { root: HTMLElement; set(v: string | number): void } {
  const b = el('b');
  return { root: el('div', { className: 'cx-holds' }, b, what), set: (v) => setText(b, String(v)) };
}

const group = (...c: HTMLElement[]) => el('div', { className: 'cx-group' }, ...c);
const stack = (...c: HTMLElement[]) => el('div', { className: 'cx-stack' }, ...c);
const row = (text: string, c: HTMLElement) => el('label', { className: 'frow' }, el('span', { textContent: text }), c);
const options = (...names: string[]) => names.map((textContent, k) => el('option', { value: String(k), textContent }));

// ---- The fields, each holding its own value -----------------------------------------------------------------------

type Field<F> = { f: F; holds: HTMLElement };

function time(o: Omit<TimeFieldOptions, 'set'> & { refuse?(t: number): string | null }, t = 0, ep = EPOCH): Field<TimeField> {
  const h = held(o.precision === 'clock' ? 's of the day' : ep ? 's after the start' : 's from J2000 (TDB)');
  const show = (x: number) => {
    f.setValue(x, ep);
    h.set(x);
  };
  const f: TimeField = new TimeField({ ...o, set: (x) => {
    const why = o.refuse?.(x);
    if (why) return why;
    show(x);
  } });
  show(t);
  return { f, holds: h.root };
}

function duration(o: Omit<ConstructorParameters<typeof DurationField>[0], 'set'>, t: number): Field<DurationField> {
  const h = held('s');
  const show = (x: number) => {
    f.setValue(x);
    h.set(x);
  };
  const f: DurationField = new DurationField({ ...o, set: show });
  show(t);
  return { f, holds: h.root };
}

function number(o: Omit<NumberFieldOptions, 'set'> & { wraps?: boolean }, v: number): Field<NumberField> {
  const h = held(o.unit === '°' ? 'degrees' : o.unit || 'a count');
  const show = (x: number) => {
    f.setValue(x);
    h.set(Number.isNaN(x) ? 'empty' : x);
  };
  const f: NumberField = new NumberField({ ...o, set: (x, dir) => show(o.wraps && dir ? wrapDegrees(x) : x) });
  show(v);
  return { f, holds: h.root };
}

type AnyField = TimeField | DurationField | NumberField;
const key = (f: AnyField, k: string) => f.input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

/** The states a field can be in. Each is brought about as the player would: by a step, a key or a typed text. */
function states(make: (label: string, name: string) => Field<AnyField>, wrong: string): Line[] {
  const line = (caption: string, label: string, enter?: (f: AnyField) => void, tall = false): Line => {
    const { f, holds } = make(label, `${label} (example)`);
    enter?.(f);
    return { caption, body: f.root, holds, tall, ...(enter ? { again: () => enter(f) } : {}) };
  };
  const off: Line = { ...line('Disabled: just the value', 'Locked', (f) => f.setDisabled(true)), again: undefined };
  return [
    line('In hand: the part picked is the step', 'Picked'),
    line('A step stopped, and why', 'Stopped', (f) => { key(f, 'ArrowDown'); key(f, 'ArrowDown'); }, true),
    line('An entry refused, and why', 'Refused', (f) => {
      f.input.value = wrong;
      for (const t of ['input', 'change']) f.input.dispatchEvent(new Event(t, { bubbles: true }));
    }, true),
    off,
  ].map((l, k) => (k ? l : { ...l, again: () => {
    // (Its focus is the button's until the click is over.)
    const input = l.body.querySelector('input')!;
    input.focus();
    setTimeout(() => {
      for (const to of ['ArrowLeft', 'ArrowRight']) input.dispatchEvent(new KeyboardEvent('keydown', { key: to, bubbles: true, cancelable: true }));
    });
  } }));
}

const mostLength = { limits: () => [60, 400 * DAY] as const, most: () => 'this mission’s maximum' };

/** Which clock the times are shown on, as the Map window sets it for the whole app. */
function clockChoice(): HTMLElement {
  const modes: TimeMode[] = ['met', 'utc', 'tdb'];
  const buttons = modes.map((m) => {
    const b = el('button', { type: 'button', textContent: TIME_MODE_LABEL[m] });
    b.onclick = () => setTimeMode(m);
    return b;
  });
  const seg = el('div', { className: 'ui-seg', role: 'group', ariaLabel: 'Clock' }, ...buttons);
  const sync = () => buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(modes[k] === timeMode())));
  onTimeMode(sync);
  sync();
  return seg;
}

// ---- The sections -------------------------------------------------------------------------------------------------

function together(): HTMLElement[] {
  const site = el('select', { className: 'ui-input' }, ...options('Cape Canaveral', 'Kourou', 'Baikonur'));
  const t = time({ label: 'Liftoff', name: 'Liftoff', precision: 'second', part: 'minute' }, EPOCH, 0);
  const az = number({ label: 'Azimuth', name: 'Azimuth, degrees', buttons: 'Azimuth', unit: '°', digits: [1, 2], step: 0, wraps: true }, 90);
  const alt = number({ label: 'Parking alt', name: 'Parking altitude, km', buttons: 'Parking altitude', unit: 'km', digits: [0, 3], step: 0, limits: () => [100, 2000] }, 185);
  const len = duration({ label: 'Length', name: 'Flight length, with the others', precision: 'minute', part: 'day', ...mostLength }, 12.5 * DAY);
  const box = el('div', { className: 'launch-box ui-rows' }, row('Site', site), t.f.root, az.f.root, alt.f.root, len.f.root);
  const holds = el('div', { className: 'cx-holds cx-rows' }, t.holds, az.holds, alt.holds, len.holds);
  return [item({
    name: 'Rows in a window', code: '.ui-rows around them, --label-w on it · window.css .ui-step, style.css .frow',
    use: 'One value to a row: label, box, −, the step, +. The buttons line up from row to row.',
    notes: ['Click a part or a digit in the box: that is the step.', 'Arrow keys, the wheel and a sideways drag of the label step it. Shift: ten at a time.', 'Or type a value. Enter takes it, Escape takes it back.', '.ui-rows: boxes, − and + are under each other, also where one row is a time with its calendar. --label-w is the width of the labels.'],
    lines: [{ body: section('Rows', 'start', box), holds }],
  })];
}

function times(): HTMLElement[] {
  const second = time({ label: 'Start', name: 'Start of the flight', precision: 'second', part: 'minute' }, EPOCH, 0);
  const met = time({ label: 'Time', name: 'Burn center', precision: 'tenth', part: 'minute', met: true, mark: GIZMO.time }, 93784.5);
  const day = time({ label: 'Depart', name: 'Departure day', precision: 'day', part: 'day' }, labelTime(calendarToTdb({ year: 2031, month: 5, day: 4, hour: 0, minute: 0, second: 0 }), 'utc'), 0);
  const clock = time({ label: 'Hour', name: 'Local solar time', precision: 'clock', part: 'hour', local: 'Local solar time: at 12:00 the Sun is highest' }, 10.5 * 3600);
  const mode = held('the clock in use');
  const sync = () => mode.set(TIME_MODE_LABEL[timeMode()]);
  onTimeMode(sync);
  sync();
  return [
    item({
      name: 'TimeField', code: 'new TimeField({ … }) · src/app/time-field.ts',
      use: 'Every point in time. It follows the clock the app shows; showing a time never changes it.',
      notes: ['precision: second, tenth, day or clock (a time of day).', 'met: may be shown as T+; its clock’s name then switches the clock.', 'The button at the end opens the calendar.'],
      lines: [
        { caption: 'The app’s clock (Map window)', body: group(clockChoice()), holds: mode.root },
        { caption: 'To the second, always a date', body: second.f.root, holds: second.holds },
        { caption: 'To the tenth, T+ or a date', body: met.f.root, holds: met.holds },
        { caption: 'A day', body: day.f.root, holds: day.holds },
        { caption: 'A time of day on a clock of its own', body: clock.f.root, holds: clock.holds },
      ],
    }),
    item({
      name: 'Its states', code: 'set() returns why a time is refused · setDisabled(true)',
      use: 'What the field says stands over what is below it, so nothing moves.',
      lines: states((label, name) => time({ label, name, precision: 'second', part: 'minute', refuse: (t) => (t >= 0 ? null : 'It cannot be before the start of the flight.') }), 'soon'),
    }),
  ];
}

function durations(): HTMLElement[] {
  const len = duration({ label: 'Length', name: 'Flight length', precision: 'minute', part: 'day', ...mostLength }, 12.5 * DAY);
  const range = duration({ label: 'Search range', name: 'Search range', sign: '± ', precision: 'day', part: 'day', limits: () => [DAY, 400 * DAY] }, 30 * DAY);
  return [
    item({
      name: 'DurationField', code: 'new DurationField({ … }) · src/app/duration-field.ts',
      use: 'Every length of time. A number typed alone is days; “2d 4h”, “36h” and “01:30:00” also work.',
      notes: ['precision: minute or day.', 'sign: put before it, as ± for a range either way.', 'jump(): set it from a button beside it.'],
      lines: [
        { caption: 'To the minute', body: stack(len.f.root, group(button('÷2', () => len.f.jump(Math.round(len.f.value / 2)), 'small'), button('×2', () => len.f.jump(len.f.value * 2), 'small'), button('Max', () => len.f.jump(400 * DAY), 'small'))), holds: len.holds },
        { caption: 'Days, either way', body: range.f.root, holds: range.holds },
      ],
    }),
    item({
      name: 'Its states', code: 'limits(), most() · setDisabled(true)',
      use: 'It stops at the least and the most it can be, and says so.',
      lines: states((label, name) => duration({ label, name, precision: 'minute', part: 'day', ...mostLength }, label === 'Stopped' ? 60 : 3 * DAY), 'a while'),
    }),
  ];
}

function numbers(): HTMLElement[] {
  const angle = number({ label: 'Azimuth', name: 'Launch azimuth, degrees', buttons: 'Launch azimuth', unit: '°', digits: [1, 2], step: 0, wraps: true }, 359);
  const km = number({ label: 'Apoapsis', name: 'Apoapsis, km', buttons: 'Apoapsis', unit: 'km', digits: [0, 3], step: 1, grouped: true, limits: () => [185, 400000], least: () => 'the periapsis' }, 35786);
  const ships = number({ label: 'Ships', name: 'Ships', unit: '', digits: [0, 0], step: 0, limits: () => [1, 12] }, 3);
  const empty = number({ label: 'Target inc', name: 'Target inclination, degrees', buttons: 'Target inclination', unit: '°', digits: [1, 2], step: 0, optional: true, start: () => 28.5, limits: () => [0, 180] }, NaN);
  const thrust = number({ label: '', name: 'Thrust, kN', unit: 'kN', digits: [0, 3], step: 0, compact: true, limits: () => [-Infinity, 10000], refuse: aboveZero('kN') }, 981);
  const isp = number({ label: '', name: 'Isp, s', unit: 's', digits: [0, 2], step: 0, compact: true, limits: () => [-Infinity, 1000], refuse: aboveZero('s') }, 348);
  return [
    item({
      name: 'NumberField', code: 'new NumberField({ … }) · src/app/number-field.ts',
      use: 'Every number with a unit. The unit stands in the box, not in the label.',
      notes: ['digits: always shown, and shown at most.', 'grouped: 35,786 typed is no decimal comma.', 'optional: it may be empty; start() is where a step begins then.', 'Alt: a tenth of the step.'],
      lines: [
        { caption: 'An angle that goes round', body: angle.f.root, holds: angle.holds },
        { caption: 'A distance with limits', body: km.f.root, holds: km.holds },
        { caption: 'A count, no unit', body: ships.f.root, holds: ships.holds },
        { caption: 'May be empty', body: empty.f.root, holds: empty.holds },
      ],
    }),
    item({
      name: 'NumberField, compact', code: 'compact: true',
      use: 'The box alone, for tables and dense forms. The same keys; no buttons.',
      lines: [{ body: el('div', { className: 'engine' }, el('span', { textContent: 'E1' }), thrust.f.root, isp.f.root), holds: el('div', { className: 'cx-holds cx-rows' }, thrust.holds, isp.holds) }],
    }),
    item({
      name: 'Its states', code: 'limits(), least(), most(), refuse() · setDisabled(true)',
      use: 'It stops at its limits and says what set them. What can never be is refused.',
      lines: states((label, name) => number({ label, name, unit: 'kg', digits: [0, 3], step: 2, limits: (dir) => [dir ? 1200 : -Infinity, 50000], least: () => 'the dry mass' }, label === 'Stopped' ? 1200 : 4200), 'heavy'),
    }),
  ];
}

function tuners(): HTMLElement[] {
  const choice = new StepChoice([0.001, 0.01, 0.1, 1, 10], 'm/s', 3);
  choice.setDelivered(0.02);
  const level = held('the step all three share');
  const syncLevel = () => level.set(choice.text);
  choice.onChange(syncLevel);
  syncLevel();
  const axis = (label: string, mark: string, v: number): Line => {
    const h = held('m/s');
    const set = (x: number) => {
      v = Number(x.toFixed(6)) + 0;
      t.setValue(String(+v.toFixed(4) + 0));
      h.set(v);
    };
    const t = new Tuner({
      label, mark, choice, title: `${label} delta-v, m/s`, inputClass: 'dv', inputMode: 'decimal',
      nudge: (d) => set(v + d), zero: () => set(0), negate: () => set(-v),
      commit: (s) => {
        const x = s.trim() ? parseDecimal(s) : NaN;
        if (!Number.isFinite(x)) return 'Not a number';
        set(x);
        return null;
      },
    });
    set(v);
    return { body: t.root, holds: h.root };
  };
  return [item({
    name: 'Tuner and StepChoice', code: 'new Tuner({ … }), new StepChoice([ … ], unit, first) · src/app/tuner.ts',
    use: 'Only for the three Δv rows of the Burn window, which share one step. Any other number is a NumberField.',
    notes: ['The mark is the color the value has on the map.', '0 and ± show on hover and focus.', 'Shift: the next larger step, Alt: the next smaller, for one click, key or drag.', 'setDelivered(0.02): the tooltips of the steps below it say that the burn is not flown that closely.'],
    lines: [{ body: group(choice.view()), holds: level.root }, axis('Prograde', GIZMO.prograde, 3120.5), axis('Normal', GIZMO.normal, 0), axis('Radial out', GIZMO.radial, -42)],
  })];
}

function buttons(): HTMLElement[] {
  const last = held('pressed last');
  last.set('none');
  const press = (text: string, cls = '', disabled = false) => {
    const b = button(text, () => last.set(b.ariaLabel || text), cls);
    b.disabled = disabled;
    return b;
  };
  const cross = press('✕', 'icon');
  cross.ariaLabel = cross.title = 'Remove';
  const toggled = held('aria-pressed');
  const toggle = button('Choose', () => sync(toggle.getAttribute('aria-pressed') !== 'true'));
  const sync = (on: boolean) => {
    toggle.setAttribute('aria-pressed', String(on));
    toggled.set(String(on));
  };
  sync(true);
  const second = button('Choose', () => second.setAttribute('aria-pressed', String(second.getAttribute('aria-pressed') !== 'true')));
  second.ariaLabel = 'Choose, off at first';
  second.setAttribute('aria-pressed', 'false');
  const offOn = button('Choose', () => {});
  offOn.setAttribute('aria-pressed', 'true');
  offOn.disabled = true;
  const grip = button('', null, 'icon grip', { title: 'Drag, or press the arrow keys', ariaLabel: 'Move stop 1: arrow keys change its place', textContent: '⠿ 1. Depart' });
  const asText = el('div', { innerHTML: `Falls short by 120 m/s. ${buttonHtml('Use the upper stage', 'small')}` });
  asText.querySelector('button')!.onclick = () => last.set('Use the upper stage');
  const read = clockButton('', () => setTimeMode(nextTimeMode(timeMode())), '', { title: 'The same time on the next clock' });
  const mode = held('the clock in use');
  const tell = () => {
    setText(read, fmtTime(93784, 0, timeMode(), EPOCH));
    mode.set(TIME_MODE_LABEL[timeMode()]);
  };
  onTimeMode(tell);
  tell();
  return [item({
    name: 'Button', code: 'button(text, onClick, \'primary\', { title, ariaLabel }) · src/app/dom.ts, .ui-btn',
    use: 'Buttons are dark, and light when they are on. The bold one with a brighter edge does what the window is for; a part of a window has at most one.',
    notes: ['aria-pressed: "true" is on, "false" is off. Light means on, never “press me”.', 'primary: the main action.', 'small: beside a field, in a table or a title bar; small tight: in a narrow row with others.', 'icon: quiet, for a sign alone. Give it an aria-label and a title.', 'icon grip: what something is dragged by. It takes the arrow keys too.', 'buttonHtml: the same as a string, for a panel that writes itself anew.'],
    lines: [
      { caption: 'Primary and normal', body: group(press('Insert burn', 'primary'), press('Refine')), holds: last.root },
      { caption: 'Small', body: group(press('Small primary', 'primary small'), press('Small', 'small'), press('Tight', 'small tight'), press('Small, disabled', 'small', true)) },
      { caption: 'Icon, and a grip', body: group(cross, grip) },
      { caption: 'In a text, made as HTML', body: asText },
      { caption: 'On, off, and beside them a primary and a normal one', body: group(toggle, second, press('Insert burn', 'primary'), press('Refine')), holds: toggled.root },
      { caption: 'Disabled', body: group(press('Insert burn', 'primary', true), press('Refine', '', true), offOn, press('✕', 'icon', true)) },
    ],
  }), item({
    name: 'Clock', code: 'clockButton(text, onClick, cls) · src/app/dom.ts, .ui-clock',
    use: 'A clock that stands by itself (the status bar, the timeline, the name after a time field): a click shows every time on the next clock. In the font and color of where it stands.',
    notes: ['A time in a text or a table is timeEl(t) · src/app/time-el.ts.'],
    lines: [{ body: group(read), holds: mode.root }],
  }), ...entries()];
}

function entries(): HTMLElement[] {
  const chosen = held('picked');
  const names = ['3.61 km/s', '3.84 km/s', '4.02 km/s'];
  const what = [['412 days', '5 passes'], ['365 days', '4 passes'], ['290 days', '3 passes']];
  const list = names.map((name, i) => entryButton([el('b', { textContent: name }), ...what[i].map((textContent) => el('span', { textContent })), ...(i === 1 ? [el('span', { className: 'warnc', textContent: 'may be too much' })] : [])], () => pick(i), 'box', { role: 'radio', disabled: i === 2 }));
  const pick = (k: number) => {
    list.forEach((b, i) => { b.ariaChecked = String(i === k); });
    chosen.set(names[k]);
  };
  pick(0);
  const options = el('div', { className: 'cx-stack', role: 'radiogroup', ariaLabel: 'Example options' }, ...list);

  const opened = held('open');
  const stops = [['1', 'Ganymede', '2031-05-04', '412'], ['2', 'Europa', '2031-05-19', '655'], ['3', 'Io', '2031-06-02', '310']];
  let open = -1;
  const rows = stops.map((s, i) => entryButton(s.map((textContent) => el('span', { textContent })), () => {
    open = open === i ? -1 : i;
    sync();
  }, 'cx-columns'));
  const more = el('div', { className: 'hint cx-under' });
  const sync = () => {
    rows.forEach((b, i) => { b.ariaExpanded = String(i === open); });
    more.remove();
    if (open >= 0) rows[open].after(more);
    more.textContent = open < 0 ? '' : `What there is to say of ${stops[open][1]}.`;
    opened.set(open < 0 ? 'none' : stops[open][1]);
  };
  sync();
  const head = el('div', { className: 'ui-entry-head cx-columns' }, ...['', 'Stop', 'Date', 'Altitude, km'].map((textContent) => el('span', { textContent })));
  return [item({
    name: 'List entry', code: 'entryButton([ … ], onClick, \'box\', { role, ariaChecked }) · src/app/dom.ts, .ui-entry, .ui-entry-head',
    use: 'A whole line of a list that is pressed: to pick it, or to open what is under it. For something done to a line, put a Button in it; for a part of a window, use a Fold.',
    notes: ['box: an option that stands by itself, its name in a <b>, what is said of it in spans.', 'Without: a row of a table. The list sets the columns and the font; .ui-entry-head names them.', 'Picked: aria-pressed, or role radio and aria-checked. Open: aria-expanded. Do not say either by a class.', 'aimed: the row whose picture shows.'],
    lines: [{ caption: 'Options, one picked and one out of reach', body: options, holds: chosen.root }, { caption: 'Rows that open', body: el('div', { className: 'cx-stack' }, head, ...rows), holds: opened.root }],
  })];
}

function choices(): HTMLElement[] {
  const seg = held('');
  const names = ['Low', 'Medium', 'High'];
  const pick = (k: number) => {
    btns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === k)));
    seg.set(names[k]);
  };
  const btns = names.map((textContent, k) => {
    const b = el('button', { type: 'button', textContent });
    b.onclick = () => pick(k);
    return b;
  });
  pick(0);

  const select = (cls: string, name: string) => {
    const h = held('');
    const s = el('select', { className: cls, ariaLabel: name }, ...options('Earth', 'Mars', 'Jupiter'));
    s.onchange = () => h.set(s.selectedOptions[0].textContent!);
    h.set('Earth');
    return { s, h: h.root };
  };
  const plain = select('ui-input', 'Body'), quiet = select('ui-input quiet', 'Frame'), off = select('ui-input', 'Body, disabled');
  off.s.disabled = true;
  const long = select('ui-input', 'Body, grouped');
  fillBodySelect(long.s, (i) => BODIES[i].id);
  long.s.value = 'europa';
  long.h.querySelector('b')!.textContent = 'Europa';
  const some = select('ui-input', 'Body, one not to be had');
  some.s.options[1].disabled = true;
  const opens = (s: HTMLSelectElement) => () => openList(s);

  const check = (checked: boolean, name = '') => {
    const h = held('');
    const c = checkbox({ checked, ariaLabel: name || null });
    c.onchange = () => h.set(String(c.checked));
    h.set(String(checked));
    return { c, h: h.root };
  };
  const tab = held('shown');
  const view = (textContent: string) => el('p', { textContent });
  const views = {
    chain: { text: 'Chain', title: 'The chain from above', panel: view('The whole chain from above.') },
    routes: { text: 'Routes', title: 'Whole sequences of flybys', panel: view('Sequences that could get there.') },
    where: { text: 'Tisserand Graph', title: 'Where the next pass can go', panel: view('Where the next pass can go.') },
  };
  const strip = tabStrip('View (example)', views, (key) => tab.set(views[key].text));
  strip.show('chain');
  const mainTab = held('shown');
  const tabs = {
    transfer: { text: 'Transfer', panel: view('One transfer, from here to there.') },
    chain: { text: 'Flyby chain', panel: view('Several, by way of other bodies.') },
    course: { text: 'Correct course', panel: view('Back to the pass aimed for.') },
  };
  const mainStrip = tabStrip('Window (example)', tabs, (key) => mainTab.set(tabs[key].text), '', { main: true });
  mainStrip.show('transfer');

  const nodes = check(true), axis = check(false), alone = check(true, 'Burn 1 enabled'), offs = [check(true), check(false)];
  for (const o of offs) o.c.disabled = true;
  return [
    item({
      name: 'Segmented choice', code: '.ui-seg, aria-pressed on the one that is on',
      use: 'Two to five short choices, all in view. The one picked is light.',
      lines: [{ body: group(el('div', { className: 'ui-seg', role: 'group', ariaLabel: 'Detail' }, ...btns)), holds: seg.root }],
    }),
    item({
      name: 'Tab strip', code: 'tabStrip(name, { key: { text, title, panel }, … }, shown, cls) · src/app/dom.ts, .ui-tabs',
      use: 'Two to four views that take the same place, one at a time. To set a value, a segmented choice.',
      notes: ['It goes along the top of its views. Give them one size, so that going from tab to tab moves nothing.', 'Left, right, Home and End go from tab to tab; Tab goes on into the view.', 'show(key, focus) shows one from elsewhere, as a button that opens a view does.', 'cls only places it.'],
      lines: [{ body: el('div', {}, strip.root, ...Object.values(views).map((v) => v.panel)), holds: tab.root }],
    }),
    item({
      name: 'Main tabs', code: 'tabStrip(name, tabs, shown, cls, { main: true, first }) · src/app/dom.ts, .ui-tabs.main',
      use: 'The parts of a whole window, at its top: words, with a line under the one shown. The views inside one of them are a tab strip.',
      notes: ['The same control as the tab strip, with the same keys.', 'first: the tab shown to begin with. Tabs may share one panel.'],
      lines: [{ body: el('div', {}, mainStrip.root, ...Object.values(tabs).map((v) => v.panel)), holds: mainTab.root }],
    }),
    item({
      name: 'Dropdown', code: '<select class="ui-input">, and no more · the list: src/app/select-list.ts, .ui-list',
      use: 'One of a longer list. For planets and moons fill it with fillBodySelect (dom.ts).',
      notes: ['Opens the app’s own list, never the browser’s. Every <select> does: fill it, set it and listen to change as usual.', 'Keys: up, down, Home, End, or type its name; Enter takes it, Escape does not.', 'quiet: reads as text until the pointer or the focus is on it. In a list, for what is left as it was: what was changed stands out.'],
      lines: [
        { caption: 'Normal', body: plain.s, holds: plain.h },
        { caption: 'Quiet', body: quiet.s, holds: quiet.h },
        { caption: 'Open: long and in groups', body: long.s, holds: long.h, again: opens(long.s) },
        { caption: 'Open: one that cannot be chosen', body: some.s, holds: some.h, again: opens(some.s) },
        { caption: 'Disabled', body: off.s, holds: off.h },
      ],
    }),
    item({
      name: 'Checkbox', code: 'checkbox({ … }), checkRow(box, text) · src/app/dom.ts, .ui-check',
      use: 'Something that is on or off. The only checkbox: no browser one.',
      notes: ['checkRow: with its name beside it; a click on the name counts.', 'checkbox: alone, in a row of a list where a click on the row does something else. Give it an aria-label.'],
      lines: [
        { caption: 'With its name', body: checkRow(nodes.c, 'Mark ascending and descending nodes'), holds: nodes.h },
        { body: checkRow(axis.c, 'Rotation axis'), holds: axis.h },
        { caption: 'Alone in a row', body: group(alone.c, el('span', { textContent: 'Burn 1' })), holds: alone.h },
        { caption: 'Disabled', body: group(checkRow(offs[0].c, 'On'), checkRow(offs[1].c, 'Off')) },
      ],
    }),
  ];
}

function texts(): HTMLElement[] {
  const input = (cls: string, name: string, value: string) => {
    const h = held('');
    const i = el('input', { type: 'text', className: cls, ariaLabel: name, value, spellcheck: false, autocomplete: 'off' });
    i.oninput = () => h.set(i.value || 'empty');
    h.set(value || 'empty');
    return { i, h: h.root };
  };
  const plain = input('ui-input', 'Burn name', 'Mars departure'), quiet = input('ui-input quiet', 'Burn name, quiet', 'Mars departure'), bad = input('ui-input', 'Burn name, invalid', 'Mars departure'), off = input('ui-input', 'Burn name, disabled', 'Mars departure');
  bad.i.ariaInvalid = 'true';
  off.i.disabled = true;
  const find = input('ui-input', 'Find a number', '');
  find.i.type = 'search';
  find.i.placeholder = 'Find a number';
  const range = (name: string, className = '', disabled = false) => {
    const s = slider({ min: '0.05', max: '0.8', step: '0.05', value: '0.35', ariaLabel: name, className, disabled });
    const h = held(''), said = el('span');
    s.oninput = () => {
      h.set(s.value);
      setText(said, `${Math.round(Number(s.value) * 100)}%`);
    };
    s.dispatchEvent(new Event('input'));
    return { s, said, h: h.root };
  };
  const shown = range('Opacity'), alone = range('Opacity, no value'), tiny = range('Opacity, small', 'small'), still = range('Opacity, disabled', '', true);
  tiny.s.style.width = '36px';
  return [
    item({
      name: 'Text input', code: '<input class="ui-input">',
      use: 'Names, links and searches. Not for a time or a number: those have fields of their own.',
      lines: [
        { caption: 'Normal', body: plain.i, holds: plain.h },
        { caption: 'Search', body: find.i, holds: find.h },
        { caption: 'Quiet', body: quiet.i, holds: quiet.h },
        { caption: 'Invalid (aria-invalid)', body: bad.i, holds: bad.h },
        { caption: 'Disabled', body: off.i, holds: off.h },
      ],
    }),
    item({
      name: 'Slider', code: 'slider({ … }), sliderRow(slider, value) · src/app/dom.ts, .ui-range',
      use: 'How something looks, or an amount found by eye. For an exact number use a NumberField.',
      notes: ['sliderRow: with what it stands at beside it.', 'small: for a window’s title bar.', 'Arrow keys step it; Home and End go to its ends.', 'The timeline has none: its playhead is dragged on its ruler (timeline.ts).'],
      lines: [
        { caption: 'With its value', body: row('Opacity', sliderRow(shown.s, shown.said)), holds: shown.h },
        { caption: 'Alone', body: row('Opacity', alone.s), holds: alone.h },
        { caption: 'Small', body: group(tiny.s), holds: tiny.h },
        { caption: 'Disabled', body: row('Opacity', sliderRow(still.s, still.said)), holds: still.h },
      ],
    }),
  ];
}

/** A bar with an edge that makes it taller. */
function edge(): HTMLElement {
  const h = held('px'), bar = el('div', { className: 'panel', textContent: 'A docked bar' });
  Object.assign(bar.style, { boxSizing: 'border-box', padding: '8px 10px', border: '1px solid var(--edge)' });
  let height = 42;
  const set = (x: number) => {
    height = x;
    bar.style.height = `${x}px`;
    h.set(Math.round(x));
  };
  let was = height;
  const { root, sync } = resizeEdge({
    label: 'Height of the bar', title: 'Drag to make the bar taller; double-click for its usual height', height: () => height, limits: () => [42, 120],
    set: (x, done) => { set(x); if (done) was = x; }, giveUp: () => set(was), reset: () => set(was = 42),
  });
  bar.append(root);
  set(height);
  sync();
  return item({
    name: 'Edge of a bar', code: 'resizeEdge({ … }) · src/app/dom.ts, .ui-edge',
    use: 'Makes a bar docked at the bottom taller: the timeline. A window over the map has edges of its own.',
    notes: ['Drag it: up is taller. Escape gives the drag up.', 'Double-click: back to the usual height.', 'Arrow Up / Down go by 10 px, with Shift by 40; Home and End go to the limits.'],
    lines: [{ caption: 'Drag its top edge', body: bar, holds: h.root }],
  });
}

function folds(): HTMLElement[] {
  const open = (f: HTMLDetailsElement) => {
    const h = held('open');
    f.addEventListener('toggle', () => h.set(String(f.open)));
    h.set(String(f.open));
    return h.root;
  };
  const hint = (textContent: string) => el('div', { className: 'hint', textContent });
  const inner = fold('A fold in a fold', hint('Set in a little from the one around it.'));
  const kept = keptFold('controls-kept', 'Nodes and passes', false, hint('It is still open the next time the app is loaded.'), inner);
  foldNote(kept, 'AN in 2 h 10 min');
  foldNote(inner, 'turn 31.2°\nmax 40.0°');
  const panel = section('Time cursor', 'controls-panel', hint('A whole panel, named after the panel.'));
  setSummary(panel, 'T+1d 02:03:04');
  const whole = panelFold('controls-panel', panel);
  return [item({
    name: 'Fold', code: 'keptFold(), panelFold() · src/app/folds.ts, fold(), foldNote(), setSummary() · src/app/dom.ts',
    use: 'For what is needed now and then. Its line says in a few words what is in it.',
    notes: ['keptFold: remembers being open, under its key.', 'panelFold: a whole panel, with setSummary for its note.', 'fold: forgets.', 'A note can have two short lines, with a line break between them.'],
    lines: [{ body: stack(kept), holds: open(kept) }, { body: stack(whole), holds: open(whole) }],
  })];
}

function facts(): HTMLElement[] {
  const shown = ([['Δv', '3,120.5 m/s'], ['Burn', '4 min 12 s'], ['Δv left', '0 m/s']] as const).map(([name, value]) => {
    const f = fact(name);
    f.set(value);
    return f.root;
  });
  shown[2].classList.add('warn');
  const kv = (name: string, value: string, cls = '') => valueRow(name, value, cls).root;
  const chip = (text: string, tone: string) => el('button', { type: 'button', className: `chip tone-${tone}`, textContent: text });
  return [
    item({
      name: 'Facts', code: 'fact() · src/app/dom.ts, in a .ui-facts',
      use: 'The few numbers that always show, three to a row. warn: something is wrong with it.',
      lines: [{ body: el('div', { className: 'ui-facts' }, ...shown) }],
    }),
    item({
      name: 'Value rows', code: 'valueRow(name, value, cls), valueRowHtml() · src/app/dom.ts, .ui-kv',
      use: 'A longer list, a name and a value to a line. Numbers about the flight come from readouts.ts.',
      notes: ['cls says how it stands: warn, bad, or na where there is no value.', 'valueRowHtml: the same as a string, for a panel that writes itself anew.'],
      lines: [{ body: el('div', {}, kv('Periapsis', '185 km'), kv('Apoapsis', '35,786 km'), kv('Inclination', '28.5°'), kv('Actual Δv', '2,870 m/s', 'warn'), kv('Ascent', 'cannot reach orbit', 'bad'), kv('Next apoapsis', '—', 'na')) }],
    }),
    item({
      name: 'Badges', code: 'tag(text, color, title) · src/app/dom.ts, .ui-tag · stageChip() · src/app/palette.ts · .chip.tone-* · style.css',
      use: 'A tag says which or what: the stage that flies a burn, in its color and always with its name, or a word in gray. Not to press. The status bar says how the flight ends in a chip, which is a button.',
      lines: [
        { caption: 'Stages', body: group(...[0, 1, 2, 3].map((i) => stageChip(i, false, `S${i + 1}`)), stageChip(4, true, 'SC')) },
        { caption: 'Words', body: group(tag('At cursor'), tag('reaches orbit', 'var(--accent)')) },
        { caption: 'Status', body: group(chip('Success', 'ok'), chip('Impact', 'fail'), chip('Replaying…', 'busy'), chip('Preview', 'info')) },
      ],
    }),
    item({
      name: 'Notes', code: 'note(level, text, cls), noteHtml(), setLevel() · src/app/dom.ts, .hint, .ui-note',
      use: 'hint: a line of explanation. note: how something went or stands. warn: something to know before going on. error: what is wrong, or was refused.',
      notes: ['The box is there only while it says something.'],
      lines: [
        { body: note('hint', 'Early is cheap but inaccurate; late is accurate but dear.') },
        { body: note('note', 'Burn designed: the exact flight passes Mars at 300 km.') },
        { body: note('warn', 'This plan was made for an older version of the mission.') },
        { body: note('error', 'The burn begins before the one before it has ended.') },
      ],
    }),
  ];
}

function overs(): HTMLElement[] {
  const len = duration({ label: 'Length', name: 'Length, in a popover', precision: 'minute', part: 'day', ...mostLength }, 12.5 * DAY);
  const box = el('div', { className: 'ui-pop cx-popped', role: 'dialog', ariaLabel: 'Example popover' }, len.f.root);
  const opener = button('Flight length…', () => {
    if (!closePopover(opener)) showPopover({ root: box, anchor: opener, opener });
  });
  const tipped = button('Rest the pointer here', () => {});
  tipped.title = 'What it does, in a sentence, and its key if it has one';
  const answer = held('the answer');
  answer.set('none yet');
  const asks = button('Discard plan…', async () => {
    answer.set((await ask({ title: 'Discard the current plan?', text: 'Nothing is lost here: this is the example on the controls page.', action: 'Discard plan', opener: asks })) ? 'yes' : 'no');
  });
  const link = button('Share link…', () => void showShareLink('https://example.com/#plan', link));
  return [
    item({
      name: 'Popover', code: 'showPopover(), closePopover() · src/app/popover.ts, .ui-pop',
      use: 'A small box a button opens beside it. One at a time; Escape or a press elsewhere closes it.',
      lines: [{ body: group(opener), holds: len.holds }],
    }),
    item({
      name: 'Tooltip', code: 'title="…"',
      use: 'The browser’s own. Never the only place something is said.',
      lines: [{ body: group(tipped) }],
    }),
    item({
      name: 'Question', code: 'await ask({ title, text, action }) · src/app/ask-dialog.ts',
      use: 'Before something is lost. The button names what it does, never “OK”. No browser confirm or prompt anywhere.',
      notes: ['showShareLink(): the same box with a link to copy.'],
      lines: [{ body: group(asks, link), holds: answer.root }],
    }),
  ];
}

function charts(): HTMLElement[] {
  // A pass of Venus at a v∞ of 6 km/s, from an orbit out to the Earth's.
  const view = systemView();
  const { mu, bodies } = view;
  const venus = bodies.find((b) => b.id === 'venus')!;
  const at = circular(distance(venus), mu), w = 6e3, pump = 1.4;
  const pass = passFrom(at, { w, pump, crank: 0 }, { launch: false, body: venus, minRadius: 6.4e6, mu, ratios: [[1, 1], [3, 4], [4, 3], [3, 2]].map(([m, n]) => ({ m, n })), bodies });
  // (Two legs off the map: one comes closer than it goes, one escapes.)
  const { x, y } = view.look.axes;
  const legs = [orbitAt(at, w, pump, 0, mu), { rp: x[0] / 2, ra: y[1] / 4 }, { rp: distance(venus), ra: Infinity }];
  const box = el('div', { className: 'pl-root cx-map' });
  const taken = held('taken last');
  taken.set('nothing');
  let chosen: Spot | null = null;
  const show = () => map.update(view, passLayers({ pass, legs }, { stops: [venus], stop: 0 }, view, chosen));
  const map: OrbitMap = new OrbitMap({
    name: () => 'Example map of orbits: arrow keys move along the line, with Shift to the next point',
    room: () => [['88.88 × 88.88 AU, period 88,888 days'], [`v∞ ${bodies.slice(0, 4).map((b) => `${b.name} 88.8`).join(', ')} km/s, and 5 more`]],
    read: (o) => (o ? [Number.isFinite(o.orbit.ra) ? `${orbitSize(view.look, o.orbit)}, period ${view.long(orbitPeriod(o.orbit, mu), true)}` : escapeSize(view.look, o.orbit), offText(o.orbit, view.look) || speedsText(meets(o.orbit, bodies, mu), [venus.id], view.noun)] : ['Thick line: one pass of Venus, v∞ 6.00 km/s', 'Point at a dot, a crossing or anywhere else']),
    take: (o) => {
      taken.set(o.key ?? orbitSize(view.look, o.orbit));
      chosen = o;
      show();
      return false;
    },
    enlarge: (on) => box.classList.toggle('large', on),
  });
  box.append(map.root);
  show();
  return [el('article', { className: 'cx-wide', ariaLabel: 'Map of orbits' },
    about('Map of orbits', 'Every orbit about a body as a point, with each planet’s or moon’s lines of equal v∞ (a Tisserand graph). The Flyby chain’s “Tisserand Graph” and the tour of moons are both this one.',
      'new OrbitMap(host, { head, foot }), update(system, layers) · src/app/pass-map.ts, drawn by src/app/pass-map-view.ts',
      ['The host says what lies on it (points, lines, ways, a goal), what is said of a place, and what a click does.', 'A point with edge: true whose orbit is off the whole map lies at its edge, with an arrow that way; offText says why.', 'Pointing, the keys, Enlarge, zooming, the waiting state and the steady height of the text are the map’s own.', 'It zooms as a porkchop does (PlotAxes in src/app/porkchop-plot.ts): drag a box, or drag with ⌘, Ctrl or Shift to move along. In the planner also with ⌘ or Ctrl and the wheel: its window hands the wheel on.']),
    box, taken.root)];
}

function windows(): HTMLElement[] {
  const frame = el('iframe', { className: 'cx-frame', src: '?stage', title: 'Two windows and the toolbar' });
  return [el('article', { className: 'cx-wide', ariaLabel: 'Window' },
    about('Window', 'Every panel over the map. Drag the title bar; resize by the edges and the corner. Opacity, collapse and the grip show while the pointer is in it.',
      'layout.addWindow(key, label, body, { size, fit, side, tools }) · src/app/layout.ts, and a button in src/app/tools.ts',
      ['fit: as tall as what is in it.', 'side: worked in on the left, read on the right.', 'tools: controls of its own in the title bar.']),
    frame), edge()];
}

function variables(): HTMLElement[] {
  const css = getComputedStyle(document.documentElement);
  const entry = (name: string, use: string, sample: HTMLElement, value = css.getPropertyValue(name).trim()) =>
    el('div', { className: 'cx-var' }, el('span', { className: 'cx-sample' }, sample), el('code', { textContent: name }), el('span', { textContent: `${use} ${value}` }));
  const styled = (style: Partial<CSSStyleDeclaration>, text = '') => {
    const i = el('i', { textContent: text });
    Object.assign(i.style, { fontStyle: 'normal', ...style });
    return i;
  };
  const fill = (name: string, use: string) => entry(name, use, styled({ background: `var(${name})` }));
  const letters = (name: string, use: string) => entry(name, use, styled({ color: `var(${name})`, width: 'auto', height: 'auto' }, 'Aa'));
  const part = (name: string, use: string, code: string, ...vars: HTMLElement[]) => el('article', { className: 'cx-wide', ariaLabel: name }, about(name, use, code), el('div', { className: 'cx-vars' }, ...vars));
  const color = (name: string, value: string) => entry(name, '', styled({ background: value }), value);
  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
  return [
    part('Gray: windows and controls', 'Lighter is nearer or pressed. A window’s own opacity is the player’s.', ':root in src/app/window.css',
      entry('--win-rgb', 'A window.', styled({ background: 'rgb(var(--win-rgb))' })), fill('--surface-1', 'A title bar, a row under the pointer.'), fill('--surface-2', 'A button.'), fill('--surface-3', 'The main button; a window that is open.'), fill('--on', 'On, or picked.'), fill('--on-text', 'Text on that.'), fill('--field', 'A box to type in.'),
      entry('--edge', 'Borders.', styled({ border: '1px solid var(--edge)' })), entry('--edge-strong', 'The border of what is on or in hand.', styled({ border: '1px solid var(--edge-strong)' })),
      letters('--text', 'Text and values.'), letters('--text-2', 'Labels, units, notes.')),
    part('Size', 'Three spaces, three sizes of type.', ':root in src/app/window.css',
      ...([['--sp-1', 'Within a group.'], ['--sp-2', 'Between controls.'], ['--sp-3', 'A window’s sides.']] as const).map(([n, u]) => entry(n, u, styled({ width: `var(${n})`, height: `var(${n})`, background: 'var(--text-2)', borderRadius: '0' }))),
      ...([['--fs-small', 'Labels and notes.'], ['--fs-text', 'Text and controls.'], ['--fs-strong', 'The numbers that matter.']] as const).map(([n, u]) => entry(n, u, styled({ font: `var(${n}) system-ui, sans-serif`, width: 'auto', height: 'auto' }, 'Aa'))),
      entry('--ctl-h', 'The height of a control.', styled({ width: '4px', height: 'var(--ctl-h)', background: 'var(--text-2)' })), entry('--radius', 'Corners.', styled({ width: '24px', height: '24px', border: '1px solid var(--text-2)' }))),
    part('Color: the flight', 'Orbits, burns, warnings, plots and how it ends. Never a menu, a window or a button.', 'MAP, GIZMO, stageStyle() · src/app/palette.ts; --warn, --bad, --accent · src/app/style.css',
      color('MAP.coastPast', hex(MAP.coastPast)), color('MAP.coast', hex(MAP.coast)), color('MAP.planned', hex(MAP.planned)), color('SPACECRAFT_COLOR', SPACECRAFT_COLOR), color('GIZMO.prograde', GIZMO.prograde), color('GIZMO.normal', GIZMO.normal), color('GIZMO.radial', GIZMO.radial),
      fill('--warn', 'Look at this.'), fill('--bad', 'Wrong, or refused.'), fill('--accent', 'Done, or it worked.')),
  ];
}

const SECTIONS: readonly { id: string; title: string; text: string; make(): HTMLElement[] }[] = [
  { id: 'together', title: 'Side by side', text: 'A time, two numbers and a length, one under the other in the Launch window’s box.', make: together },
  { id: 'time', title: 'Time', text: 'A point in time.', make: times },
  { id: 'duration', title: 'Duration', text: 'A length of time.', make: durations },
  { id: 'number', title: 'Number', text: 'A number with a unit.', make: numbers },
  { id: 'tuner', title: 'Δv', text: 'The three parts of a burn.', make: tuners },
  { id: 'buttons', title: 'Buttons', text: 'Something to press.', make: buttons },
  { id: 'choices', title: 'Choices', text: 'One of a few, one of many, on or off.', make: choices },
  { id: 'text', title: 'Text and slider', text: 'Words, and amounts by eye.', make: texts },
  { id: 'folds', title: 'Folds', text: 'What can wait, behind one line.', make: folds },
  { id: 'facts', title: 'Values and notes', text: 'What is shown and not set.', make: facts },
  { id: 'over', title: 'Popovers and questions', text: 'What comes up over the rest.', make: overs },
  { id: 'charts', title: 'Charts', text: 'Drawn in one place each. The porkchop and the chain’s own map are only in the planner.', make: charts },
  { id: 'windows', title: 'Windows', text: 'What everything else stands in. Try these: they are the app’s own, on an empty ground.', make: windows },
  { id: 'variables', title: 'Color and size', text: 'Color belongs to the flight; controls are gray. Use the variables, not values of your own.', make: variables },
];

export function showPage(root: HTMLElement): void {
  root.append(
    el('nav', { className: 'cx-nav', ariaLabel: 'Sections' }, ...SECTIONS.map(({ id, title }) => el('a', { href: `#${id}`, textContent: title }))),
    el('main', {},
      el('header', { className: 'cx-intro' }, el('h1', { textContent: 'Shared controls' }),
        el('p', { textContent: 'The controls the app is built from, live. Use one of these before making a new one. On the right is the value each one holds. Nothing here touches your plan or settings.' })),
      ...SECTIONS.map(({ id, title, text, make }) => el('section', { className: 'cx-section', id }, el('header', {}, el('h2', { textContent: title }), el('p', { textContent: text })), ...make()))));
  // (What the address points at was not there yet when the page loaded.)
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
