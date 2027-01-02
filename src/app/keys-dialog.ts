/**
 * The help dialog ("Help and shortcuts"): how a flight goes, then the controls. The keyboard part is generated from the
 * binding table (shortcuts.ts) that also drives the key handling. A fixed
 * header with the Close button, a body that scrolls on its own, sized to fit
 * the viewport; key / action in two columns on wide screens, stacked on
 * narrow ones (CSS). Touch gestures come first on touch devices. Closes with
 * Escape, Close or a click on the backdrop; focus stays inside while open and
 * goes back to the button that opened it.
 */
import { buildStamp } from './build-info';
import { button, el, modalBehavior } from './dom';
import { BINDINGS, BINDING_NOTES, GROUP_TITLE, type BindingGroup } from './shortcuts';

type Rows = readonly [string, string][];

export const MOUSE: Rows = [
  ['Drag', 'Orbit the camera (tilt and turn)'],
  ['Wheel / trackpad pinch', 'Zoom'],
  ['Click the trajectory', 'Pick that point: the time cursor moves there and its time, altitude and speed show; then “Add node here” (or N / Enter). A click never adds a node by itself, and a click that ends a drag does nothing'],
  ['Click a marker', 'Says what it is; a node marker selects it, an AN / DN marker moves the time cursor there. A cluster (“+2”) fans out on the first click'],
  ['Right-click a marker', 'Lock its label (apoapsis, periapsis, AN / DN and other events): it stays where it is on the screen, always visible, with an arrow to the point, and its number keeps up while you drag a node. Drag the label to put it elsewhere; right-click it again, or click its lock, to unlock. On a Mac also a two-finger click or Ctrl+click'],
  ['Right-click a planet or moon', 'Set it as the target, or clear it: the Target window compares your orbit with its orbit, and AN / DN are where you cross its orbital plane'],
  ['Drag a handle of the virtual orbit', 'While it is being shaped (Target window): Pe and Ap move in and out, the arrows turn and tilt it, the dot is its craft. With Shift a tenth as far and without settling on a circle or the equator. Esc puts the drag back, or finishes shaping; Ctrl+Z (⌘Z) takes back a change of the shape, with Shift it does it again'],
  ['Drag “Over 81.0° W” along the equator', 'A virtual orbit that stays over one place, seen in the view that turns with the ground: moves it, and any ships it shares the orbit with, to another longitude, in tenths of a degree (Shift: freely). Ctrl+Z (⌘Z) takes it back'],
  ['Click a ship on the virtual orbit', 'Makes it the target, or the one on the phasing orbit. How many there are is set in the Target window'],
  ['Right-drag', 'Orbit the camera, as a drag does'],
  ['Double-click', 'Focus what is under the pointer: the spacecraft; a node or burn marker; an event or AN / DN marker; a launch site; a body (the one nearest the camera); else a point on the trajectory. On a burn or a separation it also opens the Burns window'],
  ['Drag along the timeline’s ruler', 'Moves the playhead (the time cursor) to look anywhere along the flight; a click brings it there. Focused, it goes by the arrow keys (Shift: ten times as far), Page Up / Down, Home and End'],
  ['Hover a timeline mark', 'Says what it is and when; click it to move the time cursor there'],
  ['Drag the timeline’s end', 'Makes the flight shorter; held past the edge, longer. Click it to set the flight length exactly'],
  ['Drag the timeline’s top edge', 'Makes the timeline taller: its marks get larger, and those close together spread over more rows. Double-click the edge for the usual height. Focused, it goes by Arrow Up / Down (Shift: four times as far), Home and End'],
  ['A Δv in the Burns window', 'Drag its name sideways to tune it. − and + go by the step you choose (0.001 to 10 m/s), with Shift by the next larger and with Alt by the next smaller. The arrow keys and the wheel do the same in the field you are typing in'],
  ['A time, a date or a length of time', 'Click the part to change (day, hour, minute…): − and +, Arrow Up / Down, the wheel and dragging its name sideways step that part, with Shift by ten. Arrow Left / Right go to the next part. Or type: over that part, or select all for a whole time. The calendar button picks a day and keeps the time of day; a click on MET, UTC or TDB switches every time in the app. In a length of time a number alone is days (“3.5”); “2d 4h” works too'],
  ['A number with a unit', 'Works like a time: click a digit, and −, +, Arrow Up / Down, the wheel and dragging its name sideways step that digit, with Shift by ten and with Alt by a tenth. Arrow Left / Right go to the next digit. Tab, or a click on its name or beside the digits, marks the whole number: type another, with or without its unit'],
  ['Wheel over a planner plot', 'Scrolls the planner; with Ctrl or ⌘ held, or a pinch, it zooms the plot about the pointer'],
  ['Drag on a planner plot', 'Zooms to a box; on the dot it moves the dot; with Ctrl (⌘ on a Mac) or Shift held it moves the plot along'],
];

export const TOUCH: Rows = [
  ['One-finger drag', 'Orbit the camera'],
  ['Pinch', 'Zoom (on the timeline: zoom the timeline)'],
  ['Two-finger drag', 'Tilt and turn'],
  ['Tap the trajectory', 'Pick that point: the time cursor moves there; then “Add node here”'],
  ['Tap a marker', 'Says what it is; a node marker selects it; a cluster (“+2”) fans out first'],
  ['Double-tap', 'Focus what is under the finger (spacecraft, marker, body or trajectory point)'],
  ['Tap a timeline mark', 'Says what it is and moves the time cursor there'],
  ['Tap the time', 'Cycle the time display: MET → UTC → TDB (status bar or timeline)'],
];

/** Map marker legend. */
export const LEGEND: Rows = [
  ['◉ Burn 1 (orange, boxed)', 'A maneuver node you placed; ▶ / ■ mark where the burn starts and ends. The thick orange stretch of the path is the burn itself.'],
  ['✂ S2 → SC (teal)', 'A separation: the lower stage is dropped there with whatever propellant it holds, and the next stage fires the burns after it. On the timeline it is a teal scissors mark: drag it to move it, double-click it to edit.'],
  ['S2 / SC chip on a burn', 'The stage that fires the burn: S1, S2… are the launch vehicle\'s stages, SC the spacecraft'],
  ['◆ Periapsis, Apoapsis (blue)', 'Event from the replay: lowest / highest point of the orbit'],
  ['◆ Closest to Moon (yellow)', 'Event: closest approach to a body you actually pass near (or a mission target)'],
  ['◆ IMPACT (red)', 'Event: the flight ends here'],
  ['▲ AN / ▼ DN (violet)', 'Ascending / descending node: where the orbit crosses the reference plane (cheapest place to change plane)'],
  ['Violet corners', 'The target: its orbit line is brighter, and AN / DN are where you cross its orbital plane'],
  ['■ Launch site (green)', 'Launch site on the surface; the selected one is ringed'],
  ['Faded marker, no name', 'Behind a planet as seen from the camera (not tappable); only the selected item and a failure keep their name'],
  ['Pale marker', 'Far in time from the time cursor; names near the cursor and the selected item win the space'],
  ['Name with a thin line', 'No room beside the marker (or it is over a planet): the name sits off to the side, the line points to the marker'],
  ['Label with a lock and an arrow', 'A locked label. It follows the same revolution of the same leg while you edit. Dashed: the point is behind a body; an arrow to the edge of the map: it is out of view'],
  ['Burn 1 +2 (ringed dot)', 'Several markers at one spot: tap to fan them out, then tap the one you want'],
];

/** How a flight goes, for someone who has just arrived. */
export const FLYING: Rows = [
  ['1. Plan', 'Add the burns your mission needs: by hand (pick a point on the path, “Add node here”, pull its handles) or with the Transfer planner, which also does chains of flybys. The blue line is where they take you if they go exactly as planned; the band around it is where you may end up'],
  ['2. Fly', 'Press play. Now moves on, the path behind it turns green and can no longer be changed. The clock stops at every burn: look at it once more, then fire it'],
  ['3. Wait for tracking', 'A burn never goes exactly as planned, and nobody knows at once how it went. As time passes, tracking finds out and the band narrows: hours near Earth, days far out. Moving the time cursor, or playing it with the play button in the timeline, only looks ahead; it flies nothing and tells you nothing new'],
  ['4. Correct', '“Correct course…” works out one correction from what is known now: what it costs, how far off the pass can still be after it, and what waiting would change. Early is cheap but inaccurate, late is accurate but dear. Often one early and one late is right'],
  ['5. Again', 'After a flyby the next leg is yours to correct too. A flight that went wrong can be rewound: burns fired again get new errors'],
];

/** The windows, briefly (README "Flight-plan editor" says the same). */
export const PANELS: Rows = [
  ['The toolbar', 'Each button opens a window over the map, and closes it again. Drag a window by its title bar, resize it at its edges; what is open, and where, is remembered. “Tidy up” puts everything back in order'],
  ['My readouts', 'Only the numbers you pick: press Choose, and tick any of the list'],
  ['Vehicle', 'The stack, stage by stage: masses, engines, thrust-to-weight, delta-v with everything above it. A mission\'s vehicle is read-only; in Sandbox it is an editor (presets, add / remove / reorder stages)'],
  ['Launch', 'What the ascent costs (total Δv includes it), which stage reaches orbit and what the upper stage (or the spacecraft, if it finishes the ascent) has left; two charts of that against parking altitude and azimuth: tap or drag one to set the value'],
  ['Burn → Frame', 'A new node starts in the frame you are looking in; change it here. “Earth orbit (non-rotating)”: prograde is along the orbit, however the map is drawn. “Earth surface (rotating)”: along the path over the ground, as the view “Rotating with a body\'s surface” draws it. “Stop relative to ground” then fills in the burn that ends standing still over it: at 35,786 km above the equator, that is geostationary orbit'],
  ['Separations', 'Flight actions like burns: “Separation at cursor”, or “separate after” a burn. Burns after a separation are fired by the next stage'],
  ['Orbit', 'The orbit at the time cursor about the dominant (or a pinned) body: osculating elements, i.e. the two-body orbit matching this instant, which drift in an N-body flight; the replay\'s real next apsis alongside. The status bar shows the same orbit'],
  ['Time display', 'Mission elapsed time (T+), UTC or TDB, in Settings or by tapping the time under the timeline / in the status bar; every point in time follows it. A burn’s time is when it ignites; its node, on the map, is at the middle of the burn. In the list of the Burns window a click on a time also offers a countdown to each burn: T+ → countdown → UTC. The transfer planner keeps calendar dates, with T+ alongside'],
];

const SEP = new Set(['or', '·', 'none']);

function caps(list: readonly string[]): HTMLElement {
  const d = el('span', { className: 'kcaps' });
  list.forEach((c, i) => {
    if (SEP.has(c)) d.append(el('span', { className: 'ksep', textContent: c }));
    else {
      if (i > 0 && !SEP.has(list[i - 1])) d.append(el('span', { className: 'ksep', textContent: '+' }));
      d.append(el('kbd', { textContent: c }));
    }
  });
  return d;
}

function rowsList(rows: { key: HTMLElement; desc: string; id?: string }[]): HTMLElement {
  const dl = el('dl', { className: 'krows' });
  for (const r of rows) {
    const row = el('div', { className: 'krow' }, el('dt', {}, r.key), el('dd', { textContent: r.desc }));
    if (r.id) row.dataset.action = r.id;
    dl.append(row);
  }
  return dl;
}

const textRows = (rows: Rows) => rowsList(rows.map(([k, v]) => ({ key: el('span', { className: 'kterm', textContent: k }), desc: v })));
const block = (title: string, cls: string, body: HTMLElement) => el('section', { className: `kblock ${cls}` }, el('h3', { textContent: title }), body);

/** The keyboard sections, one per group, from the binding table. */
export function keyboardSections(): HTMLElement[] {
  const groups: BindingGroup[] = ['time', 'map', 'edit'];
  return groups.map((g) => {
    const rows = BINDINGS.filter((b) => b.group === g).map((b) => {
      // "Delete / Backspace" style alternatives: separate caps with "or".
      const list = b.caps.length > 1 && b.caps.every((c) => !SEP.has(c) && c !== 'Shift' && !c.startsWith('Ctrl')) ? b.caps.flatMap((c, i) => (i ? ['or', c] : [c])) : b.caps;
      return { key: caps(list), desc: b.desc, id: b.id };
    });
    const notes = BINDING_NOTES.filter((x) => x.group === g).map((n) => ({ key: caps(n.caps), desc: n.desc }));
    return block(`Keys: ${GROUP_TITLE[g].toLowerCase()}`, `k-${g}`, rowsList([...rows, ...notes]));
  });
}

export class KeysDialog {
  readonly root = el('dialog', { className: 'keys' });
  private readonly body = el('div', { className: 'keys-body', tabIndex: 0 });
  private opener: HTMLElement | null = null;

  constructor(private readonly fallbackFocus: () => HTMLElement | null) {
    const title = el('h2', { id: 'keys-title', textContent: 'Help and shortcuts' });
    const close = button('Close', () => this.root.close(), 'keys-close');
    this.root.setAttribute('aria-labelledby', 'keys-title');
    this.body.setAttribute('aria-label', 'Help text');
    this.root.append(el('header', { className: 'keys-head' }, title, close), this.body, el('footer', { className: 'keys-foot' }, buildStamp()));
    modalBehavior(this.root);
    this.root.addEventListener('close', () => {
      const back = this.opener && this.opener.isConnected && this.opener.offsetParent !== null ? this.opener : this.fallbackFocus();
      this.opener = null;
      back?.focus();
    });
  }

  private build(): void {
    const touch = document.documentElement.classList.contains('touch');
    const gestures = [block('Touch', 'k-touch', textRows(TOUCH)), block('Mouse', 'k-mouse', textRows(MOUSE))];
    if (!touch) gestures.reverse();
    const keyboard = keyboardSections();
    const ordered = touch ? [...gestures, ...keyboard] : [...keyboard, ...gestures];
    this.body.replaceChildren(block('How a flight goes', 'k-flying', textRows(FLYING)), ...ordered, block('Windows', 'k-panels', textRows(PANELS)), block('Map markers', 'k-legend', textRows(LEGEND)));
  }

  show(opener?: HTMLElement | null): void {
    if (this.root.open) return;
    const a = document.activeElement as HTMLElement | null;
    this.opener = opener ?? (a && a !== document.body ? a : null);
    this.build();
    this.root.showModal();
    this.body.scrollTop = 0;
    (this.root.querySelector('.keys-close') as HTMLElement).focus();
  }
}
