/**
 * The planner's "Correct course" tab (issue #207): the next trajectory correction, planned from what is known of the
 * flight now (planner-core.ts `correction`). It answers the questions a player decides by: how far off the pass may be
 * without it and with it, what of that is tracking and what the correction's own error, what it costs, and what waiting
 * would do to both. Nothing changes in the plan until "Add this correction".
 */
import { lowPassHtml, lowPassText } from './low-pass';
import { aimsAhead, suggestedAltitude, withAim, type Aim } from './aims';
import { bestEstimate } from './ahead';
import { dayAndTime, el, esc, fillBodySelect } from './dom';
import type { Editor } from './editor';
import { burnsIgnited, flightOver, nowMet, nowT } from './flight';
import { fmtDv } from './numfmt';
import type { MissionPlan, MissionDefinition } from './mission-layer';
import { isHistorical, missionById } from './missions';
import { byChance } from './kept-tour';
import { samePass } from './pass-scale';
import { BODIES } from './physics';
import { button, field2, fold, FlybyDistance, pane, PassSidePicker, Stale } from './planner-widgets';
import { PlannedPasses, passTable, whyNone } from './profile-ui';
import { passFor } from './profile';
import { passPairs } from './profile-view';
import type { CorrectionOption, FromPlanner, ToPlanner } from './protocol';
import type { AppState, Store } from './store';
import { fmtTime, plannerDate } from './timefmt';
import { roughDistance, trackingText } from './tracking-view';
import { fromSurface } from './units';
import { stagePlan } from './vehicle';

const DAY = 86400;
const plannedOf = (s: AppState) => passPairs(s).map((x) => x.planned);
export type CorrectionResult = Extract<FromPlanner, { type: 'correction' }>;
type Job<T extends ToPlanner['type']> = Omit<Extract<ToPlanner, { type: T }>, 'id'>;

export interface CourseHost {
  run(job: Job<'correction'>, ta: number, tb: number): Promise<FromPlanner | null>;
  within(plan: MissionPlan): MissionPlan;
  refusal(plan: MissionPlan): string | null;
  close(): void;
  /** Have the map show a burn just put in the plan. */
  showBurn(i: number): void;
}

const bodyName = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

/** Mission time from now in words: "now", "in 6 h", "in 12 d". */
export function waitText(s: number): string {
  if (s < 2700) return 'as soon as possible';
  if (s < 2 * DAY) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / DAY)} d`;
}

const small = (dv: number) => `${dv.toFixed(dv < 10 ? 2 : 1)} m/s`;

/** What the numbers come to, in a sentence or two (esc'd text). */
export function verdictText(r: Pick<CorrectionResult, 'verdict' | 'dv' | 'precision' | 'before' | 'after' | 'options' | 'at'>, body: string): { text: string; worth: boolean } {
  const { before: b, after: a } = r;
  const off = b ? roughDistance(b.off) : '';
  // The later time with the lowest bill, as a hint for how long to wait.
  const wait = r.options.filter((o) => o.at > r.at + 600);
  switch (r.verdict) {
    case 'fine':
      return { worth: false, text: 'No correction needed: as far as anyone can tell, the pass is on target.' };
    case 'small':
      return { worth: false, text: `Not worth a burn now: it would take ${small(r.dv)}, and the engine is only accurate to about ±${small(2 * r.precision)}. ${wait.length ? 'The later you correct, the more it takes, so wait until it is a burn the engine can do.' : `The pass stays within ${off} of the altitude you asked for.`}` };
    case 'wait':
      return { worth: false, text: `Not worth it yet: the pass may be ${off} off now, and still ${a ? roughDistance(a.within) : '?'} off after this burn, because ${a && a.own > a.tracking ? 'the burn’s own error is as large as the miss' : 'tracking does not know the flight well enough'}. ${a && a.own > a.tracking ? 'A later burn has less time to drift off.' : 'Let time pass first, then look again.'}` };
    default:
      return { worth: true, text: `Worth it: the pass at ${bodyName(body)} may be ${off} off now, and within about ${a ? roughDistance(a.within) : '?'} after this burn.` };
  }
}

export class CoursePane {
  readonly root: HTMLElement;
  private readonly state = el('div', { className: 'pl-note pl-coursestate' });
  /** What came of adding the correction, under its button. */
  private readonly added = el('div');
  private readonly aimSel = el('select', { className: 'ui-input', title: 'The pass to aim for' });
  private readonly body = el('select', { className: 'ui-input', title: 'Body to pass' });
  private readonly alt = new FlybyDistance(500, () => this.body.value);
  private readonly side = new PassSidePicker();
  /** The remembered pass chosen is too low: a plan saved before the limits were what they are may have one. */
  private readonly low = el('div', { className: 'pl-warn pl-lowpass', role: 'status', hidden: true });
  private readonly other = el('div', { className: 'pl-pair' });
  private readonly when = el('select', { className: 'ui-input', title: 'When to burn' });
  private readonly burnSel = el('select', { className: 'ui-input', title: 'New burn, or a planned one to aim again' });
  private readonly go: HTMLButtonElement;
  private readonly out = el('div', { className: 'pl-result pl-courseresult' });
  private readonly stale = new Stale(this.out);
  /** When the result was worked out (mission time, s), and whether it says that time has passed since. */
  private workedOut: number | null = null;
  private aims: Aim[] = [];
  /** An aim handed over by another tab, not remembered yet. */
  private extra: Aim | null = null;
  /** A time picked in the table of later times (mission times, s: the burn's middle and its ignition). */
  private picked: { at: number; start: number } | null = null;
  private busy = false;
  /** The flight as planned (profile-ui.ts): the pass aimed for, planned and expected now; and all of them. */
  private readonly planned = el('div', { className: 'pl-pass' });
  private readonly passes: PlannedPasses;
  /** Whether the player chose the pass themself since the pane opened (else the next remembered one is offered). */
  private aimTouched = false;

  constructor(private readonly store: Store<AppState>, private readonly editor: Editor, private readonly host: CourseHost) {
    fillBodySelect(this.body, (i) => BODIES[i].id);
    this.other.append(field2('Body', this.body), this.alt.root, field2('Pass side', this.side.select), this.side.angleField, this.alt.low);
    this.go = button('Work out a correction', () => void this.solve(), 'primary pl-coursego');
    this.passes = new PlannedPasses(store, editor, (i) => this.aimAtPass(i));
    this.root = pane('pl-course', [
      this.state,
      field2('Aim for', this.aimSel), this.low, this.other, this.planned,
      el('div', { className: 'pl-pair' }, field2('When', this.when), field2('Burn', this.burnSel)),
      this.out,
      this.passes.root,
      fold('How this works', el('div', { className: 'hint', textContent: 'No burn goes exactly as planned, and how it went is only found out by tracking the craft as time passes. Here you plan one correction at a time, from what is known now. Early is cheap but inaccurate; late is accurate but dear.' })),
    ], [this.go]);
    this.aimSel.onchange = () => { this.aimTouched = true; this.syncAim(); this.store.set({ selectedPass: this.passAimed(this.store.get()) }); };
    this.burnSel.onchange = () => { this.burnSel.dataset.touched = '1'; };
    this.when.onchange = () => { if (this.when.value !== 'picked') this.picked = null; };
    this.body.addEventListener('change', () => { this.alt.setMeters(suggestedAltitude(this.def(), this.body.value)); });
  }

  private def(): MissionDefinition | null {
    return missionById(this.store.get().missionId)?.def ?? null;
  }

  /** Aim for a pass another tab names (its time may not be known). */
  aimAt(a: { body: string; altitude: number; theta: number | null; t: number }): void {
    this.extra = a;
    this.picked = null;
    this.aimTouched = false;
    this.stale.clear();
    this.refresh();
  }

  /** Aim for a pass of the flight as planned, by its number: at what was aimed for there, if that is noted, else at where it was planned to go by. */
  aimAtPass(i: number): void {
    const s = this.store.get(), p = passPairs(s)[i]?.planned;
    if (!p) return;
    this.store.set({ selectedPass: i });
    const noted = s.aims.find((a) => passFor(plannedOf(s), a) === i);
    this.aimAt(noted ?? { body: p.body, altitude: Math.max(0, p.altitude), theta: p.theta, t: p.t });
  }

  /** The aims ahead, and the flight as planned's passes that no aim is noted for: one entry a pass. */
  private fromPlan(s: AppState): Aim[] {
    const aims = aimsAhead(s.aims, nowT(s));
    const all = plannedOf(s), noted = new Set(s.aims.map((a) => passFor(all, a)));
    const more = all.filter((p, i) => p.t > nowT(s) && !p.impact && !noted.has(i) && !byChance(s.tour, p));
    return [...aims, ...more.map((p) => ({ body: p.body, altitude: p.altitude, theta: p.theta, t: p.t }))].sort((a, b) => a.t - b.t);
  }

  /** The planned pass aimed for: its number, or null. */
  private passAimed(s: AppState): number | null {
    const a = this.aimSel.value === 'other' ? undefined : this.aims[Number(this.aimSel.value)];
    if (!a) return null;
    return passFor(plannedOf(s), a, nowT(s));
  }

  /** The pass aimed for, planned and now, and the list of all. */
  private showPlanned(): void {
    const s = this.store.get();
    const t = passTable(s, this.passAimed(s));
    this.planned.replaceChildren(...(t ? [t] : s.plannedState === 'lost' || s.plannedState === 'flying' ? [el('div', { className: 'hint', textContent: whyNone(s) })] : []));
    this.passes.update();
  }

  /** Opened afresh: what was worked out last time is out of date. */
  reset(_node: number | null = null): void {
    void _node;
    this.extra = null;
    this.picked = null;
    this.aimTouched = false;
    delete this.burnSel.dataset.touched;
    if (!this.busy) this.stale.clear();
    this.refresh();
  }

  show(): void { this.refresh(); }

  /** `shown`: the pane is on screen, so its choices must be current too. */
  changed(s: AppState, p: AppState, shown: boolean): void {
    this.stale.check(s.plan, this.workedOut !== null && nowMet(s) - this.workedOut > 600 ? 'Time has passed since: tracking may know more now.' : '');
    if (!shown) return;
    // "At the time cursor" follows it; while playing it is left alone (the list would be rebuilt every frame).
    if (s.paused && (s.t !== p.t || !p.paused)) return this.refresh();
    if (s.planned !== p.planned || s.plannedState !== p.plannedState || s.profile !== p.profile || s.fmt !== p.fmt || s.plan !== p.plan || s.aims !== p.aims || s.missionId !== p.missionId || s.replay !== p.replay || s.spread !== p.spread) this.refresh();
  }

  /** The passes to offer: the remembered ones ahead, else what the mission asks for, if the flight gets near it. */
  private candidates(s: AppState): Aim[] {
    const ahead = this.fromPlan(s), x = this.extra;
    if (x) return [x, ...ahead.filter((a) => a.body !== x.body || Math.abs(a.t - x.t) > samePass(x.body))];
    if (ahead.length) return ahead;
    const def = this.def();
    const ids = [...new Set((def?.objectives ?? []).flatMap((o) => (o.kind === 'sequence' ? o.steps : [o])).flatMap((o) => ('body' in o && o.body !== 'earth' && o.kind !== 'escape' ? [o.body] : [])))];
    return ids.flatMap((id) => {
      const e = bestEstimate(s)?.result.events.find((x) => x.body === id && x.t > nowT(s) && (x.kind === 'periapsis' || x.kind === 'impact'));
      return e ? [{ body: id, altitude: suggestedAltitude(def, id), theta: null, t: e.t }] : [];
    });
  }

  private refresh(): void {
    const s = this.store.get();
    const k = burnsIgnited(s.plan);
    const track = trackingText(s);
    this.state.textContent = isHistorical(s.missionId) ? 'A historical mission is a finished flight: there is nothing to correct.'
      : flightOver(s, bestEstimate(s)) ? 'The whole flight has been flown. Rewind to fly part of it again.'
      : k === 0 ? 'No burn has fired yet, so there is nothing to correct. Play to the first burn and fire it, then come back when tracking has found out how it went.'
      : track ? `${track}. Wait for a better picture, or correct now.` : 'How the burns went is fully known: waiting tells you nothing more.';
    const keep = this.aimTouched ? this.aimSel.value : '';
    this.aims = this.candidates(s);
    this.aimSel.replaceChildren(
      ...this.aims.map((a, i) => el('option', { value: `${i}`, textContent: `${bodyName(a.body)}, ${fromSurface(a.altitude, a.body)}${Number.isFinite(a.t) ? `, ${plannerDate(a.t, false)}` : ''}` })),
      el('option', { value: 'other', textContent: 'Another pass…' }));
    this.aimSel.value = [...this.aimSel.options].some((o) => o.value === keep) && keep ? keep : this.aimSel.options[0].value;
    this.syncAim(false);
    const now = nowMet(s);
    const cur = s.t - s.plan.epoch;
    const w = this.when.value;
    this.when.replaceChildren(
      el('option', { value: 'soon', textContent: 'As soon as possible' }),
      ...(cur > now + 600 ? [el('option', { value: 'cursor', textContent: `At the time cursor (${fmtTime(cur, 0)})` })] : []),
      ...(this.picked !== null && this.picked.at > now ? [el('option', { value: 'picked', textContent: `${waitText(this.picked.start - now).replace(/^./, (c) => c.toUpperCase())} (${fmtTime(this.picked.start, 0)})` })] : []));
    this.when.value = this.picked !== null && this.picked.at > now ? 'picked' : [...this.when.options].some((o) => o.value === w) ? w : 'soon';
    const b = this.burnSel.value;
    const next = s.plan.burns[k];
    const tAim = this.aims[Number(this.aimSel.value)]?.t ?? Infinity;
    // The planned burn before the pass, if any, is the one to aim again.
    const replaceable = next && !(s.plan.epoch + next.start > tAim - 6 * 3600) && k > 0;
    this.burnSel.replaceChildren(
      ...(replaceable ? [el('option', { value: String(k), textContent: `Aim planned burn #${k + 1} again` })] : []),
      el('option', { value: 'new', textContent: 'A new burn' }));
    if ([...this.burnSel.options].some((o) => o.value === b)) this.burnSel.value = b === 'new' && replaceable && this.burnSel.options.length === 2 && !this.burnTouched ? String(k) : b;
    this.go.disabled = this.busy || isHistorical(s.missionId) || k === 0 || flightOver(s, bestEstimate(s));
  }

  /** Whether the player chose the burn themself since the pane opened. */
  private get burnTouched(): boolean { return this.burnSel.dataset.touched === '1'; }

  private syncAim(fill = true): void {
    const other = this.aimSel.value === 'other';
    this.other.style.display = other ? '' : 'none';
    const a = other ? undefined : this.aims[Number(this.aimSel.value)];
    const text = a ? lowPassText(a.body, a.altitude) : null;
    this.low.hidden = !text;
    this.low.textContent = text ?? '';
    this.showPlanned();
    if (other && fill) this.alt.setMeters(suggestedAltitude(this.def(), this.body.value));
  }

  private target(): { body: string; altitude: number; theta: number | null; tArr: number | null } | null {
    const a = this.aims[Number(this.aimSel.value)];
    if (this.aimSel.value !== 'other' && a) return { body: a.body, altitude: a.altitude, theta: a.theta, tArr: Number.isFinite(a.t) ? a.t : null };
    const altitude = this.alt.metersAlt(), theta = this.side.theta();
    if (!Number.isFinite(altitude) || altitude < 0 || (theta !== null && !Number.isFinite(theta))) return null;
    return { body: this.body.value, altitude, theta, tArr: null };
  }

  async solve(): Promise<void> {
    const s = this.store.get();
    const target = this.target();
    if (!target) {
      this.out.innerHTML = '<div class="pl-fail">Give an altitude above the surface and, for Angle, a side angle in degrees.</div>';
      return;
    }
    const plan = s.plan, now = nowMet(s);
    const tEnc = target.tArr;
    const nextStop = tEnc === null ? null : aimsAhead(s.aims, tEnc + DAY)[0]?.t ?? null;
    const at = this.when.value === 'cursor' ? s.t - plan.epoch : this.when.value === 'picked' ? this.picked?.at ?? null : null;
    const replace = this.burnSel.value === 'new' ? null : Number(this.burnSel.value);
    this.busy = true;
    this.go.disabled = true;
    this.workedOut = null;
    this.stale.clear();
    this.out.innerHTML = '<div class="hint">Working it out…</div>';
    delete this.out.dataset.verdict;
    delete this.out.dataset.dv;
    delete this.out.dataset.within;
    const end = Math.max(plan.epoch + plan.duration, (tEnc ?? 0) + 60 * DAY);
    const r = await this.host.run({ type: 'correction', plan, missionId: s.missionId, now, target, at, replace: replace !== null && Number.isInteger(replace) ? replace : null, nextStop }, plan.epoch, end).catch((e: Error) => e);
    this.busy = false;
    this.refresh();
    if (r instanceof Error) { this.out.innerHTML = `<div class="pl-fail">${esc(r.message)}</div>`; return; }
    if (r === null || r.type !== 'correction') { this.out.replaceChildren(); return; }
    this.result(r, target, plan, now);
  }

  private result(r: CorrectionResult, target: { body: string; altitude: number; theta: number | null }, from: MissionPlan, now: number): void {
    const out = this.out;
    out.dataset.verdict = r.verdict ?? '';
    out.dataset.dv = String(r.dv);
    out.dataset.within = String(r.after?.within ?? NaN);
    this.workedOut = now;
    this.stale.of(from, -1, () => void this.solve());
    if (!r.ok || !r.before || !r.after) {
      out.innerHTML = `<div class="pl-fail">${esc(r.message)}</div>`;
      return;
    }
    const { before: b, after: a } = r;
    const v = verdictText(r, target.body);
    const hit = (h: number) => (h >= 0.01 ? ` <span class="bad">(${h > 0.99 ? 'hits it' : `${Math.round(100 * h)}% chance to hit it`})</span>` : '');
    const row = (k: string, val: string, tip = '') => `<div class="kv"${tip ? ` title="${esc(tip)}"` : ''}><span>${k}</span><b>${val}</b></div>`;
    const tip = 'In 19 of 20 flights the pass ends up within this of the altitude given.';
    out.innerHTML = lowPassHtml(target.body, target.altitude) +
      `<div class="${v.worth ? 'pl-ok' : 'pl-warn'}" role="status">${esc(v.text)}</div>` +
      row('Pass without it', `${esc(fromSurface(b.altitude, target.body))} ±${roughDistance(b.within)}${hit(b.hit)}`, tip) +
      (r.verdict === 'fine' ? '' : row('Pass with it', `${esc(fromSurface(a.altitude, target.body))} ±${roughDistance(a.within)}${hit(a.hit)}`, tip) +
      row('… from what tracking doesn’t know yet', `±${roughDistance(a.tracking)}`) +
      row('… from the burn’s own error', `±${roughDistance(a.own)}`) +
      (a.again < 0.8 * a.within ? row('If you work it out again just before it fires', `±${roughDistance(a.again)}`, 'By then tracking will know more. The burn itself stays as it was worked out now.') : '') +
      row('The burn', `${small(r.dv)} ${esc(waitText(r.start - now))}, ${dayAndTime(esc(fmtTime(r.start, 0)))}`) +
      (b.later !== null && a.later !== null ? row('To make up after the pass', `${small(b.later)} without it, ${small(a.later)} with it`, 'A pass that is off sends the craft off course toward the next stop. This is what it typically costs to put that right.') : '') +
      this.budget(from, r.dv));
    if (r.plan) {
      const add = button(v.worth ? 'Add this correction' : 'Add it anyway', () => this.add(r, target, from), v.worth ? 'primary pl-courseadd' : 'pl-courseadd');
      out.append(el('div', { className: 'pl-row' }, add), this.added);
      this.added.replaceChildren();
    }
    if (r.options.length > 1 && r.verdict !== 'fine') out.append(this.waiting(r.options, now));
    out.append(fold(`Details (${(r.ms / 1000).toFixed(1)} s)`, el('pre', { textContent: r.log.join('\n') })));
    this.changed(this.store.get(), this.store.get(), false);
    out.scrollIntoView({ block: 'nearest' });
  }

  /** What the correction leaves in the tanks, and of the mission's limit. */
  private budget(plan: MissionPlan, dv: number): string {
    const s = this.store.get();
    const est = bestEstimate(s);
    const rows = stagePlan(plan, est?.result.ascent ?? null);
    const sc = rows[rows.length - 1];
    const tank = sc ? `${fmtDv(Math.max(0, sc.dvLeft - dv))} left in the spacecraft` : '';
    const lim = this.def()?.objectives.find((o) => o.kind === 'max-delta-v');
    const total = est?.result.totalDeltaV;
    const limit = lim && lim.kind === 'max-delta-v' && total !== undefined ? `, ${total + dv <= lim.max ? `${fmtDv(lim.max - total - dv)} under` : `<span class="bad">${fmtDv(total + dv - lim.max)} over</span>`} the mission’s limit` : '';
    return tank ? `<div class="kv"><span>After it</span><b>${tank}${limit}</b></div>` : '';
  }

  private waiting(options: readonly CorrectionOption[], now: number): HTMLElement {
    const later = options.some((o) => o.later !== null);
    const table = el('table', { className: 'pl-table pl-waiting' });
    table.innerHTML = `<thead><tr><th>Correct</th><th>Δv</th><th title="In 19 of 20 flights the pass is within this of the altitude asked">Miss after it</th>${later ? '<th title="What the miss typically costs to make up on the way to the next stop">After the pass</th>' : ''}<th></th></tr></thead>`;
    const body = el('tbody');
    for (const o of options) {
      const pick = button('Plan it then', () => { this.picked = o; this.refresh(); void this.solve(); }, 'small');
      pick.setAttribute('aria-label', `Work out a correction ${waitText(o.start - now)}`);
      const tr = el('tr');
      tr.innerHTML = `<td title="${esc(fmtTime(o.start, 0))}">${esc(waitText(o.start - now))}</td><td>${small(o.dv)}</td><td>±${roughDistance(o.within)}</td>${later ? `<td>${o.later === null ? '' : small(o.later)}</td>` : ''}`;
      tr.append(el('td', {}, pick));
      body.append(tr);
    }
    table.append(body);
    return el('div', {}, el('h4', { textContent: 'What waiting would do' }), table,
      el('div', { className: 'hint', textContent: 'Estimates, for a correction worked out at that time. To wait, play on and work it out again then: tracking will know more.' }));
  }

  private add(r: CorrectionResult, target: { body: string; altitude: number; theta: number | null }, from: MissionPlan): void {
    const s = this.store.get();
    const say = (cls: string, text: string) => this.added.append(el('div', { className: cls, textContent: text, role: 'status' }));
    // (The clock may have moved on and a burn may have fired: the numbers are for another flight then.)
    if (s.plan !== from) { say('pl-fail', 'The plan has changed since this was worked out. Work it out again.'); return; }
    const plan = this.host.within(r.plan!);
    const why = this.host.refusal(plan);
    if (why) { say('pl-fail', `It was not added: the plan would not be valid (${why}).`); return; }
    this.extra = null;
    this.editor.replacePlan(plan, r.index, withAim(s.aims, { body: target.body, altitude: target.altitude, theta: target.theta, t: r.tEnc }));
    this.workedOut = null;
    this.stale.of(this.store.get().plan);
    this.host.showBurn(r.index);
    for (const b of this.out.querySelectorAll<HTMLButtonElement>('.pl-courseadd, .pl-waiting button')) b.disabled = true;
    say('pl-ok', `Added as burn #${r.index + 1}${r.separation !== null ? ', with a separation before it so the spacecraft’s own engine fires it' : ''}. Play on to fly it. If you planned it well ahead, work it out again shortly before it fires.`);
    const fly = button('Close the planner', () => this.host.close());
    this.added.append(el('div', { className: 'pl-row' }, fly));
  }
}
