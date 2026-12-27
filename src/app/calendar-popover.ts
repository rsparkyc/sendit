/**
 * The calendar a time field opens (time-field.ts): a month of days, with the month and the year to choose over it, in a
 * popover (popover.ts). A day closes it.
 *
 * Keys in the days: arrows by a day and a week, Home / End the ends of the week, Page Up / Down by a month (with Shift
 * a year), Enter or Space takes the day.
 */
import { el } from './dom';
import { closePopover, showPopover } from './popover';
import { daysInMonth } from './time-parts';

interface Day {
  year: number;
  month: number;
  day: number;
}

export interface CalendarOptions {
  /** What it stands next to, and the button that opened it (which gets the focus back). */
  anchor: HTMLElement;
  opener: HTMLElement;
  title: string;
  /** The clock the days are of. */
  clock: string;
  date: Day;
  pick(year: number, month: number, day: number): void;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const utc = (d: Day): Date => {
  const x = new Date(0);
  x.setUTCFullYear(d.year, d.month - 1, d.day);
  return x;
};
const same = (a: Day, b: Day) => a.year === b.year && a.month === b.month && a.day === b.day;
const clampYear = (y: number) => Math.max(1, Math.min(9999, y));

/** Open it, or close it if this button has it open. */
export function openCalendar(o: CalendarOptions): void {
  if (closePopover(o.opener)) return;
  let shut: (refocus: boolean) => void = () => {};

  let at: Day = { year: clampYear(o.date.year), month: o.date.month, day: o.date.day };
  const btn = (text: string, label: string, f: () => void) => {
    const b = el('button', { className: 'ui-btn icon', type: 'button', textContent: text, title: label });
    b.setAttribute('aria-label', label);
    b.onclick = f;
    return b;
  };
  const month = el('select', { className: 'ui-input', ariaLabel: 'Month' }, ...MONTHS.map((m, k) => el('option', { value: String(k + 1), textContent: m })));
  const year = el('input', { className: 'ui-input', type: 'text', inputMode: 'numeric', ariaLabel: 'Year', maxLength: 4, autocomplete: 'off', title: 'Type a year, or Arrow Up / Down (Shift: ten years)' });
  const grid = el('div', { className: 'ui-cal-days' });
  grid.setAttribute('role', 'grid');
  const root = el('div', { className: 'ui-cal' },
    el('div', { className: 'ui-cal-head' }, btn('«', 'A year earlier', () => byMonths(-12)), btn('‹', 'A month earlier', () => byMonths(-1)), month, year, btn('›', 'A month later', () => byMonths(1)), btn('»', 'A year later', () => byMonths(12))),
    grid, el('div', { className: 'ui-cal-note', textContent: `Days in ${o.clock}` }));
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', `${o.title}: calendar`);

  const go = (d: Day, focus: boolean) => {
    at = d;
    draw();
    if (focus) grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  };
  const byMonths = (n: number, focus = false) => {
    const k = at.year * 12 + at.month - 1 + n;
    const y = clampYear(Math.floor(k / 12));
    const m = (((k % 12) + 12) % 12) + 1;
    go({ year: y, month: m, day: Math.min(at.day, daysInMonth(y, m)) }, focus);
  };
  const byDays = (n: number) => {
    const x = utc({ ...at, day: at.day + n });
    if (x.getUTCFullYear() >= 1 && x.getUTCFullYear() <= 9999) go({ year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() }, true);
  };
  const draw = () => {
    month.value = String(at.month);
    year.value = String(at.year);
    const first = utc({ ...at, day: 1 }).getUTCDay();
    const n = daysInMonth(at.year, at.month);
    const row = (cells: HTMLElement[]) => {
      const r = el('div', { className: 'ui-cal-week' }, ...cells);
      r.setAttribute('role', 'row');
      return r;
    };
    const head = row(WEEK.map((w) => {
      const c = el('span', { textContent: w.slice(0, 2), ariaLabel: w });
      c.setAttribute('role', 'columnheader');
      return c;
    }));
    const weeks: HTMLElement[] = [];
    // (Always six weeks, so that nothing moves under the pointer from month to month.)
    for (let w = 0; w < 6; w++) {
      weeks.push(row(WEEK.map((_, k) => {
        const day = w * 7 + k - first + 1;
        const cell = el('span');
        cell.setAttribute('role', 'gridcell');
        if (day < 1 || day > n) return cell;
        const d = { ...at, day };
        const b = el('button', { type: 'button', className: 'ui-cal-day', textContent: String(day), tabIndex: day === at.day ? 0 : -1 });
        b.setAttribute('aria-label', `${MONTHS[at.month - 1]} ${day}, ${at.year}`);
        cell.setAttribute('aria-selected', String(same(d, o.date)));
        b.onclick = () => {
          shut(true);
          o.pick(d.year, d.month, d.day);
        };
        cell.append(b);
        return cell;
      })));
    }
    grid.replaceChildren(head, ...weeks);
  };
  month.onchange = () => byMonths(Number(month.value) - at.month);
  const typedYear = () => {
    const y = Number(year.value);
    if (/^\d{1,4}$/.test(year.value.trim()) && y >= 1) byMonths((y - at.year) * 12);
    else year.value = String(at.year);
  };
  year.onchange = typedYear;
  year.onfocus = () => year.select();

  root.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the map's shortcuts and the window's Escape are not for here
    if (e.target === year) {
      const n = { ArrowUp: 1, ArrowDown: -1 }[e.key];
      if (n) {
        e.preventDefault();
        typedYear();
        byMonths(12 * n * (e.shiftKey ? 10 : 1));
      } else if (e.key === 'Enter') typedYear();
      return;
    }
    if (!grid.contains(e.target as Node)) return;
    const dow = utc(at).getUTCDay();
    const act: Record<string, () => void> = {
      ArrowLeft: () => byDays(-1), ArrowRight: () => byDays(1), ArrowUp: () => byDays(-7), ArrowDown: () => byDays(7),
      Home: () => byDays(-dow), End: () => byDays(6 - dow),
      PageUp: () => byMonths(e.shiftKey ? -12 : -1, true), PageDown: () => byMonths(e.shiftKey ? 12 : 1, true),
    };
    if (!act[e.key]) return;
    e.preventDefault();
    act[e.key]();
  });
  for (const t of ['pointerdown', 'wheel'] as const) root.addEventListener(t, (e) => e.stopPropagation());

  draw();
  shut = showPopover({ root, anchor: o.anchor, opener: o.opener });
  grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
}
