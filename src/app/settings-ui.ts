/**
 * The Settings window: preferences that go for the whole app, in plain titled
 * sections, the leaderboard's identity key, and how the app runs on this
 * computer. (What is drawn for this
 * flight and view is in the View window, view-ui.ts.) A new setting is another
 * row in its section, a new section another `part`. They persist in the one
 * object of view settings that the View window saves too (view-settings.ts).
 */
import { burnCountdown, onBurnCountdown } from './burn-countdown';
import { checkbox, checkRow, el, section } from './dom';
import { panelFold } from './folds';
import { IdentityKey } from './identity-key';
import { hasBoards } from './leaderboard-ui';
import { onTimeMode, setTimeMode, timeMode } from './timefmt';
import { setDistanceMode } from './units';
import { saveViewSettings, type ViewSettings } from './view-settings';

/** A section of the window, its title over its rows. */
const part = (title: string, ...rows: HTMLElement[]): HTMLElement => section(title, 'settings', el('div', { className: 'sub', textContent: title }), ...rows);
const row = (text: string, c: HTMLElement): HTMLElement => el('label', { className: 'frow' }, el('span', { textContent: text }), c);

export class SettingsPanel {
  readonly root: HTMLElement;
  private readonly key = new IdentityKey();
  private readonly keyPart = part('Leaderboard', ...this.key.rows);
  private readonly animate = checkbox({ id: 'animate-orbits' });

  /** `perf`: the Performance panel (hud.ts); `motionChanged`: the player has chosen whether orbits are animated. */
  constructor(s: ViewSettings, perf: HTMLElement, motionChanged: () => void) {
    this.animate.onchange = () => {
      s.animateOrbits = this.animate.checked ? 'on' : 'off';
      saveViewSettings(s);
      motionChanged();
    };

    const dist = el('select', { className: 'ui-input dist-sel', title: 'How distances to bodies are shown everywhere (objectives, markers, events, readouts)' });
    dist.append(el('option', { value: 'alt', textContent: 'Altitude above the surface' }), el('option', { value: 'radius', textContent: 'Radius from the center' }));
    dist.value = s.distances;
    dist.onchange = () => {
      s.distances = dist.value === 'radius' ? 'radius' : 'alt';
      saveViewSettings(s);
      setDistanceMode(s.distances);
    };

    const times = el('select', { className: 'ui-input time-sel', title: 'How points in time are shown everywhere (timeline, nodes, events, markers, readouts); durations stay durations' });
    times.append(el('option', { value: 'met', textContent: 'Mission elapsed time (T+)' }), el('option', { value: 'utc', textContent: 'Absolute, UTC' }), el('option', { value: 'tdb', textContent: 'Absolute, TDB (simulation time)' }));
    times.value = s.timeMode;
    times.onchange = () => {
      s.timeMode = times.value as ViewSettings['timeMode'];
      saveViewSettings(s);
      setTimeMode(s.timeMode);
    };
    // (A click on a time, in the status bar or under the timeline, switches it too.)
    onTimeMode(() => {
      if (times.value !== timeMode()) { times.value = timeMode(); s.timeMode = timeMode(); saveViewSettings(s); }
    });
    onBurnCountdown(() => { s.burnCountdown = burnCountdown(); saveViewSettings(s); });

    this.root = el('div', { className: 'win-page' },
      part('Power and motion', checkRow(this.animate, 'Animate orbits', 'A glow travels along each orbit in the direction of motion, slower on longer orbits, and along the whole flight with a tail of 10 orbits; the lines of the flight are dimmer meanwhile (display only)')),
      part('Units and time', row('Distances', dist), row('Times', times)),
      ...(hasBoards() ? [this.keyPart] : []),
      panelFold('map-perf', perf));
  }

  /** Bring the identity key into view, in the open window. */
  showKey(): void {
    this.keyPart.scrollIntoView({ block: 'nearest' });
  }

  closed(): void {
    this.key.hide();
  }

  /** Show whether orbits are animated now (the caller resolves the default with the system's reduced-motion setting). */
  setAnimated(on: boolean): void {
    this.animate.checked = on;
  }
}
