/**
 * Map legend: a disclosure ("Legend") next to the timeline that lists what the
 * map draws, each entry with the shape and color the map uses (palette.ts),
 * including one burn swatch per stage of the current plan with its tag. Closed
 * by default; open state remembered.
 */
import { el } from './dom';
import { MAP, stageStyle } from './palette';
import type { AppState, Store } from './store';
import { stageRows } from './vehicle';

const KEY = 'sendit.legend.v1';

export class MapLegend {
  readonly root = el('details', { className: 'map-legend' });
  private readonly list = el('ul', { className: 'lg-list' });
  private key = '';

  constructor(private readonly store: Store<AppState>) {
    const sum = el('summary', { textContent: 'Legend' });
    sum.title = 'What the colors and shapes on the map mean';
    this.root.append(sum, this.list);
    try { this.root.open = localStorage.getItem(KEY) === 'open'; } catch { /* default closed */ }
    this.root.addEventListener('toggle', () => { try { localStorage.setItem(KEY, this.root.open ? 'open' : ''); } catch { /* not kept */ } });
    store.subscribe((s, p) => { if (s.plan !== p.plan) this.render(); });
    this.render();
  }

  private render(): void {
    const rows = stageRows(this.store.get().plan);
    const k = rows.map((r) => r.tag + r.name).join('|');
    if (k === this.key) return;
    this.key = k;
    const item = (sw: HTMLElement, text: string) => el('li', {}, sw, el('span', { textContent: text }));
    const line = (cls: string, color: string, text: string, tag = '') => {
      const sw = el('span', { className: `lg-sw ${cls}`, textContent: tag });
      sw.style.setProperty('--c', color);
      return item(sw, text);
    };
    const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
    const items: HTMLElement[] = [
      line('lg-line', hex(MAP.coastPast), 'Flown: the trajectory up to now, as best known'),
      line('lg-line', hex(MAP.coast), 'Ahead, if nothing fires from now on'),
      line('lg-line', hex(MAP.planned), 'Planned: ahead, with the burns as planned'),
      line('lg-line lg-faint', hex(MAP.profile), 'The flight as planned: where it would go had every burn gone exactly as commanded (View window, Flight path)'),
      line('lg-ring', hex(MAP.profile), 'A pass as planned; a thin line joins it to where the flight is expected to pass now'),
      line('lg-band', hex(MAP.coast), 'Where the craft can be: how a burn went is found out by tracking it'),
      line('lg-band', hex(MAP.band), 'Where burn errors can take the planned path'),
      ...rows.slice().reverse().filter((r) => rows.length > 1 || r.isSpacecraft).map((r) => {
        const ss = stageStyle(r.index, r.isSpacecraft, r.tag);
        return line('lg-burn', ss.color, `Burn flown by ${r.name}${rows.length > 1 ? '' : ''}`, rows.length > 1 ? ss.tag : '');
      }),
      line('lg-dot lg-node', stageStyle(0, true).color, 'Maneuver node (boxed label, stage tag), ▶ ignition, ■ cutoff'),
      line('lg-glyph', MAP.separation, 'Separation (stage dropped → next stage)', '✂'),
      line('lg-diamond', MAP.event, 'Event (periapsis, SOI change…)'),
      line('lg-diamond', MAP.closest, 'Closest approach to a target'),
      line('lg-diamond lg-bold', MAP.failure, 'Failure (impact, atmosphere)'),
      line('lg-tri', MAP.planeNode, 'AN ▲ / DN ▼ plane crossing'),
      line('lg-glyph', MAP.planeNode, 'Target (brighter orbit line; AN / DN are against its plane)', '⛶'),
      line('lg-glyph', 'var(--vo)', 'Virtual orbit: yours to shape, as a target (Target window)', '┅'),
      line('lg-line lg-faint', 'var(--vo)', 'Its ellipse at this moment, where the turning map makes its path another'),
      line('lg-glyph', 'var(--vo)', 'Another ship on the virtual orbit, or its phasing orbit’s (click to target it)', '○'),
      line('lg-square', MAP.site, 'Launch site (selected: ringed)'),
      line('lg-line lg-faint', '#9fc6ff', 'Body orbits: thin, in the body’s color'),
      // The timeline above the scrubber uses the same shapes and colors (hover or tap a mark for what and when).
      el('li', { className: 'lg-head', textContent: 'Timeline marks (hover or tap one; click to go there)' }),
      line('lg-burn', stageStyle(0, true).color, 'Burn (striped bar, its stage’s color)'),
      line('lg-bar', '#ff8a3d', 'Maneuver node'),
      line('lg-diamond', MAP.event, 'Event (periapsis, apoapsis, sphere of influence)'),
      line('lg-diamond', MAP.closest, 'Closest approach'),
      line('lg-square', MAP.failure, 'Failure / end of flight'),
      line('lg-tri', MAP.planeNode, 'Ascending node ▲ / descending node ▼'),
      line('lg-glyph', MAP.separation, 'Separation (drag to move)', '✂'),
      line('lg-ring', '#9fc6ff', 'Several marks close together'),
    ];
    this.list.replaceChildren(...items);
  }
}
