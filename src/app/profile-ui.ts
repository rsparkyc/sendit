/**
 * The flight as planned against the one expected now, in numbers (issue #351): the table of one pass, in Correct course and in
 * the popup of its mark on the map, and the list of all passes with what keeps and forgets the profile. The numbers are the
 * readouts' ("Planned pass", readouts.ts).
 */
import { bestEstimate } from './ahead';
import { ask } from './ask-dialog';
import { dayAndTime, el, esc } from './dom';
import type { Editor } from './editor';
import { keptFold } from './folds';
import { burnsIgnited, nowT } from './flight';
import { byChance } from './kept-tour';
import { isHistorical } from './missions';
import { asItStands, commanded, type Profile } from './profile';
import { bodyName, offText, passPairs, passShown, passHeight, passTime, type PassPair } from './profile-view';
import { button, foldNote } from './planner-widgets';
import { readout, type ReadoutSource } from './readouts';
import type { AppState, Store } from './store';
import { planningLevels } from './tracking';

const ROWS = [['Closest', 'alt'], ['Side', 'side'], ['Time', 'time'], ['Comes in at', 'vinf']] as const;
const TIPS: Partial<Record<(typeof ROWS)[number][1], string>> = {
  side: 'Which side of the body it passes on: 0° prograde, 90° south, 180° retrograde, 270° north',
  vinf: 'Its speed relative to the body from far away, before the body pulls it in',
};

/** One pass, planned and expected now; null when there is none. */
export function passTable(s: AppState, i: number | null): HTMLElement | null {
  if (i === null || !passPairs(s)[i]) return null;
  const x: ReadoutSource = { s: { ...s, selectedPass: i }, orbit: null, target: null, frame: [], shownDv: () => null };
  const says = (id: string) => readout(id).value(x) ?? '—';
  const head = el('tr', {}, el('th'), el('th', { textContent: 'Planned' }), el('th', { textContent: 'Now' }));
  const rows = ROWS.map(([name, k]) => el('tr', { title: TIPS[k] ?? '' }, el('th', { textContent: name }), el('td', { innerHTML: dayAndTime(esc(says(`pp-${k}`))) }), el('td', { innerHTML: dayAndTime(esc(says(`pn-${k}`))) })));
  const off = says('pp-off');
  const bad = !!readout('pp-off').bad?.(x);
  return el('div', { className: 'pass-now' },
    el('table', { className: 'pl-table' }, el('thead', {}, head), el('tbody', {}, ...rows)),
    el('div', { className: `pass-off${bad ? ' off' : ''}`, textContent: off.replace(/^./, (c) => c.toUpperCase()) }));
}

/** What to say where there is no flight as planned to compare with. */
export function whyNone(s: AppState): string {
  switch (s.plannedState) {
    case 'flying': return 'Working out the flight as planned…';
    case 'lost': return 'What this flight was planned to do can’t be worked out any more: its burns have been changed or added to since it was planned. You can keep the flight as it stands now, and compare with that from here on.';
    case 'failed': return 'The flight as planned could not be flown.';
    default: return 'No flight is kept to compare with. Using a flyby chain keeps one; or keep the plan as it stands.';
  }
}

/**
 * With the next pass as high as planned but leaving for elsewhere: that it is this pass that needs correcting. With it on plan
 * and later ones not: why, and what to do about it. The burns after a corrected pass were worked out for
 * the flight as planned, and what a correction leaves over grows at every flyby.
 */
export function restText(pairs: readonly PassPair[], now: number): string | null {
  const ahead = pairs.filter((p) => p.planned.t > now);
  if (ahead[0]?.off?.astray) {
    const here = bodyName(ahead[0].planned.body);
    return `${here} is passed at the planned height, but the ship goes elsewhere from there (${offText(ahead[0])}). Correct for ${here} again before looking at what comes after it.`;
  }
  const later = ahead.find((p) => !p.off?.onPlan);
  if (!later || later === ahead[0]) return null;
  const before = bodyName(ahead[ahead.indexOf(later) - 1].planned.body), body = bodyName(later.planned.body);
  return `The burns after ${before} were worked out for the flight as planned, so what comes after it is off for now. Fly past ${before} first, then correct for ${body}: that aims the next burn again.`;
}

export class PlannedPasses {
  readonly root: HTMLDetailsElement;
  private readonly body = el('div');
  private made: readonly unknown[] = [];

  /** `pick`: correct for this pass. */
  constructor(private readonly store: Store<AppState>, private readonly editor: Editor, private readonly pick: (i: number) => void) {
    this.root = keptFold('course-planned', 'The flight as planned', false, this.body);
    this.root.classList.add('pl-planned');
  }

  update(): void {
    const s = this.store.get();
    const pairs = passPairs(s);
    const now = nowT(s), next = pairs.findIndex((p) => p.planned.t > now);
    const key = [pairs, s.tour, s.plannedState, s.profile, s.plan, next, s.fmt, passShown(s)];
    if (key.length === this.made.length && key.every((v, i) => v === this.made[i])) return;
    this.made = key;
    const off = pairs.filter((p) => p.planned.t > now && !p.off?.onPlan).length, ahead = pairs.filter((p) => p.planned.t > now).length;
    foldNote(this.root, !s.planned ? (s.plannedState === 'flying' ? 'working it out' : 'none kept') : !ahead ? `${pairs.length} passes, all flown` : `${ahead} ${ahead === 1 ? 'pass' : 'passes'} ahead, ${off ? `${off} off plan` : 'all on plan'}`);
    const rows = pairs.map((p, i) => {
      const past = p.planned.t <= now;
      const go = button(bodyName(p.planned.body), () => this.pick(i), 'small');
      go.disabled = past;
      go.title = past ? 'Flown' : 'Correct for this pass';
      return el('tr', { className: past ? 'past' : '' }, el('td', {}, go), el('td', { innerHTML: dayAndTime(esc(`${passHeight(p.planned)}, ${passTime(p.planned.t)}`)) }), el('td', { textContent: `${p.off?.onPlan || past || !p.now ? '' : `${passHeight(p.now)}, `}${offText(p)}${byChance(s.tour, p.planned) ? ' · by chance, not in the tour' : ''}` }));
    });
    const kids: HTMLElement[] = [];
    const table = (of: HTMLElement[]) => el('table', { className: 'pl-table' }, el('thead', {}, el('tr', {}, el('th', { textContent: 'Pass' }), el('th', { textContent: 'Planned' }), el('th', { textContent: 'Now' }))), el('tbody', {}, ...of));
    const flown = rows.filter((r) => r.classList.contains('past')), toCome = rows.filter((r) => !r.classList.contains('past'));
    if (flown.length) kids.push(keptFold('course-flown', `${flown.length} flown`, false, el('div', { className: 'pl-planlist' }, table(flown))));
    if (toCome.length) kids.push(el('div', { className: 'pl-planlist' }, table(toCome)));
    if (!rows.length) kids.push(el('div', { className: 'hint', textContent: s.planned ? 'The flight as planned passes no body.' : whyNone(s) }));
    const rest = restText(pairs, now);
    if (rest) kids.push(el('div', { className: 'hint pl-rest', textContent: rest }));
    const keep = button('Keep this plan as the one to compare with', () => void this.keep(), 'small pl-keep');
    keep.title = 'From here on the flight is held against the plan as it stands now, its burns ahead exactly as commanded';
    keep.disabled = isHistorical(s.missionId) || !s.plan.burns.length;
    const acts = [keep];
    if (s.profile && s.profile !== 'none') acts.push(button('Forget it', () => this.editor.setProfile('none'), 'small pl-forget'));
    kids.push(el('div', { className: 'pl-row' }, ...acts));
    this.body.replaceChildren(...kids);
  }

  private async keep(): Promise<void> {
    const s = this.store.get();
    if (s.planned && burnsIgnited(s.plan) && !(await ask({ title: 'Keep a new flight to compare with?', text: 'The flight as it was planned before is replaced by the flight as it is expected now.', action: 'Replace it' }))) return;
    this.editor.setProfile(asPlanned(this.store.get()));
  }
}

/** The plan as it stands, to be kept: before its first burn as commanded; under way with what is known of the burns flown. */
export function asPlanned(s: AppState): Exclude<Profile, 'none' | null> {
  const k = burnsIgnited(s.plan);
  return k ? asItStands(s.plan, planningLevels(s.plan, bestEstimate(s)) ?? s.plan.burns.slice(0, k).map(() => -1)) : commanded(s.plan);
}
