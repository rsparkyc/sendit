/**
 * Flight-plan editor panels (plain DOM; see dom.ts for why no UI library).
 *
 *  - MissionPanel: mission picker, objectives with live status, score.
 *  - StartPanel: launch (site, liftoff, azimuth with live inclination and the
 *    range-safety corridor, parking altitude) or a free start in an orbit
 *    about any body; flight duration.
 *  - CraftPanel: wet and dry mass, engines, presets.
 *  - NodesPanel: maneuver nodes (one line each, disabled ones too) and the selected one's exact values.
 *  - EventsPanel: events from the replay; selecting one moves the time cursor.
 *  - ResultsPanel: outcome, delta-v budget, per-burn breakdown, share link, digest.
 *
 * Each panel builds its DOM once and updates it from the store.
 */
import { stopName, stopOfBurn, tourLine } from './kept-tour';
import { bestEstimate, spreadOf } from './ahead';
import { KNOWN, allKnown, openShare } from './tracking';
import { SPREAD_HINT, TRACKING_HINT, spreadText } from './tracking-view';
import { burnsDone, burnsIgnited, earliestIgnition, flightOver, nowMet, progressKey, verdict } from './flight';
import { ask, showShareLink } from './ask-dialog';
import { checkbox, el, esc, fact, fillBodySelect, formatMet, parseDuration, section, setSummary, setText, setValue } from './dom';
import { burnCount, separationCount } from './burn-countdown';
import { setTimeEl, tickCounts, timeEl, timeHtml, hydrateTimes } from './time-el';
import { fmtTime, otherTime, parseTime, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import { GROUND_UNKNOWN, tidy, type Editor } from './editor';
import { canStandOn, type NodeFrame, type OverGround, type Stop } from './ground';
import { keptFold } from './folds';
import { foldNote } from './planner-widgets';
import { StepChoice, Tuner } from './tuner';
import { TimeField } from './time-field';
import { aboveZero, NumberField, type Way } from './number-field';
import { wrapDegrees } from './number-parts';
import type { Limits } from './step';
import { parseDecimal } from './decimal';
import { tooShort, objectiveBodies, finalOrbit, heldSoFar, inclinationAt } from './status';
import { doneKey, doneNow } from './objective-done';
import { deltaVText, heldLine, standOf, timeLine } from './goal-text';
import { lineNodes, markElement, marksNote, objectiveMark, partRows } from './objective-mark';
import { orbitParts, type OrbitPart } from './orbit-parts';
import { GIZMO, stageChip, stageStyle } from './palette';
import { bandFromCenter, bodyRadius, convertText, distanceMode, fromCenter, fromSurface, onDistanceMode } from './units';
import { eventLabel, EventLister, type ListedEvent, type ListOptions } from './events-view';
import { Paced } from './paced';
import { groupCrossings, type PlaneCrossing } from './plane-nodes';
import { formatDistance, formatSpeed } from './format';
import { fmtAngle, fmtDv, fmtDvFine, fmtMass, tidyDetail, siteName } from './numfmt';
import {
  LAUNCH_SITES, LIMITS, PHYSICS_MODEL, PAR_SCORE, allowedSites, briefingText, missionForSite, siteOption, azimuthAllowed, azimuthForInclination, findSite, groundRelativeAzimuthDeg, launchPlane, launchSite, planErrors, errorCount, simulationStartOffset, snapSeparationTime,
  type BriefingDistance, type Evaluation, type HistoricalMission, type MissionDefinition, type MissionPlan, type Objective, type ObjectiveResult, type PlanFrame,
} from './mission-layer';

/** The mission as flown from the plan's launch site (that site's limits); unchanged for a free start. */
export function defForPlan(def: MissionDefinition, plan: MissionPlan): MissionDefinition {
  return plan.start.kind === 'launch' ? missionForSite(def, plan.start.site) : def;
}

/** "Ref 3,167 m/s, 2.9 d · limits 3,500 m/s, 7.0 d" for an offered site, or the reason it is not offered. */
export function siteSummary(def: MissionDefinition, site: string): string | null {
  const o = siteOption(def, site);
  if (!o) return null;
  if (!o.offered) return `Not offered: ${o.reason}`;
  const d = (x: number) => (x >= DAY ? `${(x / DAY).toFixed(1)} d` : `${(x / 3600).toFixed(1)} h`);
  // Limits are whole m/s (rounded up to 10 m/s): no false decimal.
  return `Reference ${fmtDv(o.deltaV)}, ${d(o.time)} · limits ${fmtDv(o.maxDeltaV)}, ${d(o.maxTime)}`;
}
import { conformance, craftPerformance, launchOf, LISTED, missionById, MISSIONS, SPACECRAFT_PRESETS, type MissionEntry } from './missions';
import { budget, dvMagnitude, elementsFromState, orbitOf, unbound, nodesOf, nodePrecision, parkedIgnition, propellantLeft, separationOffer, separationRefusal, separationsOf, stageAt, stateFromElements, type OrbitElements, type Vec3 } from './nodes';
import { stageRows } from './vehicle';
import { spacecraftLeft } from './readouts';
import type { AimTool } from './aim-tool';
import { burnLabel, NAME_MAX } from './node-names';
import { engineFields, LaunchFeedback } from './vehicle-ui';
import { clampAzimuth, corridorLabel } from './launch-limits';
import { BODIES, bodyIndex } from './physics';
import type { AppState, ReplayView, Store } from './store';
import { DAY, formatCalendar, tdbToUtc, utcMsToTdb } from './time';

/** Controls for what is in the past: shown, but out of reach. */
function lock(on: boolean, ...els: HTMLElement[]): void {
  for (const x of els) {
    x.inert = on;
    x.classList.toggle('flown-lock', on);
  }
}
const BEGUN_LOCK = 'Locked: the flight has begun. Rewind to its start to change this.';

export interface UiContext {
  store: Store<AppState>;
  editor: Editor;
  soi: ReadonlyMap<string, number>;
  /** Body whose sphere of influence holds the craft at mission time t (s after epoch), by id. */
  dominantBody(t: number): string;
  /** The frame a node added by hand at mission time t starts in: the one in view. */
  frameForNewNode(t: number): NodeFrame;
  focusBody(id: string): void;
  /** Share URL for the current plan, or null if the plan is invalid. */
  shareUrl(): string | null;
  /** How the craft moves over the ground node i is given relative to, at the burn's cutoff in the flight shown; null when not known. */
  overGroundAfter(i: number): OverGround | null;
  /** The burn that would stop it there (ground.ts). */
  stopOverGround(i: number): Stop;
  /** Open the planner overlay on a tab (optionally with a burn preselected). */
  openPlanner?(tab: 'transfer' | 'chain' | 'course', node?: number): void;
}

export function bodyName(id: string): string {
  const i = bodyIndex(id);
  return i >= 0 ? BODIES[i].name : id;
}

const fmtKg = fmtMass;

function row(label: string, ...children: (Node | string)[]): HTMLElement {
  return el('label', { className: 'frow' }, el('span', { textContent: label }), el('div', { className: 'fctl' }, ...children));
}

// ---------------------------------------------------------------------------

export class MissionPanel {
  /** For the window's title bar. */
  readonly resetBtn = el('button', { className: 'ui-btn small', type: 'button', textContent: 'Reset plan', title: 'Default launch and spacecraft, no burns, not yet flown' });
  readonly root: HTMLElement;
  private readonly sel = el('select', { title: 'Mission', className: 'mission-select' });
  private readonly variant = el('select', { title: 'Variant of this mission: each has its own limits, par and leaderboard', className: 'variant-select', ariaLabel: 'Variant' });
  private readonly blurb = el('div', { className: 'blurb' });
  private readonly objectives = el('ul', { className: 'objectives' });
  private readonly score = el('div', { className: 'score' });
  private readonly notice = el('div', { className: 'notice' });
  private readonly rules = el('div', { className: 'error' });
  private readonly par = el('div', { className: 'hint' });
  private readonly scoring = keptFold('mission-scoring', 'Scoring', false, this.par);

  /** `submit`: the leaderboard's submit button, shown under the score when the flight can be submitted (leaderboard-ui.ts). */
  constructor(private readonly ctx: UiContext, submit: HTMLElement) {
    // Grouped by chapter, in campaign order (a progression). One entry per mission, whatever its variants.
    const groups = new Map<string, HTMLElement>();
    for (const m of LISTED) {
      let group = groups.get(m.chapter);
      if (!group) {
        group = el('optgroup', { label: m.chapter });
        groups.set(m.chapter, group);
        this.sel.append(group);
      }
      group.append(el('option', { value: m.id, textContent: m.title }));
    }
    const choose = async (sel: HTMLSelectElement, current: (m: MissionEntry) => string) => {
      const wanted = sel.value;
      const now = missionById(ctx.store.get().missionId) ?? MISSIONS[0];
      if (ctx.store.get().plan.burns.length > 0 && !now.historical) {
        sel.value = current(now); // the mission still flown, while the question is open and after a no
        if (!(await ask({ title: `Start “${missionById(wanted)?.title ?? wanted}” with a fresh plan?`, text: 'The current plan stays in its share link only.', action: 'Start mission', opener: sel }))) return;
        sel.value = wanted; // render() leaves a focused control alone
      }
      ctx.editor.selectMission(wanted);
    };
    this.sel.onchange = () => void choose(this.sel, (m) => m.mission);
    this.variant.onchange = () => void choose(this.variant, (m) => m.id);
    this.resetBtn.onclick = async () => {
      if (await ask({ title: 'Discard the current plan?', text: 'The mission starts over. The current plan stays in its share link only.', action: 'Discard plan', opener: this.resetBtn })) ctx.editor.selectMission(ctx.store.get().missionId);
    };
    this.root = section('Mission', 'mission', this.notice, this.sel, this.variant, this.objectives, this.rules, this.score, submit, keptFold('mission-briefing', 'Briefing', true, this.blurb), this.scoring);
    ctx.store.subscribe((s, p) => this.render(s, p));
    onDistanceMode(() => this.render(ctx.store.get(), null));
    this.render(ctx.store.get(), null);
  }

  private render(s: AppState, p: AppState | null): void {
    if (!p || s.notice !== p.notice) {
      this.notice.replaceChildren();
      if (s.notice) {
        const adopt = el('button', { className: 'btn small', textContent: 'Adopt for this build' });
        adopt.onclick = () => this.ctx.editor.adoptForThisBuild();
        const dismiss = el('button', { className: 'btn small', textContent: 'Dismiss' });
        dismiss.onclick = () => this.ctx.store.set({ notice: null });
        const mismatch = /physics model/.test(s.notice);
        this.notice.append(el('div', { textContent: s.notice }), el('div', { className: 'row' }, mismatch ? adopt : '', dismiss));
      }
      this.notice.style.display = s.notice ? '' : 'none';
    }
    if (!p || s.missionId !== p.missionId) {
      const m = missionById(s.missionId);
      setValue(this.sel, m?.mission ?? s.missionId);
      const variants = m?.variants ?? [];
      this.variant.style.display = variants.length ? '' : 'none';
      this.variant.replaceChildren(...variants.map((v) => el('option', { value: v.id, textContent: [v.title, ...v.facts].join(' · ') })));
      this.variant.value = s.missionId;
      setText(this.blurb, m?.def ? briefingText(m.def, briefingDistance) : (m?.blurb ?? ''));
      this.scoring.hidden = !m?.def && !m?.historical;
      foldNote(this.scoring, m?.def ? `Par: Δv ${fmtDv(m.def.scoring.deltaVRef)}` : 'Not scored');
    }
    if (!p || s.replay !== p.replay || s.fmt !== p.fmt || s.missionId !== p.missionId || s.plan !== p.plan || progressKey(s) !== progressKey(p) || heldSoFar(s) !== heldSoFar(p) || doneKey(s) !== doneKey(p)) {
      const m = missionById(s.missionId);
      const flight = bestEstimate(s);
      const ev = flight?.evaluation;
      const current = flight?.plan === s.plan;
      const v = flight && verdict(s, flight);
      this.objectives.replaceChildren();
      if (m?.def) {
        const results = ev?.objectives ?? [];
        const done = doneNow(s, flight);
        // Limits as for the plan's launch site: the same ones `evaluate` applies.
        const def = defForPlan(m.def, s.plan);
        for (const o of def.objectives) {
          const r = results.find((x) => x.objective === o) ?? results.find((x) => JSON.stringify(x.objective) === JSON.stringify(o));
          const d = r && done[results.indexOf(r)];
          const mark = objectiveMark(r?.ok, v, d?.all);
          const parts = partsOf(o, r, flight, s);
          const short = !!r && !!flight && tooShort(r, flight.result.outcome);
          const max = m.def.maxDuration;
          let extend: HTMLElement | null = null;
          if (short) {
            const canExtend = max !== undefined && s.plan.duration < max;
            extend = el('div', { className: 'too-short' }, el('span', { textContent: `Flight too short: it ends at ${(s.plan.duration / DAY).toFixed(2)} d while the orbit is still being held.${canExtend ? '' : ' It is already at the mission maximum: reach the orbit earlier.'}` }));
            if (canExtend) {
              const b = el('button', { className: 'btn small', type: 'button', textContent: `Extend to ${(max! / DAY).toFixed(1)} d (max)` });
              b.onclick = () => this.ctx.editor.setDuration(max!);
              extend.append(' ', b);
            }
          }
          this.objectives.append(
            el('li', { className: `obj ${mark.cls}${current ? '' : ' stale'}` },
              markElement(mark),
              el('span', { className: 'otext' }, el('b', { textContent: objectiveHeading(o) }), parts ? partRows(parts, v, d) : el('br'), parts ? '' : r ? el('small', {}, ...detailOf(r, ev!, s, !!d?.all)) : el('small', { className: 'placeholder', textContent: 'computing…' }), extend)));
        }
        const note = marksNote(v);
        if (note) this.objectives.prepend(note);
        if (ev?.success) {
          const k = ev.keys;
          setText(this.score, `${v?.complete ? 'MISSION COMPLETE · score' : 'Projected, if flown as planned: score'} ${(k?.score ?? ev.score).toLocaleString('en-US')} · Δv total ${k ? fmtDvFine(k.deltaV / 10) : fmtDvFine(ev.deltaV)}${ev.ascentDeltaV > 0 ? ` (ascent ${fmtDv(ev.ascentDeltaV)} + flown ${fmtDv(ev.flightDeltaV)})` : ''} · time ${((k?.time ?? ev.missionTime) / DAY).toFixed(2)} d`);
        } else setText(this.score, ev ? (ev.ruleViolations?.length ? 'Not scored: the plan breaks the mission rules' : v?.projected ? 'Projected: objectives not met as planned' : 'Objectives not met') : 'Computing…');
        // A grade for an earlier plan stays up, dimmed, until the new one lands; with none
        // yet (first load, mission switch, reset) a placeholder holds the line's height.
        if (ev && !current) this.score.textContent += ' · updating…';
        this.score.className = `score${v?.complete ? ' success' : ''}${!ev ? ' placeholder' : current ? '' : ' stale'}`;
        const sc = m.def.scoring;
        const siteNote = m.def.launchSites?.length ? ` Par is the same for every site; the Δv and time limits above are for the chosen site${s.plan.start.kind === 'launch' ? ` (${siteName(LAUNCH_SITES.find((x) => x.id === (s.plan.start as { site: string }).site)?.name ?? 'removed')})` : ''}.` : '';
        const vehicleNote = m.def.rules.vehicle ? ' Δv is the TOTAL: the ascent (what the vehicle spends reaching your parking orbit) plus everything flown after insertion, by any stage. The reference drops the upper stage with propellant still in it, so par can be beaten: a better site, azimuth or parking orbit, or using more of the upper stage, all lower the total.' : '';
        const parText = sc.timeWeight === 0 ? `Δv ${fmtDv(sc.deltaVRef)} (its flight took ${(sc.timeRef / DAY).toFixed(1)} d).` : `Δv ${fmtDv(sc.deltaVRef)}, ${(sc.timeRef / DAY).toFixed(1)} d.`;
        const better = sc.timeWeight === 0 ? 'less Δv scores higher. Time does not count in this score, only against its limit.' : 'less Δv and less time score higher.';
        setText(this.par, `Par (the best site's reference solution): ${parText}${vehicleNote}${siteNote} Matching par scores ${PAR_SCORE.toLocaleString('en-US')}; ${better} Leaderboards also rank by total Δv alone and by time alone.`);
        const issues = conformance(m, s.plan);
        setText(this.rules, issues.length ? `Mission rules: ${issues.map((i) => i.message).join('; ')}` : '');
      } else if (m?.historical) {
        this.renderHistorical(m.historical);
      } else {
        setText(this.score, 'Sandbox: no objectives.');
        setText(this.par, '');
        setText(this.rules, '');
      }
    }
  }

  /** A historical mission: the vehicle, how faithful the reconstruction is, and its flybys (tap to jump there). */
  private renderHistorical(h: HistoricalMission): void {
    const s = this.ctx.store.get();
    this.objectives.replaceChildren();
    this.objectives.append(el('li', { className: 'obj hist-info' }, el('span', { className: 'otext' }, el('b', { textContent: `Launch: ${h.vehicle}` }), el('br'), el('small', { textContent: h.note }))));
    for (const e of h.events) {
      const go = el('button', { className: 'btn small hist-go', type: 'button', textContent: 'Go', title: `Jump to ${e.label}` });
      go.onclick = () => this.ctx.store.set({ t: e.t, paused: true, loadingTarget: e.t });
      const got = tdbToUtc(e.t);
      const gotText = got ? formatCalendar(got, false) : '';
      const dd = (e.t - utcMsToTdb(Date.parse(e.historicalDate))) / DAY;
      this.objectives.append(
        el('li', { className: 'obj hist-event' },
          go,
          el('span', { className: 'otext' }, el('b', { textContent: e.label }), el('br'),
            el('small', { textContent: `Historical ${e.historicalDate.slice(0, 10)}, ${e.historicalAltitudeKm.toLocaleString('en-US')} km · here ${gotText} UTC (${Math.abs(dd) < 0.05 ? 'same day' : `${dd > 0 ? '+' : ''}${dd.toFixed(1)} d`}), ${Math.round(e.altitudeKm).toLocaleString('en-US')} km` }))));
    }
    setText(this.score, `${h.hypothetical ? 'View-only hypothetical plan (never flown)' : 'View-only reconstruction'} · spacecraft Δv ${fmtDv(h.spacecraftDeltaV)}`);
    this.score.className = 'score';
    setText(this.par, 'Not scored and not on the leaderboard. Editing is off; pick Sandbox to fly your own.');
    setText(this.rules, '');
    void s;
  }
}

/** A briefing's structured distance in the player's convention (altitude or radius). */
function briefingDistance(d: BriefingDistance): string {
  if (d.kind === 'altitude') return fromSurface(d.value, d.body);
  if (d.kind === 'radius') return fromCenter(d.value, d.body);
  return bandFromCenter(d.lo + bodyRadiusOf(d.body), d.hi + bodyRadiusOf(d.body), d.body);
}

const bodyRadiusOf = (id: string) => { const i = bodyIndex(id); return i >= 0 ? BODIES[i].refRadius : 0; };

/** An objective's own line: an orbit's requirements have theirs under it. */
const objectiveHeading = (o: Objective): string => (o.kind === 'orbit' ? `Orbit ${bodyName(o.body)}` : objectiveText(o));

/** The requirements of an orbit objective as `flight` meets them (orbit-parts.ts); null for any other. */
function partsOf(o: Objective, r: { ok: boolean; at?: number; detail: string } | undefined, flight: ReplayView | null, s: AppState): OrbitPart[] | null {
  if (o.kind !== 'orbit') return null;
  const cutoffs = (flight?.plan.burns ?? []).map((b) => flight!.plan.epoch + b.start + b.duration).filter((t) => t <= flight!.result.finalT);
  return orbitParts(o, r, flight?.result ?? null, {
    inclinationAt, bodyName, lastCutoff: Math.max(-Infinity, ...cutoffs), held: (x) => heldLine(o.revolutions, x, heldSoFar(s), s.plan.epoch, standOf(s)),
  });
}

/** What is said under any other objective. */
function detailOf(r: ObjectiveResult, ev: Evaluation, s: AppState, done: boolean): (string | HTMLElement)[] {
  const o = r.objective, stand = standOf(s);
  const line = o.kind === 'max-time' ? timeLine(o.max, r.ok, ev, stand, done) : null;
  if (line) return lineNodes(line);
  const text = tidyDetail(convertText(r.detail ?? '', objectiveBodies([o])[0] ?? null));
  return [o.kind === 'max-delta-v' ? deltaVText(text, stand) : text];
}

function objectiveText(o: Objective): string {
  switch (o.kind) {
    case 'flyby': return `Fly by ${bodyName(o.body)}${o.minAltitude !== undefined || o.maxAltitude !== undefined ? ` at ${bandFromCenter((o.minAltitude ?? 0) + bodyRadiusOf(o.body), (o.maxAltitude ?? Infinity) + bodyRadiusOf(o.body), o.body)}` : ''}`;
    case 'visit': return `Pass within ${fromCenter(o.within, o.body)} of ${bodyName(o.body)}`;
    case 'orbit': return `Orbit ${bodyName(o.body)}: periapsis ${bandFromCenter(o.periapsis[0], o.periapsis[1], o.body)}, apoapsis ${bandFromCenter(o.apoapsis[0], o.apoapsis[1], o.body)}${o.inclination ? `, inclination ${o.inclination[0]}–${o.inclination[1]}°` : ''}, ${o.revolutions} revolutions`;
    case 'reentry': return `Enter ${bodyName(o.body)}'s atmosphere${o.maxSpeed !== undefined ? ` below ${(o.maxSpeed / 1000).toFixed(1)} km/s` : ''}`;
    case 'return': return `Return to ${bodyName(o.body)} (below ${fromSurface(o.maxAltitude, o.body)})`;
    case 'escape': return `Escape ${bodyName(o.body)} at ≥ ${o.minSpeed} m/s excess`;
    case 'sequence': return o.steps.map(objectiveText).join(', then ');
    case 'max-delta-v': return `Use at most ${fmtDv(o.max)}`;
    case 'max-time': return `Within ${(o.max / DAY).toFixed(1)} days`;
  }
}

// ---------------------------------------------------------------------------

const FIRST_ORBIT: OrbitElements = { periAlt: 300e3, apoAlt: 300e3, incDeg: 0, raanDeg: 0, argPeDeg: 0, trueAnomalyDeg: 0 };

export class StartPanel {
  readonly root: HTMLElement;
  private readonly kind = el('select', { title: 'How the flight starts' });
  private readonly lockNote = el('div', { className: 'hint lock-note' });
  private readonly launchBox = el('div', { className: 'launch-box' });
  private readonly orbitBox = el('div', { className: 'orbit-box' });
  // Launch.
  private readonly site = el('select', { title: 'Launch site' });
  /** What the chosen site costs or buys in this mission: its reference solution and its limits. */
  private readonly siteInfo = el('div');
  private siteKey = '';
  private readonly liftoff: TimeField;
  private readonly az: NumberField;
  /** The parking orbit, km: its altitude or its radius (the distance convention). */
  private readonly alt: NumberField;
  private readonly altNote = el('div', { className: 'hint' });
  private readonly targetInc: NumberField;
  private readonly incOut = el('div', { className: 'kv' });
  /** What this launch gives, deg. */
  private inclination = 0;
  private readonly corridor = el('div', { className: 'hint' });
  private readonly azWarn = el('div', { className: 'error' });
  private readonly azChoices = el('div', { className: 'row wrap' });
  // Orbit.
  private readonly center = el('select', { title: 'Body the orbit is about' });
  private readonly epoch: TimeField;
  private readonly orbitIn: Record<keyof OrbitElements, NumberField>;
  private readonly orbitOut = el('div', { className: 'hint' });
  /** Of the start shown; for a launch, what a start in orbit begins with. */
  private orbitEls = FIRST_ORBIT;
  /** The elements each start in orbit was made from, or was found to have if it came without: undo brings them back with it. */
  private readonly elementsOf = new WeakMap<readonly number[], OrbitElements>();
  private orbitCenter = 'earth';
  private readonly feedback: LaunchFeedback;

  constructor(private readonly ctx: UiContext) {
    this.kind.append(el('option', { value: 'launch', textContent: 'Launch from a site' }), el('option', { value: 'state', textContent: 'Start in orbit (sandbox)' }));
    this.kind.onchange = () => {
      if (this.kind.value === 'state') this.commitOrbit(this.orbitEls);
      else {
        const m = missionById(ctx.store.get().missionId) ?? MISSIONS[0];
        ctx.editor.setLaunch({ ...m.launch, time: ctx.store.get().plan.epoch });
      }
    };
    for (const s of LAUNCH_SITES) this.site.append(el('option', { value: s.id, textContent: `${siteName(s.name)} ${fmtAngle(s.latDeg, 1)}` }));
    this.siteInfo.className = 'hint site-info';
    const launch = () => this.launch();
    this.site.onchange = () => {
      const l = launchOf(ctx.store.get().plan);
      if (!l) return;
      const s = launchSite(this.site.value);
      // Keep the azimuth if allowed at the new site, else take the middle of its corridor.
      if (!azimuthAllowed(s, l.azimuthDeg)) l.azimuthDeg = (s.azimuthMinDeg + ((s.azimuthMaxDeg - s.azimuthMinDeg + 360) % 360) / 2) % 360;
      ctx.editor.setLaunch({ ...l, site: s.id });
    };
    const gesture = (open: boolean) => ctx.editor.gesture(open);
    this.liftoff = new TimeField({
      label: 'Liftoff', name: 'Liftoff', precision: 'second', part: 'minute', gesture,
      set: (t, dir) => {
        const l = launch();
        if (!l) return 'Pick a launch site first.';
        ctx.editor.setLaunch({ ...l, time: t }, dir ? 'liftoff' : null);
        return null;
      },
    });
    this.epoch = new TimeField({
      label: 'Start', name: 'Start of the flight', precision: 'second', part: 'minute', gesture,
      set: (t, dir) => {
        const { start } = ctx.store.get().plan;
        if (start.kind === 'state') ctx.editor.setStateStart(start.center, t, start.state, dir ? 'start' : null);
      },
    });
    this.az = new NumberField({
      label: 'Azimuth', name: 'Inertial launch azimuth, degrees clockwise from north', buttons: 'Azimuth', inputClass: 'az-input', unit: '°', digits: [1, 2], step: 0, gesture,
      set: (v, dir) => {
        const l = launch();
        if (!l) return 'Pick a launch site first.';
        // Kept inside the site's corridor, with a note, rather than a refused launch: a step stops at the limit on its side, a typed one at the nearest.
        const s = launchSite(l.site);
        const az = dir ? wrapDegrees(v) : ((v % 360) + 360) % 360;
        const kept = dir && azimuthAllowed(s, az) ? az : clampAzimuth(s, az, dir ? l.azimuthDeg : undefined);
        if (kept !== l.azimuthDeg) ctx.editor.setLaunch({ ...l, azimuthDeg: kept }, dir ? 'azimuth' : null);
        return kept !== az ? `Azimuth kept within ${siteName(s.name)}'s launch corridor (${corridorLabel(s)}).` : null;
      },
    });
    // The field follows the distance convention: radius from Earth's center in radius mode.
    const parking = (km: number) => km * 1000 - (distanceMode() === 'radius' ? bodyRadius('earth') : 0);
    this.alt = new NumberField({
      label: 'Parking alt', name: 'Parking orbit', buttons: 'Parking orbit', inputClass: 'parking-alt', unit: 'km', digits: [0, 3], step: 0, gesture,
      refuse: (km, dir) => (dir || parking(km) > 0 ? null : 'It has to be above the surface.'),
      set: (km, dir) => {
        const l = launch();
        if (!l) return 'Pick a launch site first.';
        // Within the mission's band or what a launch accepts in Sandbox.
        const [lo, hi] = this.feedback.band();
        const altM = dir ? tidy(parking(km)) : parking(km);
        const kept = Math.max(lo, Math.min(hi, altM));
        if (kept !== l.altitudeM) ctx.editor.setLaunch({ ...l, altitudeM: kept }, dir ? 'parking' : null);
        return kept !== altM ? `Parking orbit kept within ${fromSurface(lo, 'earth')} – ${fromSurface(hi, 'earth')}.` : null;
      },
    });
    this.feedback = new LaunchFeedback(ctx);
    this.targetInc = new NumberField({
      label: 'Target inc', name: 'Target inclination, degrees: shows the azimuths that reach it', buttons: 'Target inclination', unit: '°', digits: [1, 2], step: 0, optional: true,
      limits: () => [0, 180],
      start: () => Math.round(this.inclination * 10) / 10,
      set: (v) => {
        this.targetInc.setValue(v);
        this.renderAzChoices(ctx.store.get().plan);
      },
    });
    this.launchBox.append(
      this.feedback.summary,
      row('Site', this.site),
      this.siteInfo,
      this.corridor,
      this.liftoff.root,
      this.az.root,
      this.azWarn,
      this.incOut,
      this.targetInc.root,
      this.azChoices,
      this.alt.root,
      this.altNote,
      this.feedback.root,
    );

    fillBodySelect(this.center, (i) => BODIES[i].id);
    this.center.onchange = () => {
      const els = { ...this.orbitEls }, was = bodyRadius(this.orbitCenter), r = bodyRadius(this.center.value);
      // (Unbound, it has no apoapsis altitude to keep: it keeps its shape.)
      if (unbound(els, was)) els.apoAlt = ((r + els.periAlt) * (was + els.apoAlt)) / (was + els.periAlt) - r;
      if (this.commitOrbit(els, null, this.center.value)) setValue(this.center, this.orbitCenter);
    };
    const o = (k: keyof OrbitElements, label: string, name: string, unit: '°' | 'km', limits?: (dir: Way) => Limits) => new NumberField({
      label, name, buttons: label, unit, digits: unit === '°' ? [1, 2] : [0, 3], step: 0, gesture, limits,
      start: () => this.orbitEls.periAlt / 1000, // (the apoapsis of an unbound orbit is empty)
      refuse: unit === '°' ? undefined : (km) => (km * 1000 > -bodyRadius(this.orbitCenter) ? null : `It cannot be below the center of ${bodyName(this.orbitCenter)}.`),
      set: (v, dir) => {
        const was = this.orbitEls, els = { ...was, [k]: unit === 'km' ? v * 1000 : dir && !limits ? wrapDegrees(v) : v };
        // An unbound orbit keeps the speed it leaves with: the length of its axis.
        if (k === 'periAlt' && unbound(was, bodyRadius(this.orbitCenter))) els.apoAlt += was.periAlt - els.periAlt;
        return this.commitOrbit(els, dir ? `start:${k}` : null);
      },
    });
    this.orbitIn = {
      periAlt: o('periAlt', 'Pe alt', 'Periapsis altitude, km', 'km'),
      apoAlt: o('apoAlt', 'Ap alt', 'Apoapsis altitude, km', 'km'),
      incDeg: o('incDeg', 'Inclination', 'Inclination to the body equator, deg', '°', (dir) => (dir ? [0, 180] : [-Infinity, Infinity])),
      raanDeg: o('raanDeg', 'LAN', 'Longitude of ascending node, deg', '°'),
      argPeDeg: o('argPeDeg', 'Arg Pe', 'Argument of periapsis, deg', '°'),
      trueAnomalyDeg: o('trueAnomalyDeg', 'True anom', 'True anomaly at start, deg', '°'),
    };
    this.orbitBox.append(
      row('Body', this.center),
      this.epoch.root,
      ...Object.values(this.orbitIn).map((f) => f.root),
      this.orbitOut,
    );
    this.root = section('Start', 'start', this.lockNote, row('Start', this.kind), this.launchBox, this.orbitBox);
    const syncLock = (s: AppState) => {
      const on = s.now !== null && !missionById(s.missionId)?.historical;
      setText(this.lockNote, on ? BEGUN_LOCK : '');
      lock(on, this.kind, this.launchBox, this.orbitBox);
    };
    ctx.store.subscribe((s, p) => {
      // (An orbit seen in one mission is not what the next one begins with.)
      if (s.missionId !== p.missionId) [this.orbitEls, this.orbitCenter] = [FIRST_ORBIT, 'earth'];
      if (s.plan !== p.plan) this.render(s.plan);
      if (s.now !== p.now || s.missionId !== p.missionId) syncLock(s);
    });
    syncLock(ctx.store.get());
    onDistanceMode(() => this.render(ctx.store.get().plan));
    this.render(ctx.store.get().plan);
  }

  /** The plan's launch, to change its time, azimuth or altitude: null from a site the game does not have (pick one first). */
  private launch() {
    const l = launchOf(this.ctx.store.get().plan);
    return l && findSite(l.site) ? l : null;
  }

  /** Start in this orbit. Returns why not, if there is no such orbit. */
  private commitOrbit(els: OrbitElements, key: string | null = null, center = this.orbitCenter): string | null {
    const b = BODIES[bodyIndex(center)];
    const state = stateFromElements(b.gm, b.refRadius, b.pole, els);
    if (!state.every(Number.isFinite)) return unbound(els, b.refRadius) && Number.isFinite(els.trueAnomalyDeg) ? 'An unbound orbit does not reach every true anomaly: this one never gets there.' : 'There is no such orbit.';
    this.elementsOf.set(state, els);
    this.ctx.editor.setStateStart(b.id, this.ctx.store.get().plan.epoch, state, key);
    return null;
  }

  private renderAzChoices(plan: MissionPlan): void {
    this.azChoices.replaceChildren();
    const l = launchOf(plan);
    const inc = this.targetInc.value;
    if (!l || !findSite(l.site) || !Number.isFinite(inc)) return;
    const s = launchSite(l.site);
    const r = azimuthForInclination(s, inc);
    if (!r) {
      this.azChoices.append(el('span', { className: 'error', textContent: `${inc}° is below this site's latitude: unreachable without a plane change` }));
      return;
    }
    for (const [label, az, ok] of [['Northerly', r.northerly, r.northerlyAllowed], ['Southerly', r.southerly, r.southerlyAllowed]] as const) {
      const btn = el('button', { className: `btn small${ok ? '' : ' bad'}`, textContent: `${label} ${az.toFixed(2)}°${ok ? '' : ' (outside range)'}`, type: 'button' });
      // An azimuth outside the corridor is shown but cannot be chosen.
      btn.disabled = !ok;
      if (!ok) btn.title = `Outside ${siteName(s.name)}'s launch corridor (${corridorLabel(s)})`;
      btn.onclick = () => this.ctx.editor.setLaunch({ ...l, azimuthDeg: Math.round(az * 1e4) / 1e4 });
      this.azChoices.append(btn);
    }
  }

  /** Site options for the current mission: offered ones with their reference and limits, the others disabled with the reason. */
  private syncSites(current: string): void {
    const missionId = this.ctx.store.get().missionId;
    const def = missionById(missionId)?.def;
    if (this.siteKey !== missionId) {
      this.siteKey = missionId;
      const allowed = def ? allowedSites(def) : undefined;
      for (const opt of [...this.site.options]) {
        const site = LAUNCH_SITES.find((x) => x.id === opt.value)!;
        const o = def ? siteOption(def, site.id) : undefined;
        const off = !!allowed && !allowed.includes(site.id);
        opt.disabled = off;
        // Short name and latitude first (what a closed select shows); the full name is in the title and the line below.
        const extra = off ? ' · not offered' : '';
        opt.textContent = `${siteName(site.name)} ${fmtAngle(site.latDeg, 1)}${extra}`;
        opt.title = `${site.name}${def ? `. ${siteSummary(def, site.id) ?? ''}` : ''}`;
      }
    }
    const full = LAUNCH_SITES.find((x) => x.id === current)?.name ?? '';
    setText(this.siteInfo, `${full}${def ? ` · ${siteSummary(def, current) ?? ''}` : ''}`);
    this.site.setAttribute('aria-description', full);
  }

  private render(plan: MissionPlan): void {
    const st = plan.start;
    setValue(this.kind, st.kind);
    this.launchBox.style.display = st.kind === 'launch' ? '' : 'none';
    this.orbitBox.style.display = st.kind === 'state' ? '' : 'none';
    if (st.kind === 'launch') {
      const l = launchOf(plan)!;
      const site = findSite(l.site);
      this.syncSites(l.site);
      setValue(this.site, l.site); // (a site the game does not have: none is selected, so any can be picked)
        this.liftoff.setValue(l.time);
      this.az.setValue(l.azimuthDeg);
      const radiusMode = distanceMode() === 'radius';
      this.alt.setValue((l.altitudeM + (radiusMode ? bodyRadius('earth') : 0)) / 1000);
      this.alt.setLabel(radiusMode ? 'Parking radius' : 'Parking alt');
      this.alt.rename(`Parking orbit ${radiusMode ? 'radius from Earth’s center' : 'altitude above Earth’s reference (equatorial) radius'}, km`);
      // A mission fixes the parking orbit (rules.launch): shown read-only.
      const fixed = missionById(this.ctx.store.get().missionId)?.def?.rules.launch;
      this.alt.setDisabled(!!fixed);
      const band = missionById(this.ctx.store.get().missionId)?.def?.rules.vehicle?.altitude;
      setText(this.altNote, fixed ? `Parking orbit fixed by this mission (${fromSurface(fixed.altitudeM, 'earth')}); ascent ${fixed.ascentTimeS} s, ${fixed.downrangeDeg}° downrange.` : band ? `This mission allows a parking orbit from ${fromSurface(band[0], 'earth')} to ${fromSurface(band[1], 'earth')}: lower is cheaper to reach.` : '');
      if (!site) {
        setText(this.corridor, '');
        setText(this.azWarn, `Launch site “${l.site}” was removed from the game: pick another site.`);
        this.incOut.replaceChildren();
        this.renderAzChoices(plan);
        return;
      }
      setText(this.corridor, `Range-safety azimuths ${site.azimuthMinDeg}° → ${site.azimuthMaxDeg}° (clockwise)${site.azimuthApproximate ? ', approximate' : ''}`);
      const ok = azimuthAllowed(site, l.azimuthDeg);
      setText(this.azWarn, ok ? '' : `Azimuth ${l.azimuthDeg.toFixed(2)}° is outside ${site.name}'s range-safety corridor: launch refused`);
      // Live inclination: the same plane geometry the replay's launch uses.
      const pl = launchPlane(site, l.time, l.azimuthDeg);
      const c = pl.normal[0] * pl.pole[0] + pl.normal[1] * pl.pole[1] + pl.normal[2] * pl.pole[2];
      const inc = this.inclination = (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
      this.incOut.innerHTML = `<span>Inclination</span><b class="inc-value">${inc.toFixed(2)}°</b><span>steer ${groundRelativeAzimuthDeg(site, l.azimuthDeg).toFixed(1)}° ground-rel. · insertion T+${simulationStartOffset(st)} s</span>`;
      this.renderAzChoices(plan);
    } else {
      const i = bodyIndex(st.center);
      if (i >= 0) {
        this.orbitCenter = st.center;
        setValue(this.center, st.center);
        this.epoch.setValue(plan.epoch);
        const b = BODIES[i];
        const e = elementsFromState(b.gm, b.refRadius, b.pole, st.state);
        setText(this.orbitOut, `Two-body osculating: Pe ${fromSurface(e.periAlt, b.id)}, Ap ${Number.isFinite(e.apoAlt) ? fromSurface(e.apoAlt, b.id) : 'unbound'}, inc ${e.incDeg.toFixed(2)}° to ${b.name}'s equator`);
        const els = this.orbitEls = this.elementsOf.get(st.state) ?? orbitOf(b.gm, b.refRadius, b.pole, st.state);
        this.elementsOf.set(st.state, els);
        for (const [k, f] of Object.entries(this.orbitIn) as [keyof OrbitElements, NumberField][]) f.setValue(k === 'apoAlt' && unbound(els, b.refRadius) ? NaN : k === 'periAlt' || k === 'apoAlt' ? els[k] / 1000 : els[k]);
      }
    }
  }
}

// ---------------------------------------------------------------------------

export class CraftPanel {
  readonly root: HTMLElement;
  private readonly preset = el('select', { title: 'Start from a preset spacecraft' });
  private readonly wet: NumberField;
  private readonly dry: NumberField;
  private readonly engines = el('div', { className: 'engines' });
  private readonly editBox = el('div', { className: 'craft-edit' });
  private readonly fixed = el('div', { className: 'craft-fixed' });
  private readonly perf = el('div', { className: 'craft-perf' });
  private readonly errs = el('div', { className: 'error' });
  private engineFields: { thrust: NumberField; isp: NumberField }[] = [];

  constructor(private readonly ctx: UiContext) {
    this.preset.append(el('option', { value: '', textContent: 'Start from a preset…' }));
    for (const p of SPACECRAFT_PRESETS) this.preset.append(el('option', { value: p.id, textContent: p.label }));
    this.preset.onchange = () => {
      const p = SPACECRAFT_PRESETS.find((x) => x.id === this.preset.value);
      if (p) ctx.editor.setSpacecraft(p.craft);
      this.preset.value = '';
    };
    const sc = () => ctx.store.get().plan.spacecraft;
    // A step does not take one past the other; both can be typed in any order.
    const mass = { unit: 'kg', digits: [0, 3], step: 2, gesture: (open: boolean) => ctx.editor.gesture(open), refuse: aboveZero('kg') } as const;
    this.wet = new NumberField({
      ...mass, label: 'Wet mass', name: 'Wet (fuelled) mass, kg', buttons: 'Wet mass',
      limits: (dir) => [dir ? sc().dryMass : 0, LIMITS.maxMass], least: () => 'the dry mass',
      set: (v, dir) => ctx.editor.setSpacecraft({ ...sc(), wetMass: v }, dir ? 'wet' : null),
    });
    this.dry = new NumberField({
      ...mass, label: 'Dry mass', name: 'Dry mass, kg',
      limits: (dir) => [-Infinity, dir ? sc().wetMass : LIMITS.maxMass], most: () => (sc().wetMass < LIMITS.maxMass ? 'the wet mass' : 'the most it can be'),
      set: (v, dir) => ctx.editor.setSpacecraft({ ...sc(), dryMass: v }, dir ? 'dry' : null),
    });
    const add = el('button', { className: 'btn small', textContent: '+ Engine', type: 'button' });
    add.onclick = () => ctx.editor.setSpacecraft({ ...sc(), engines: [...sc().engines, { thrust: 1000, isp: 300 }] });
    this.editBox.append(this.preset, this.wet.root, this.dry.root, this.engines, add);
    this.root = section('Spacecraft', 'craft', this.fixed, this.editBox, this.perf, this.errs);
    ctx.store.subscribe((s, p) => {
      if (s.plan !== p.plan || s.missionId !== p.missionId || (s.now === null) !== (p.now === null)) this.render();
    });
    this.render();
  }

  private render(): void {
    const st = this.ctx.store.get();
    const sc = st.plan.spacecraft;
    const entry = missionById(st.missionId);
    const locked = !!entry?.def;
    lock(st.now !== null, this.editBox);
    this.editBox.title = st.now !== null ? BEGUN_LOCK : '';
    this.editBox.style.display = locked ? 'none' : '';
    this.fixed.style.display = locked ? '' : 'none';
    if (locked) {
      this.fixed.innerHTML =
        `<div class="hint">Fixed by the mission “${esc(entry!.title)}”. Edit the spacecraft in Sandbox.</div>` +
        `<div class="kv"><span>Wet mass</span><b>${fmtKg(sc.wetMass)}</b></div>` +
        `<div class="kv"><span>Dry mass</span><b>${fmtKg(sc.dryMass)}</b></div>` +
        sc.engines.map((e, i) => `<div class="kv"><span>Engine E${i + 1}</span><b>${(e.thrust / 1000).toLocaleString('en-US')} kN · Isp ${e.isp} s</b></div>`).join('');
    } else {
      this.wet.setValue(sc.wetMass);
      this.dry.setValue(sc.dryMass);
      if (sc.engines.length !== this.engineFields.length) this.buildEngines(sc.engines.length);
      sc.engines.forEach((e, i) => {
        this.engineFields[i].thrust.setValue(e.thrust / 1000);
        this.engineFields[i].isp.setValue(e.isp);
      });
    }
    const perf = craftPerformance(sc);
    this.perf.innerHTML =
      `<div class="kv"><span>Propellant</span><b>${fmtKg(sc.wetMass - sc.dryMass)}</b></div>` +
      perf.map((p) => `<div class="kv"><span>E${p.engine + 1} thrust/weight (full, Earth g)</span><b>${Number.isFinite(p.twr) ? p.twr.toFixed(3) : '—'}</b></div>` +
        `<div class="kv"><span>E${p.engine + 1} total Δv (rocket equation)</span><b>${fmtDv(p.dv)}</b></div>`).join('');
    setSummary(this.root, `${fmtKg(sc.wetMass)} · Δv ${fmtDv(perf[0]?.dv ?? NaN)}`);
    // Validation from the plan layer (spacecraft fields only).
    const errs = planErrors(st.plan).plan.filter((e) => /spacecraft|mass|engine|thrust|isp/i.test(e));
    setText(this.errs, errs.join('\n'));
  }

  private buildEngines(n: number): void {
    const { editor, store } = this.ctx;
    const craft = () => store.get().plan.spacecraft;
    this.engineFields = Array.from({ length: n }, (_, i) => engineFields(`Engine E${i + 1} thrust, kN`, `Engine E${i + 1} specific impulse, s`, (open) => editor.gesture(open),
      (patch, key) => editor.setSpacecraft({ ...craft(), engines: craft().engines.map((x, j) => (j === i ? { ...x, ...patch } : x)) }, key && `${key}:${i}`)));
    this.engines.replaceChildren(...this.engineFields.map((f, i) => {
      const del = el('button', { className: 'btn small', textContent: '×', title: 'Remove engine', type: 'button', disabled: n < 2 });
      del.onclick = () => editor.setSpacecraft({ ...craft(), engines: craft().engines.filter((_, j) => j !== i) });
      return el('div', { className: 'engine' }, el('span', { textContent: `E${i + 1}` }), f.thrust.root, f.isp.root, del);
    }));
  }
}

// ---------------------------------------------------------------------------

/** A 1σ execution precision, m/s, with two significant digits. */
const fmtPrecision = (v: number) => `${v < 10 ? v.toPrecision(2) : v.toFixed(0)} m/s`;

/** The Δv rows' steps, m/s. The smallest are for tuning the projection: a burn is flown less closely than that (plan.ts burnPrecision). */
const DV_STEPS = [0.001, 0.01, 0.1, 1, 10] as const;
/** The map's keys with Alt, plain, Shift: Δv, m/s, and time, 1 s to 10 min (in the Burns window a time field steps the part picked in it). */
export const DV_LEVELS = [0.1, 1, 10] as const;
export const T_LEVELS = [1, 60, 600] as const;
const AXES = ['Prograde', 'Normal', 'Radial out'] as const;
/** The axes' colors on the map's gizmo. */
const AXIS_COLORS = [GIZMO.prograde, GIZMO.normal, GIZMO.radial] as const;
/** A burn's length: "42.5 s", "4 min 12 s". */
const burnLength = (s: number) => (s < 119.95 ? `${s.toFixed(1)} s` : `${Math.floor(Math.round(s) / 60)} min ${Math.round(s) % 60} s`);

/** Prefix of the frame select's values for a frame that turns with a body's surface (ground.ts). */
const GROUND = 'ground:';

export const groundSpeedText = (g: OverGround | null) => (g ? `${g.speed.toLocaleString('en-US', { minimumFractionDigits: g.speed < 100 ? 2 : 1, maximumFractionDigits: g.speed < 100 ? 2 : 1 })} m/s` : '…');
const apsesText = (g: OverGround, body: string) => `Pe ${fromCenter(g.orbit.rp, body)} · Ap ${fromCenter(g.orbit.ra, body)}`;
const incText = (g: OverGround) => `${g.orbit.incDeg.toFixed(2)}°`;

/** What "Stop relative to ground" did, or why it did nothing. */
function stopText(r: Stop, body: string): string {
  if (r.ok) {
    const g = r.after;
    const off = g.r - g.synchronous;
    const km = `${Math.abs(off / 1000).toLocaleString('en-US', { maximumFractionDigits: Math.abs(off) < 10e3 ? 1 : 0 })} km ${off > 0 ? 'above' : 'below'}`;
    const pace = `the height where an orbit keeps pace with the ground (${fromCenter(g.synchronous, body)})`;
    const then = g.orbit.rp < bodyRadius(body) ? ` It cannot stay: it is ${km} ${pace}, and falls.` : Math.abs(off) >= 500 ? ` It is ${km} ${pace}, so it will drift; trim the burn to round the orbit.` : '';
    return `Stops over the ground at cutoff, at ${fromCenter(g.r, body)}. Orbit: ${apsesText(g, body)} · inclination ${incText(g)}.${then}`;
  }
  const left = 'The burn was left as it was.';
  switch (r.reason) {
    case 'propellant': return `Not enough propellant: stopping over the ground takes ${fmtDvFine(r.needed)} and the stage that fires this burn has ${fmtDvFine(r.available)} left. ${left}`;
    case 'early': return `Stopping over the ground takes a burn of ${(r.duration / 60).toFixed(1)} min. Centered on the node, it would have to ignite before ${fmtTime(r.from, 0)}, which is the earliest it can. Move the burn later. ${left}`;
    case 'late': return `Stopping over the ground takes a burn of ${(r.duration / 60).toFixed(1)} min. Centered on the node, it would go on past ${fmtTime(r.to, 0)} (the next burn or separation, or the end of the flight). Move the burn earlier. ${left}`;
    case 'stopped': return 'The craft already stands still over the ground here.';
    case 'unknown': return GROUND_UNKNOWN;
    case 'failed': return `Found no burn here that stops over the ground. ${left}`;
  }
}

export class NodesPanel {
  readonly root: HTMLElement;
  private readonly list = el('div', { className: 'node-list' });
  private listShown = false;
  private readonly detail = el('div', { className: 'node-detail' });
  private readonly planErr = el('div', { className: 'error' });
  // Detail controls.
  private readonly steps = new StepChoice(DV_STEPS, 'm/s', DV_STEPS.indexOf(1));
  private readonly stepView = this.steps.view();
  private readonly timeField: TimeField;
  private readonly dvTuners: Tuner[] = [];
  /** Offered on a flown burn instead: a correction for what it missed by. */
  private readonly missAct: HTMLButtonElement;
  private readonly frameSel = el('select', { className: 'ui-input quiet', title: 'Reference body of the orbital frame (prograde, normal, radial are relative to it). “Orbit” does not turn with the body; “surface” does: prograde is then along the path over the ground' });
  private readonly stopAct: HTMLButtonElement;
  /** What "Stop relative to ground" said, for the plan it left. */
  private readonly groundNote = el('div', { className: 'ground-note', role: 'status' });
  private groundSaid: { plan: MissionPlan; node: number } | null = null;
  private readonly engineSel = el('select', { className: 'ui-input', title: 'Engine' });
  private readonly nameInput = el('input', { type: 'text', className: 'ui-input node-name', maxLength: NAME_MAX, autocomplete: 'off', spellcheck: false, enterKeyHint: 'done' });
  /** What always shows of the selected burn, and of the selected separation. */
  private readonly facts = [fact('Δv'), fact('Burn'), fact('Propellant left')] as const;
  private readonly sepFacts = [fact('Drops'), fact('With propellant'), fact('Then active')] as const;
  /** The rest of the numbers, the name and the engine: folded away, with the gist of them in its summary. */
  private readonly readout = el('div', { className: 'node-readout' });
  private readonly moreNote = el('span', { className: 'ui-fold-note' });
  private readonly more: HTMLDetailsElement;
  /** The ground speed and orbit after a burn over the ground: always in view, since such a burn is tuned by them. */
  private readonly groundBox = el('div', { className: 'ground-box' });
  private readonly nodeErr = el('div', { className: 'error' });
  private readonly sepDetail = el('div', { className: 'sep-detail' });
  private readonly sepField: TimeField;
  private readonly sepErr = el('div', { className: 'error' });
  private readonly addSepBtn: HTMLButtonElement;

  /** `aim`: the tool that adjusts the selected burn for a flyby; it knows itself when it applies. */
  constructor(private readonly ctx: UiContext, aim: AimTool) {
    fillBodySelect(this.frameSel, (i) => BODIES[i].id, [{ value: '@inertial', label: 'Inertial (ICRF x y z)' }], (i) => [
      { value: BODIES[i].id, label: `${BODIES[i].name} orbit (non-rotating)` },
      ...(canStandOn(BODIES[i].id) ? [{ value: `${GROUND}${BODIES[i].id}`, label: `${BODIES[i].name} surface (rotating)` }] : []),
    ]);
    this.frameSel.onchange = () => {
      const i = ctx.store.get().selectedNode;
      if (i === null) return;
      const v = this.frameSel.value;
      const before = ctx.store.get().plan;
      ctx.editor.setFrame(i, v === '@inertial' ? { kind: 'inertial' } : v.startsWith(GROUND) ? { kind: 'ground', body: v.slice(GROUND.length) } : { kind: 'orbital', body: v });
      if (ctx.store.get().plan !== before) return;
      // Refused: show the frame it still has (a focused select is not rewritten).
      this.frameSel.blur();
      this.render();
    };
    // Rename: every keystroke updates the name; one visit to the field (focus .. blur) is one undo step, however
    // slowly it is typed or however long the page stalls between keys (a history gesture, like a drag). The field is
    // not rewritten while it has focus, so trailing spaces typed mid-word survive the sanitizing.
    this.nameInput.setAttribute('aria-label', 'Burn name');
    this.nameInput.oninput = () => {
      const i = ctx.store.get().selectedNode;
      if (i !== null) ctx.editor.renameNode(i, this.nameInput.value);
    };
    this.nameInput.onfocus = () => {
      ctx.editor.sealHistory();
      ctx.editor.gesture(true);
    };
    this.nameInput.onblur = () => {
      ctx.editor.gesture(false);
      ctx.editor.sealHistory();
      this.render();
    };
    this.nameInput.onkeydown = (e) => {
      if (e.key === 'Enter') this.nameInput.blur();
      e.stopPropagation(); // typing a name must not trigger the map's keyboard shortcuts
    };
    this.engineSel.onchange = () => {
      const i = ctx.store.get().selectedNode;
      if (i !== null) ctx.editor.updateNode(i, { engine: Number(this.engineSel.value) });
    };
    const sel = () => ctx.store.get().selectedNode;
    const btn = (t: string, f: () => void, title = '') => {
      const b = el('button', { className: 'ui-btn small', textContent: t, title, type: 'button' });
      b.onclick = f;
      return b;
    };
    const gesture = (open: boolean) => ctx.editor.gesture(open);
    this.timeField = new TimeField({
      label: 'Time', name: 'Ignition time', buttons: 'Time', mark: GIZMO.time, inputClass: 'met-input', precision: 'tenth', part: 'minute', met: true, gesture,
      set: (t, dir) => {
        const i = sel();
        if (i !== null) ctx.editor.setIgnition(i, dir ? tidy(t) : t, dir ? `t:${i}` : null);
      },
    });
    this.dvTuners = AXES.map((name, axis) => new Tuner({
      label: name,
      mark: AXIS_COLORS[axis],
      choice: this.steps,
      title: `${name} delta-v, m/s`,
      inputClass: 'dv',
      inputMode: 'decimal',
      gesture,
      zero: () => {
        const i = sel();
        const dv = i !== null ? ctx.editor.shownDv(i) : null;
        if (dv) ctx.editor.setDv(i!, dv.map((v, k) => (k === axis ? 0 : v)) as Vec3);
      },
      nudge: (d) => { const i = sel(); if (i !== null) ctx.editor.nudgeDv(i, axis as 0 | 1 | 2, d); },
      commit: (text) => {
        const v = parseDecimal(text);
        const i = sel();
        if (text.trim() === '' || !Number.isFinite(v) || i === null) return 'Enter a number in m/s';
        const dv = ctx.editor.shownDv(i);
        if (dv) ctx.editor.setDv(i, dv.map((x, k) => (k === axis ? v : x)) as Vec3);
        return null;
      },
      negate: () => {
        const i = sel();
        const dv = i !== null ? ctx.editor.shownDv(i) : null;
        if (dv) ctx.editor.setDv(i!, dv.map((v, k) => (k === axis ? -v : v)) as Vec3);
      },
    }));
    this.missAct = btn('Correct course…', () => { const i = sel(); if (i !== null) ctx.openPlanner?.('course', i); }, 'Plan a new burn for what this one, already fired, missed by');
    this.stopAct = btn('Stop relative to ground', () => { const i = sel(); if (i !== null) this.stopOverGround(i); }, 'Fill in the whole burn that leaves the craft standing still over the ground at its cutoff');
    this.frameSel.setAttribute('aria-label', 'Frame');
    this.more = el('details', { className: 'ui-fold' }, el('summary', {}, 'Details', this.moreNote), row('Name', this.nameInput), row('Engine', this.engineSel), this.readout);
    // Nothing above the actions comes or goes while a burn is edited, and errors come below them: the controls hold still.
    this.detail.append(
      el('div', { className: 'burn-head' }, this.frameSel, this.stepView),
      this.timeField.root, ...this.dvTuners.map((t) => t.root),
      el('div', { className: 'ui-facts' }, ...this.facts.map((f) => f.root)), this.groundBox,
      el('div', { className: 'burn-acts' }, btn('Go to node', () => { const i = sel(); if (i !== null) this.goTo(i); }, 'Move the time cursor to its ignition'), aim.button, this.stopAct, this.missAct), aim.root,
      this.groundNote, this.nodeErr, this.more);
    const add = (text: string, rest: string, f: () => void, title: string) => {
      const b = btn('', f, title);
      b.append(text, el('span', { className: 'if-room', textContent: rest }));
      b.setAttribute('aria-label', text + rest);
      return b;
    };
    const addCursor = add('+ Node', ' at cursor', () => this.addAtCursor(), 'Add a burn at the time cursor (or click the trajectory)');
    this.addSepBtn = btn('✂ Separate', () => this.addSepAtCursor(), 'Drop the active stage at the time cursor (with whatever propellant it still holds)');
    this.addSepBtn.setAttribute('aria-label', '✂ Separation at cursor');
    const selSep = () => ctx.store.get().selectedSeparation;
    this.sepField = new TimeField({
      label: 'Time', name: 'Separation time', buttons: 'Separation', mark: GIZMO.time, inputClass: 'sep-met-input', precision: 'tenth', part: 'minute', met: true, gesture,
      set: (t, dir) => {
        const j = selSep();
        const p = ctx.store.get().plan;
        const sp = j !== null ? p.separations?.[j] : undefined;
        if (j === null || !sp) return;
        // A step into a burn skips over it (a separation while a burn fires is a plan error); no room: stay put.
        const to = dir ? snapSeparationTime(p.burns, tidy(t), sp.time, simulationStartOffset(p.start), p.duration, dir) : t;
        if (to !== sp.time) ctx.editor.moveSeparation(j, to, dir ? `sep:${j}` : null);
      },
    });
    this.sepDetail.append(
      el('div', { className: 'burn-head' }, el('span', { className: 'burn-head-title', textContent: 'Separation' })),
      this.sepField.root, el('div', { className: 'ui-facts' }, ...this.sepFacts.map((f) => f.root)),
      el('div', { className: 'burn-acts' }, btn('Go to separation', () => { const j = selSep(); const sp = j !== null ? ctx.store.get().plan.separations?.[j] : undefined; if (sp) { const ep = ctx.store.get().plan.epoch; ctx.store.set({ t: ep + sp.time, paused: true, loadingTarget: ep + sp.time }); } })),
      this.sepErr);
    this.root = section('Maneuver nodes', 'nodes', this.planErr, el('div', { className: 'burn-bar' }, addCursor, this.addSepBtn), this.list, this.detail, this.sepDetail);
    ctx.store.subscribe((s, p) => {
      if (s.plan !== p.plan || s.tour !== p.tour || s.nodeNames !== p.nodeNames || s.nodeGround !== p.nodeGround || s.selectedNode !== p.selectedNode || s.selectedSeparation !== p.selectedSeparation || s.replay !== p.replay || s.ahead !== p.ahead || s.fmt !== p.fmt || s.parked !== p.parked || progressKey(s) !== progressKey(p)) this.render();
      else if (s.now !== p.now && this.listShown) tickCounts(this.list);
    });
    this.render();
    // Closed or collapsed it has no size, and its countdowns stand still; they catch up before it is drawn again.
    new ResizeObserver(() => {
      this.listShown = this.list.offsetWidth > 0;
      if (this.listShown) tickCounts(this.list);
    }).observe(this.list);
  }


  /** Fill in the burn that stops the craft over the ground (one undo step), or say why there is none. */
  private stopOverGround(i: number): void {
    const { store, editor } = this.ctx;
    const body = store.get().nodeGround[i];
    if (!body) return;
    const r = this.ctx.stopOverGround(i);
    if (r.ok) editor.updateNode(i, { dv: r.dv });
    this.groundSaid = { plan: store.get().plan, node: i };
    this.groundNote.classList.toggle('error', !r.ok && r.reason !== 'stopped');
    setText(this.groundNote, stopText(r, body));
    this.render();
  }

  addAtCursor(): void {
    const s = this.ctx.store.get();
    const plan = s.plan;
    let t = s.t - plan.epoch;
    if (s.now !== null) {
      // In flight: at the cursor, or a minute from now when it is there (the editor refuses a cursor in the past).
      if (t >= s.now - 0.06) t = Math.min(plan.duration, Math.max(t, earliestIgnition(s) + 60));
    } else {
      const lo = simulationStartOffset(plan.start) + 60;
      if (!(t >= lo && t <= plan.duration)) {
        const last = nodesOf(plan).at(-1);
        t = last ? last.node.t + 600 : lo + 600;
      }
    }
    this.ctx.editor.addNode(Math.round(t), this.ctx.frameForNewNode(t));
  }

  addSepAtCursor(): void {
    const s = this.ctx.store.get();
    const t = Math.round((s.t - s.plan.epoch) * 10) / 10;
    const why = s.now !== null && t <= s.now ? 'that time is in the past' : separationRefusal(s.plan, t);
    if (why) {
      this.ctx.store.set({ notice: `Cannot separate at ${fmtTime(t, 0)}: ${why}` });
      return;
    }
    this.ctx.editor.addSeparation(t);
  }

  goTo(i: number): void {
    const s = this.ctx.store.get();
    const n = nodesOf(s.plan)[i];
    if (n) this.ctx.store.set({ t: s.plan.epoch + n.burn.start, paused: true, loadingTarget: s.plan.epoch + n.burn.start });
  }

  // Kept list rows (by burn index, separation index, offer after burn i): built once, updated in place.
  private readonly emptyHint = el('div', { className: 'hint' });
  private lastReports: readonly { deltaV: number; burnTime: number; propellant: number }[] | null = null;
  private readonly burnRows = new Map<number, BurnRow & { chip: HTMLElement; chipKey: string }>();
  private readonly sepRows = new Map<number, BurnRow>();
  private readonly offers = new Map<number, { el: HTMLElement; btn: HTMLButtonElement }>();

  /** The burns of a tour of moons are under one line (kept-tour.ts): open or not, and the stop whose burns show. */
  private tourOpen = false;
  private tourStop: number | null = null;
  private tourSel: number | null = null;
  private readonly tourRow = foldRow('tour-row', () => { this.tourOpen = !this.tourOpen; this.render(); this.onTourFold(); });
  /** Under its one line; the map then marks it once too. */
  get tourFolded(): boolean { return !this.tourOpen; }
  onTourFold: () => void = () => {};
  private readonly stopRows = new Map<number, ReturnType<typeof foldRow>>();
  private stopRowFor(k: number) {
    let r = this.stopRows.get(k);
    if (!r) this.stopRows.set(k, r = foldRow('stop-row', () => { this.tourStop = this.tourStop === k ? null : k; this.render(); }));
    return r;
  }

  private parkedShown: AppState['parked'] | null = null;
  private parkedRows: BurnRow[] = [];
  private readonly kvs = new Map<string, { row: HTMLElement; label: HTMLElement; b: HTMLElement }>();

  /** A kept readout line (created on first use, in call order), its label and value set in place. */
  private kv(key: string, label?: string, value?: string, box: HTMLElement = this.readout): { row: HTMLElement; label: HTMLElement; b: HTMLElement } {
    let r = this.kvs.get(key);
    if (!r) {
      const l = el('span');
      const b = el('b');
      r = { row: el('div', { className: 'kv' }, l, b), label: l, b };
      this.kvs.set(key, r);
      box.append(r.row);
    }
    if (label !== undefined) setText(r.label, label);
    if (value !== undefined) {
      setText(r.b, value);
      r.b.title = value;
    }
    return r;
  }

  private burnRowFor(i: number) {
    let r = this.burnRows.get(i);
    if (r) return r;
    const chip = el('span', { className: 'nchip' });
    r = {
      ...burnRow(String(i + 1), chip,
        burnCheck(true, `Burn ${i + 1} enabled`, 'Disable it (it stays here, not flown)', () => this.ctx.editor.disableNode(i)),
        deleteCross(`Delete burn ${i + 1}`, 'Delete it (Delete key; Undo brings it back)', () => this.ctx.editor.removeNode(i))),
      chip, chipKey: '?',
    };
    r.el.dataset.index = String(i);
    r.el.onclick = () => this.ctx.store.set({ selectedNode: i, selectedSeparation: null });
    // Its name is under Details: a double click goes there.
    r.el.ondblclick = (e) => {
      if ((e.target as Element).closest('.time-toggle') || this.ctx.store.get().selectedNode !== i) return;
      this.more.open = true;
      this.nameInput.focus();
    };
    activatable(r.el, `Burn ${i + 1}`);
    this.burnRows.set(i, r);
    return r;
  }

  private sepRowFor(j: number) {
    let r = this.sepRows.get(j);
    if (r) return r;
    r = burnRow('✂', null, null, deleteCross(`Delete separation ${j + 1}`, 'Delete it (Undo brings it back)', () => this.ctx.editor.removeSeparation(j)));
    r.el.classList.add('sep-row');
    r.el.dataset.sep = String(j);
    r.el.onclick = () => this.ctx.store.set({ selectedSeparation: j, selectedNode: null });
    activatable(r.el);
    this.sepRows.set(j, r);
    return r;
  }

  private offerFor(i: number) {
    let o = this.offers.get(i);
    if (o) return o;
    const btn = el('button', { className: 'ui-btn small sep-offer', type: 'button' });
    btn.onclick = () => this.ctx.editor.separateAfter(i);
    o = { el: el('div', { className: 'sep-offer-row' }, btn), btn };
    this.offers.set(i, o);
    return o;
  }

  private render(): void {
    const s = this.ctx.store.get();
    const plan = s.plan;
    const infos = nodesOf(plan);
    const errs = planErrors(plan);
    const flight = bestEstimate(s);
    const reports = flight && flight.plan === plan && flight.preview === null ? flight.result.burns : null;
    setText(this.planErr, errs.plan.join('\n'));
    // List: burns and separations in flight order, each burn with the stage that fires it. Rows are kept
    // (keyed) and updated in place, so a replay finishing never rebuilds them under the pointer.
    const rows = stageRows(plan);
    const staged = rows.length > 1;
    const seps = separationsOf(plan);
    this.addSepBtn.style.display = staged ? '' : 'none';
    const want: HTMLElement[] = [];
    if (infos.length === 0 && seps.length === 0) {
      setText(this.emptyHint, staged ? 'No burns yet: add one at the time cursor, or pick a point on the trajectory. The first burn is fired by the stage that reached orbit. New here? ? at the top says how a flight goes.' : 'No burns yet: add one at the time cursor, or pick a point on the trajectory. New here? ? at the top says how a flight goes.');
      want.push(this.emptyHint);
    }
    const sepRow = (sp: (typeof seps)[number]) => {
      const e = errs.separations.get(sp.index);
      const r = this.sepRowFor(sp.index);
      r.el.className = `node-row sep-row${s.selectedSeparation === sp.index && s.selectedNode === null ? ' selected' : ''}${e ? ' invalid' : ''}`;
      r.del.hidden = s.now !== null && sp.time <= s.now;
      setTimeEl(r.met, sp.time, 0, { text: () => separationCount(this.ctx.store.get(), sp.time), what: 'Time to separation, at' });
      setText(r.name, `${rows[sp.dropped]?.tag ?? '?'} → ${rows[sp.next]?.tag ?? '?'}`);
      const kg = sp.empty ? 'empty' : fmtKg(sp.propellantLeft);
      if (r.dv.textContent !== (sp.empty ? kg : `${kg} left`)) r.dv.replaceChildren(kg, ...(sp.empty ? [] : [el('span', { className: 'if-room', textContent: ' left' })]));
      r.el.title = `Drops ${rows[sp.dropped]?.name ?? '?'}${sp.empty ? ', empty' : ` with ${fmtKg(sp.propellantLeft)} propellant`}`;
      r.el.setAttribute('aria-label', `Separation ${sp.index + 1} at ${fmtTime(sp.time, 0)}`);
      setText(r.err, e ? e.join('; ') : '');
      r.err.hidden = !e;
      return r.el;
    };
    // Replay-derived numbers keep their last value (dimmed) while a new replay is pending.
    if (reports && reports.length === infos.length) this.lastReports = reports;
    // A drag preview flies only the trajectory, not the burns' reports: the old ones would read as this edit's (pending: '…').
    const previewing = !!flight && flight.preview !== null && flight.plan === plan;
    const shown = reports ?? (!previewing && this.lastReports && this.lastReports.length === infos.length ? this.lastReports : null);
    const stale = !reports;
    const fired = burnsIgnited(plan);
    const done = burnsDone(s);
    let si = 0;
    // A tour's burns: one line for them all, then one for each stop, then the burns of the stop looked at.
    const stopOf = stopOfBurn(s.tour);
    const inTour = s.selectedNode === null ? undefined : stopOf.get(s.selectedNode);
    if (s.selectedNode !== this.tourSel) {
      this.tourSel = s.selectedNode;
      if (inTour !== undefined) [this.tourOpen, this.tourStop] = [true, inTour];
    }
    let lineIn = false, stopIn: number | undefined;
    const wrong = (is: Iterable<number>) => [...is].some((i) => errs.burns.has(i) || infos[i]?.short);
    const asks = (is: Iterable<number>) => [...is].reduce((q, i) => q + dvMagnitude(infos[i].node.dv), 0);
    infos.forEach((x, i) => {
      while (si < seps.length && seps[si].time <= x.burn.start) want.push(sepRow(seps[si++]));
      const e = errs.burns.get(i);
      const frame = s.nodeGround[i] ? `${bodyName(s.nodeGround[i])} surface` : x.node.frame.kind === 'orbital' ? bodyName(x.node.frame.body) : 'inertial';
      const actual = shown?.[i];
      const st = rows[x.stage];
      const stop = s.tour ? stopOf.get(i) : undefined;
      if (s.tour && stop !== undefined) {
        const all = [...stopOf.keys()].filter((j) => infos[j]);
        if (!lineIn) want.push(this.tourRow.set(tourLine(s.tour, all.length), null, fmtDvFine(asks(all)), this.tourOpen, wrong(all)));
        lineIn = true;
        if (!this.tourOpen) return;
        if (stop !== stopIn) {
          const own = all.filter((j) => stopOf.get(j) === stop);
          want.push(this.stopRowFor(stop).set(stopName(s.tour.body, s.tour.flown.stops[stop], stop), x.burn.start, fmtDvFine(asks(own)), this.tourStop === stop, wrong(own), { text: () => burnCount(this.ctx.store.get(), i), what: 'Time to its first ignition, at' }));
        }
        stopIn = stop;
        if (this.tourStop !== stop) return;
      }
      const r = this.burnRowFor(i);
      r.el.className = `node-row${s.selectedNode === i ? ' selected' : ''}${e ? ' invalid' : ''}${i < fired ? ' flown' : ''}${stop === undefined ? '' : ' in-stop'}`;
      const chipKey = staged && st ? `${x.stage}/${st.tag}/${st.name}/${st.isSpacecraft}` : '';
      if (r.chipKey !== chipKey) {
        r.chipKey = chipKey;
        r.chip.replaceChildren(...(staged && st ? [stageChip(x.stage, st.isSpacecraft, st.tag, `Fired by ${st.name}`)] : []));
        r.chip.hidden = !chipKey;
      }
      // Names are untrusted text (share links): textContent only.
      const nm = s.nodeNames[i] ?? '';
      setText(r.name, nm);
      r.el.setAttribute('aria-label', `${burnLabel(s.nodeNames, i)} at ${fmtTime(x.burn.start, 0)}`);
      setTimeEl(r.met, x.burn.start, 0, { text: () => burnCount(this.ctx.store.get(), i), what: 'Time to ignition, at' });
      // Only a burn that has been flown has an actual result, shown in place of the delta-v asked for.
      // Until tracking has settled it, that is an estimate, with the part of the burn's 1σ still open.
      const level = flight?.tracking ? flight.tracking.levels[i] ?? 0 : KNOWN;
      const asked = fmtDvFine(dvMagnitude(x.node.dv));
      const open = level === KNOWN ? '' : ` ±${fmtPrecision(nodePrecision(plan, x).total * openShare(level))}`;
      setText(r.dv, i < done ? (actual ? fmtDvFine(actual.deltaV) : '…') : asked);
      r.dv.title = i < done && actual ? `${fmtDvFine(actual.deltaV)}${open}, of ${asked} asked for${open ? `. ${TRACKING_HINT}` : ''}` : '';
      r.dv.classList.toggle('stale', stale && i < done);
      setText(r.state, i < done ? (level === KNOWN ? 'actual' : 'estimated') : i < fired ? 'firing…' : 'planned');
      // A burn still ahead is the usual case: said to a screen reader only.
      r.state.classList.toggle('sr-only', i >= fired);
      if (r.on) r.on.hidden = i < fired;
      r.del.hidden = i < fired;
      // The selected row's problems are spelled out in the editor (below its buttons); the row keeps
      // its ⚠ and border, so editing a burn never grows the list above the controls.
      const msgs = [...(e ?? []), x.short ? (staged ? `Not enough propellant in ${st?.name ?? 'this stage'}: this burn will be cut short. Separate before it, or split it across a separation.` : 'Not enough propellant: this burn will be cut short') : ''].filter(Boolean);
      r.el.title = [`${nm || `Burn ${i + 1}`}, relative to ${frame}. Double-click to name it`, ...msgs].join('\n');
      setText(r.err, s.selectedNode === i ? '' : msgs.join('\n'));
      r.err.hidden = s.selectedNode === i || !msgs.length;
      want.push(r.el);
      // "Separate now": after the last burn of a lower stage (prominent when it left the stage dry).
      const offer = separationOffer(plan, i);
      if (offer && offer.time > nowMet(s)) {
        const o = this.offerFor(i);
        o.btn.className = `ui-btn small sep-offer${offer.empty ? ' empty' : ''}`;
        setText(o.btn, offer.empty ? `✂ ${rows[offer.stage].tag} is empty: separate now` : `✂ Separate ${rows[offer.stage].tag} after burn ${i + 1}`);
        o.btn.title = `Add a separation at ${fmtTime(offer.time, 0)}, one second after cutoff; later burns are fired by ${rows[offer.stage + 1]?.name ?? 'the next stage'}`;
        want.push(o.el);
      }
    });
    while (si < seps.length) want.push(sepRow(seps[si++]));
    want.push(...this.parkedFor(s.parked, plan));
    const cur = this.list.children;
    if (cur.length !== want.length || want.some((w, k) => cur[k] !== w)) this.list.replaceChildren(...want);
    // Detail.
    const i = s.selectedNode;
    const x = i !== null ? infos[i] : undefined;
    this.detail.style.display = x ? '' : 'none';
    if (x && i !== null) {
      const flownBurn = i < fired;
      const over = s.nodeGround[i] ?? '';
      // Over the ground, the numbers are read off the burn's ICRF vector with the axes there, once those are known.
      const dv = this.ctx.editor.shownDv(i);
      lock(flownBurn, this.timeField.root, this.frameSel, this.engineSel);
      this.stepView.hidden = flownBurn;
      lock(flownBurn || !dv, ...this.dvTuners.map((t) => t.root));
      this.stopAct.hidden = flownBurn || !over;
      this.groundNote.hidden = !this.groundSaid || this.groundSaid.plan !== plan || this.groundSaid.node !== i;
      this.missAct.hidden = !flownBurn;
      const stage = rows[x.stage];
      const engines = (x.stage === rows.length - 1 ? plan.spacecraft : plan.lowerStages?.[x.stage] ?? plan.spacecraft).engines;
      this.nameInput.placeholder = `Burn ${i + 1}`;
      if (document.activeElement !== this.nameInput) this.nameInput.value = s.nodeNames[i] ?? '';
      this.timeField.setValue(x.burn.start, plan.epoch);
      setValue(this.frameSel, over ? `${GROUND}${over}` : x.node.frame.kind === 'orbital' ? x.node.frame.body : '@inertial');
      const engKey = engines.map((e) => `${e.thrust}/${e.isp}`).join();
      if (this.engineSel.dataset.key !== engKey) {
        this.engineSel.dataset.key = engKey;
        this.engineSel.replaceChildren(...engines.map((e, k) => el('option', { value: String(k), textContent: `E${k + 1}: ${(e.thrust / 1000).toLocaleString('en-US')} kN, ${e.isp} s` })));
      }
      setValue(this.engineSel, String(x.node.engine));
      this.dvTuners.forEach((t, k) => t.setValue(dv ? String(+dv[k].toFixed(4) + 0) : '…'));
      const axisNames = x.node.frame.kind === 'inertial' && !over ? ['ICRF x', 'ICRF y', 'ICRF z'] : AXES;
      this.dvTuners.forEach((t, k) => t.setLabel(axisNames[k]));
      const rep = shown?.[i];
      const mdot = engines[x.burn.engine]?.thrust / ((engines[x.burn.engine]?.isp ?? 1) * 9.80665);
      // Kept lines, updated in place; replay values keep their last value (dimmed) while pending.
      const req = dvMagnitude(x.node.dv);
      const firedBy = this.kv('fired', 'Fired by', staged && stage ? `${stage.tag} · ${stage.name}` : '');
      firedBy.row.hidden = !(staged && stage);
      firedBy.b.className = 'nstage-name';
      if (staged && stage) firedBy.b.style.setProperty('--stage', stageStyle(x.stage, stage.isSpacecraft, stage.tag).color);
      const pr = nodePrecision(plan, x);
      this.steps.setDelivered(pr.total);
      const [dvFact, burnFact, leftFact] = this.facts;
      dvFact.set(fmtDvFine(req), `${fmtDvFine(req)} asked for`);
      burnFact.set(burnLength(x.burn.duration), `${x.burn.duration.toFixed(2)} s, from ignition to cutoff`);
      leftFact.set(fmtKg(propellantLeft(plan, x)), `In the stage that fires it, once it is over: it uses ${fmtKg(x.m0 - x.m1)}`);
      leftFact.root.classList.toggle('warn', x.short);
      setText(this.moreNote, [engines.length > 1 ? `Engine ${x.node.engine + 1}` : '', `±${fmtPrecision(pr.total)}`, `${fmtKg(x.m1)} after`].filter(Boolean).join(' · '));
      const prec = this.kv('prec', 'Execution error (1σ)', `±${fmtPrecision(pr.total)}`);
      prec.row.title = `Every burn is flown with a small random error, drawn when it fires: ±${fmtPrecision(pr.along)} along the burn and, from pointing, ±${fmtPrecision(pr.across)} on each axis across it (1σ). The map's band around the blue path shows where the errors of the burns ahead can take you; fly past a burn to see where it actually went.`;
      const rd = this.kv('rep', i < done ? (flight?.tracking && (flight.tracking.levels[i] ?? 0) !== KNOWN ? 'Estimated Δv (expended)' : 'Actual Δv (expended)') : 'Projected Δv (as planned)', rep ? fmtDvFine(rep.deltaV) : reports ? 'not reached' : '…');
      rd.b.className = rep && Math.abs(rep.deltaV - req) > 0.05 * Math.max(1, req) ? 'warn' : '';
      this.kv('burn', 'Burn', `${x.burn.duration.toFixed(2)} s · ${i < done ? 'flown' : 'projected'} ${rep ? `${rep.burnTime.toFixed(2)} s` : '…'}`);
      const after = over ? this.ctx.overGroundAfter(i) : null;
      const name = bodyName(over);
      const gs = this.kv('gspeed', 'Ground speed after burn', groundSpeedText(after), this.groundBox);
      gs.row.title = `Speed relative to ${name}'s turning surface at the burn's cutoff, in the flight ${i < done ? 'as known now' : 'as planned'}. Zero at the right height over the equator is a stationary orbit.`;
      const go = this.kv('gorbit', 'Orbit after burn', after ? apsesText(after, over) : '…', this.groundBox);
      const gi = this.kv('ginc', 'Inclination after burn', after ? incText(after) : '…', this.groundBox);
      this.groundBox.hidden = !over;
      for (const x of [gs, go, gi]) x.row.classList.toggle('stale', flight?.plan !== plan);
      const other = this.kv('other', timeMode() === 'met' ? 'Absolute' : 'Mission elapsed', otherTime(x.burn.start));
      other.row.dataset.timeOther = '1';
      other.b.className = 'node-time-other';
      const ign = this.kv('ign', 'Ignition → cutoff');
      ign.row.classList.add('span-time');
      ign.b.replaceChildren(timeEl(x.burn.start, 1), ' → ', timeEl(x.burn.start + x.burn.duration, 1));
      ign.b.title = '';
      this.kv('mass', 'Mass', `${fmtKg(x.m0)} → ${fmtKg(x.m1)}`);
      this.kv('prop', 'Propellant', `${fmtKg(x.m0 - x.m1)} · ${i < done ? 'flown' : 'projected'} ${rep ? fmtKg(rep.propellant) : '…'} · ${Number.isFinite(mdot) ? mdot.toFixed(2) : '—'} kg/s`);
      for (const k of ['rep', 'burn', 'prop']) this.kv(k).row.classList.toggle('stale', stale);
      const nodeMsgs = [...(errs.burns.get(i) ?? []), dv ? '' : GROUND_UNKNOWN, x.short ? 'Not enough propellant left for the requested Δv: the burn will run the tanks dry.' : ''].filter(Boolean).join('\n');
      setText(this.nodeErr, nodeMsgs);
    }
    // Separation detail.
    const j = s.selectedNode === null ? s.selectedSeparation : null;
    const sp = j !== null ? seps[j] : undefined;
    this.sepDetail.style.display = sp ? '' : 'none';
    if (sp) {
      lock(s.now !== null && sp.time <= s.now, this.sepField.root);
      this.sepField.setValue(sp.time, plan.epoch);
      const [drops, left, next] = this.sepFacts;
      drops.set(rows[sp.dropped]?.name ?? '?');
      left.set(sp.empty ? 'none' : fmtKg(sp.propellantLeft));
      next.set(rows[sp.next]?.name ?? '?');
      setText(this.sepErr, (errs.separations.get(sp.index) ?? []).join('\n'));
    }
  }

  /** The disabled burns' rows, after the others (rebuilt only when that list itself changes; when they would ignite depends on the plan). */
  private parkedFor(parked: AppState['parked'], plan: MissionPlan): HTMLElement[] {
    if (parked !== this.parkedShown) this.parkedRows = this.buildParked(parked);
    this.parkedShown = parked;
    this.parkedRows.forEach((r, k) => {
      const t = parkedIgnition(plan, parked[k]);
      const at = fmtTime(t, 0);
      r.on!.setAttribute('aria-label', `Enable the disabled node at ${at}`);
      r.del.setAttribute('aria-label', `Delete the disabled node at ${at}`);
      setTimeEl(r.met, t, 0, { text: () => null, what: '' }); // (not flown: nothing to count down to)
    });
    return this.parkedRows.map((r) => r.el);
  }

  private buildParked(parked: AppState['parked']): BurnRow[] {
    return parked.map((n, k) => {
      const r = burnRow('–', null,
        burnCheck(false, 'Enable the disabled node', 'Enable it again', () => this.ctx.editor.enableParked(k)),
        deleteCross('Delete the disabled node', 'Delete it (Undo brings it back)', () => this.ctx.editor.deleteParked(k)));
      r.el.classList.add('parked-row');
      setText(r.name, n.name ?? '');
      r.name.title = n.name ?? '';
      setText(r.dv, fmtDvFine(dvMagnitude(n.dv)));
      setText(r.state, 'off');
      return r;
    });
  }
}

// ---------------------------------------------------------------------------

export class EventsPanel {
  readonly root: HTMLElement;
  private readonly list = el('div', { className: 'event-list' });
  private readonly summary = el('div', { className: 'hint' });
  private readonly planeList = el('div', { className: 'event-list plane-list' });
  listed: ListedEvent[] = [];
  private readonly lister = new EventLister();
  private fmt: AppState['fmt'];
  private readonly followCrossings: Paced;
  private crossings: { list: readonly PlaneCrossing[]; epoch: number; label: string } = { list: [], epoch: 0, label: '' };

  /** `busy`: a burn is being dragged on the map, with a new flight in every frame. */
  constructor(private readonly ctx: UiContext, private readonly listOptions: () => ListOptions, busy: () => boolean = () => false) {
    this.root = section('Events', 'events', this.summary, this.list, this.planeList);
    onDistanceMode(() => this.render());
    onTimeMode(() => this.fitTimes());
    const follow = new Paced(() => this.render(), busy);
    this.followCrossings = new Paced(() => this.renderCrossings(), busy);
    ctx.store.subscribe((s, p) => {
      if (s.replay !== p.replay || s.ahead !== p.ahead || s.fmt !== p.fmt || s.selectedEvent !== p.selectedEvent || s.spread !== p.spread) follow.ask();
    });
    this.render();
  }

  private render(): void {
    const s = this.ctx.store.get();
    const r = bestEstimate(s);
    this.list.replaceChildren();
    if (!r) {
      setText(this.summary, 'Waiting for the replay…');
      this.listed = [];
      return;
    }
    if (s.fmt !== this.fmt) this.lister.clear(); // (ephemeris has come: main.ts refill)
    this.fmt = s.fmt;
    this.listed = this.lister.list(r.result.events, this.ctx.soi, this.listOptions());
    setSummary(this.root, `${this.listed.filter((x) => !x.distant).length} along the flight`);
    setText(this.summary, `${this.listed.length} of ${r.result.events.length} events (extrema of bodies whose sphere of influence the craft is in, crossings, and closest approaches)`);
    const epoch = r.plan.epoch;
    const row = (x: ListedEvent) => {
      const ev = x.ev;
      const focus = el('button', { className: 'btn small', textContent: '◎', title: `Focus camera on ${bodyName(ev.body)}`, type: 'button', ariaLabel: `Focus camera on ${bodyName(ev.body)}` });
      focus.onclick = (e) => {
        e.stopPropagation();
        this.ctx.focusBody(ev.body);
      };
      const rowEl = el('div', { className: `event-row ${x.failure ? 'failure' : ''} ${x.role} k-${ev.kind}${s.selectedEvent === x.index ? ' selected' : ''}`, dataset: { index: String(x.index), marker: `ev:${x.index}` } },
        timeEl(ev.t - epoch, 0, 'emet'),
        el('span', { className: 'ename', textContent: eventLabel(x, bodyName) }),
        el('span', { className: 'eval', title: spreadText(spreadOf(s.spread, ev), ev.altitude) ? SPREAD_HINT : '', textContent: `${fromSurface(ev.altitude, ev.body)}${spreadText(spreadOf(s.spread, ev), ev.altitude)} · ${formatSpeed(ev.speed)}` }),
        focus);
      rowEl.onclick = () => this.ctx.store.set({ selectedEvent: x.index, t: ev.t, paused: true, loadingTarget: ev.t });
      activatable(rowEl);
      return rowEl;
    };
    const distant = this.listed.filter((x) => x.distant);
    for (const g of groupApsides(this.listed.filter((x) => !x.distant))) {
      if (g.length === 1) {
        this.list.append(row(g[0]));
        continue;
      }
      const key = `${g[0].ev.body}:${g[0].index}`;
      const open = this.expanded.has(key) || g.some((x) => x.index === s.selectedEvent);
      const alts = g.map((x) => x.ev.altitude);
      const sum = el('button', { className: 'event-row apsis-group', type: 'button', ariaExpanded: String(open) },
        timeEl(g[0].ev.t - epoch, 0, 'emet'),
        el('span', { className: 'ename', textContent: `${open ? '▾' : '▸'} ${g.length} apsides at ${bodyName(g[0].ev.body)} (near-circular)` }),
        el('span', { className: 'eval' }, `${fromSurface(Math.min(...alts), g[0].ev.body)} – ${fromSurface(Math.max(...alts), g[0].ev.body)} · until `, timeEl(g[g.length - 1].ev.t - epoch)));
      sum.onclick = () => {
        if (this.expanded.has(key)) this.expanded.delete(key);
        else this.expanded.add(key);
        this.render();
      };
      this.list.append(sum);
      if (open) for (const x of g) this.list.append(row(x));
    }
    if (distant.length) {
      const open = this.expanded.has('distant') || distant.some((x) => x.index === s.selectedEvent);
      const sum = el('button', { className: 'event-row apsis-group distant-group', type: 'button', ariaExpanded: String(open) },
        el('span', { className: 'emet', textContent: '' }),
        el('span', { className: 'ename', textContent: `${open ? '▾' : '▸'} Distant bodies (${distant.length})` }),
        el('span', { className: 'eval', textContent: `closest points to ${distant.map((x) => bodyName(x.ev.body)).join(', ')}: not encounters, not drawn on the map` }));
      sum.onclick = () => {
        if (this.expanded.has('distant')) this.expanded.delete('distant');
        else this.expanded.add('distant');
        this.render();
      };
      this.list.append(sum);
      if (open) for (const x of distant) this.list.append(row(x));
    }
    this.renderCrossings();
  }

  /**
   * Room for the longest time of the flight in both lists' first column. From the flight's length, not from the rows there
   * are, so that the names stand still while the rows change; another clock or a tenfold longer flight moves them.
   */
  private fitTimes(): void {
    const plan = bestEstimate(this.ctx.store.get())?.plan;
    if (!plan) return;
    const last = [this.listed.at(-1)?.ev.t ?? plan.epoch, this.crossings.list.at(-1)?.t ?? plan.epoch];
    const ch = Math.max(...[0, plan.duration, ...last.map((t) => t - plan.epoch)].map((t) => fmtTime(t).length));
    for (const l of [this.list, this.planeList]) {
      l.style.setProperty('--time-ch', String(ch));
      l.classList.toggle('long', ch > 18);
    }
  }
  private readonly expanded = new Set<string>();

  /** Ascending / descending node crossings of the reference plane (main.ts computes them from the replay). */
  setCrossings(list: readonly PlaneCrossing[], epoch: number, label: string): void {
    this.crossings = { list, epoch, label };
    this.followCrossings.ask();
  }

  private renderCrossings(): void {
    const { list, epoch, label } = this.crossings;
    this.planeList.replaceChildren();
    this.fitTimes();
    if (!list.length) return;
    this.planeList.append(el('div', { className: 'sub', textContent: `Nodes on ${label}` }));
    const row = (c: PlaneCrossing) => {
      const r = el('div', { className: `event-row pnode ${c.ascending ? 'asc' : 'desc'}`, dataset: { marker: `pn:${list.indexOf(c)}` } },
        timeEl(c.t - epoch, 0, 'emet'),
        el('span', { className: 'ename', textContent: c.ascending ? '▲ Ascending node' : '▼ Descending node' }),
        el('span', { className: 'eval', textContent: `${c.inclinationDeg.toFixed(2)}° relative inclination` }));
      r.onclick = () => this.ctx.store.set({ t: c.t, paused: true, loadingTarget: c.t });
      activatable(r);
      return r;
    };
    for (const g of groupCrossings(list)) {
      if (g.length === 1) {
        this.planeList.append(row(list[g[0]]));
        continue;
      }
      const key = `pn:${g[0]}`;
      const open = this.expanded.has(key);
      const a = list[g[0]], b = list[g[g.length - 1]];
      const sum = el('button', { className: 'event-row apsis-group', type: 'button', ariaExpanded: String(open) },
        timeEl(a.t - epoch, 0, 'emet'),
        el('span', { className: 'ename', textContent: `${open ? '▾' : '▸'} ${g.length} node crossings at ${a.inclinationDeg.toFixed(2)}°` }),
        el('span', { className: 'eval' }, 'until ', timeEl(b.t - epoch)));
      sum.onclick = () => {
        if (open) this.expanded.delete(key);
        else this.expanded.add(key);
        this.renderCrossings();
      };
      this.planeList.append(sum);
      if (open) for (const i of g) this.planeList.append(row(list[i]));
    }
  }
}

/**
 * Runs of 4 or more consecutive periapsis / apoapsis events of one body whose
 * altitudes differ by under 2% of the orbit radius (a near-circular orbit,
 * where the apsides are numerical noise) become one group; everything else
 * stays a group of one. Pure.
 */
export function groupApsides(listed: readonly ListedEvent[]): ListedEvent[][] {
  const out: ListedEvent[][] = [];
  let run: ListedEvent[] = [];
  const flush = () => {
    if (run.length >= 4) out.push(run);
    else for (const x of run) out.push([x]);
    run = [];
  };
  for (const x of listed) {
    const apsis = x.role === 'event' && !x.failure && (x.ev.kind === 'periapsis' || x.ev.kind === 'apoapsis');
    if (!apsis) {
      flush();
      out.push([x]);
      continue;
    }
    if (run.length && run[0].ev.body !== x.ev.body) flush();
    const r = bodyIndex(x.ev.body);
    const R = r >= 0 ? BODIES[r].refRadius : 0;
    const alts = [...run.map((y) => y.ev.altitude), x.ev.altitude];
    const spread = Math.max(...alts) - Math.min(...alts);
    if (run.length && spread > 0.02 * (Math.min(...alts) + R)) flush();
    run.push(x);
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------

const OUTCOME_TEXT: Record<string, string> = {
  completed: 'Flight completed',
  impact: 'IMPACT',
  atmosphere: 'Atmospheric entry',
  'invalid-plan': 'Invalid plan',
  'version-mismatch': 'Version mismatch',
  'unsupported-start': 'Unsupported start',
  'step-limit': 'Step limit reached',
  'event-limit': 'Event limit reached',
  'physics-error': 'Physics error',
  aborted: 'Stopped',
};

export class ResultsPanel {
  readonly root: HTMLElement;
  private readonly outcome = el('div', { className: 'outcome' });
  private readonly table = el('div', { className: 'budget' });
  private readonly burns = el('table', { className: 'burns' });
  private readonly share = el('div', { className: 'share' });
  private readonly digest = el('div', { className: 'digest', title: 'Replay digest: two players with the same digest flew bit-identical flights' });
  private readonly status = el('div', { className: 'status results-status' });
  private readonly budget = keptFold('results-budget', 'Δv and propellant', false, this.table, this.burns);
  private readonly record = keptFold('results-record', 'Replay', false, this.digest);
  /** At the end of the flight: the final orbit and each objective's evidence (the status line shows the cursor). */
  private readonly evidence = el('div', { className: 'evidence' });

  constructor(private readonly ctx: UiContext) {
    const copy = el('button', { className: 'btn small', textContent: 'Copy share link', type: 'button' });
    copy.onclick = async () => {
      const url = ctx.shareUrl();
      if (!url) {
        copy.textContent = 'Plan invalid: fix it first';
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = 'Copied';
      } catch {
        await showShareLink(url, copy);
      }
      setTimeout(() => (copy.textContent = 'Copy share link'), 1500);
    };
    this.share.append(copy);
    this.root = section('Flight', 'results', this.status, this.outcome, this.evidence, this.budget, this.share, this.record);
    ctx.store.subscribe((s, p) => {
      if (s.replay !== p.replay || s.fmt !== p.fmt || s.plan !== p.plan || s.replayStatus !== p.replayStatus || progressKey(s) !== progressKey(p) || heldSoFar(s) !== heldSoFar(p) || doneKey(s) !== doneKey(p)) this.render();
    });
    this.render();
  }

  private render(): void {
    const s = this.ctx.store.get();
    const r = bestEstimate(s);
    const current = r?.plan === s.plan;
    const errs = planErrors(s.plan);
    const invalid = errorCount(errs) > 0;
    const preview = r?.preview ?? null;
    setText(this.status, invalid
      ? 'Plan has errors (see Burns and Launch): showing the last valid flight.'
      : s.replayStatus === 'chunks' ? 'Preparing the ephemeris for this flight…'
      : preview !== null && current ? `Preview: first ${(preview / DAY).toFixed(1)} of ${(s.plan.duration / DAY).toFixed(1)} days flown; refining…`
      : s.replayStatus === 'running' || !current ? 'Replaying…' : '');
    this.status.className = `status results-status${invalid ? ' error' : ''}`;
    this.status.title = this.status.textContent ?? '';
    if (!r) {
      setText(this.outcome, '');
      return;
    }
    const res = r.result;
    // Up to now as flown; the rest as planned: said so until the whole flight has been flown.
    const known = allKnown(r.tracking);
    const projected = !(flightOver(s, r) && known) && !['invalid-plan', 'version-mismatch', 'unsupported-start'].includes(res.outcome);
    const done = burnsDone(s);
    const bad = res.outcome !== 'completed' && !(res.outcome === 'atmosphere' && r.evaluation?.success);
    this.outcome.className = `outcome o-${res.outcome}${bad ? ' fail' : ''}${current ? '' : ' stale'}`;
    this.outcome.innerHTML = `<b>${projected ? 'Projected: ' : ''}${esc(OUTCOME_TEXT[res.outcome] ?? res.outcome)}</b> ${res.reason ? `<span>${esc(res.reason)}</span>` : ''}`;
    const fin = finalOrbit(s, bodyName);
    const evObjs = r.evaluation?.objectives ?? [];
    const v = verdict(s, r);
    const met = doneNow(s, r);
    const marks = evObjs.map((o, i) => objectiveMark(o.ok, v, met[i].all));
    const evidence = (o: (typeof evObjs)[number], i: number) => {
      const parts = partsOf(o.objective, o, r, s);
      return (parts ? partRows(parts, v, met[i]) : el('small', {}, ...detailOf(o, r.evaluation!, s, met[i].all))).outerHTML;
    };
    this.evidence.innerHTML = (fin ? `<div class="kv final-orbit"><span>Final orbit (${projected ? 'projected' : 'end of flight'})</span><b>${esc(fin)}</b></div>` : '') +
      (evObjs.length ? `<ul class="evidence-list">${evObjs.map((o, i) => `<li class="${marks[i].cls}">${markElement(marks[i]).outerHTML} <b>${esc(objectiveHeading(o.objective))}</b> ${evidence(o, i)}</li>`).join('')}</ul>` : '');
    const b = budget(r.plan);
    const rows = stageRows(r.plan);
    const staged = rows.length > 1;
    const sc = r.plan.spacecraft;
    const { propellant: scLeft, deltaV: remaining } = spacecraftLeft(r);
    const stageLines = staged ? res.stages.map((x) => {
      const row = rows[x.stage];
      const fate = x.droppedInAscent ? 'dropped in the ascent' : x.separatedAt !== null ? `separated ${timeHtml(x.separatedAt)}` : 'to the end';
      const orbit = res.ascent && res.ascent.upperStage === x.stage ? ' · reached orbit' : '';
      const ss = stageStyle(x.stage, !!row?.isSpacecraft, row?.tag);
      return `<div class="kv stage-line"><span><span class="nstage" style="--stage:${ss.color}">${esc(ss.tag)}</span> ${esc(row?.name ?? '')}</span><b>Δv ${fmtDv(x.deltaV)}${x.ascentDeltaV > 0 && x.ascentDeltaV < x.deltaV - 0.05 ? ` (ascent ${fmtDv(x.ascentDeltaV)})` : ''} · ${fmtKg(x.propellantUsed)} used · ${fmtKg(x.propellantLeft)} left · ${fate}${orbit}</b></div>`;
    }).join('') : '';
    this.table.innerHTML =
      (res.launch ? `<div class="kv"><span>Orbit insertion (replay)</span><b>${timeHtml(res.launch.t - r.plan.epoch)}${res.launch.inclinationDeg !== undefined ? ` · inclination ${res.launch.inclinationDeg.toFixed(2)}°` : ''}</b></div>` : '') +
      (res.ascent
        ? `<div class="kv dv-total"><span>Δv total (${projected ? 'projected' : 'ranked'})</span><b>${fmtDvFine(res.totalDeltaV)}</b></div>` +
          `<div class="kv"><span>= ascent + flown</span><b>${fmtDv(res.ascent.deltaV)} + ${fmtDv(res.deltaV)}</b></div>`
        : `<div class="kv dv-total"><span>Δv ${projected ? 'used (projected)' : 'used (replay)'}</span><b>${fmtDv(res.totalDeltaV)}</b></div>`) +
      `<div class="kv"><span>Δv requested (spacecraft nodes)</span><b>${fmtDv(b.requested)}</b></div>` +
      `<div class="kv"><span>Spacecraft Δv remaining (E1)</span><b>${fmtDv(remaining)}</b></div>` +
      `<div class="kv"><span>Spacecraft propellant</span><b>${fmtKg(sc.wetMass - sc.dryMass - scLeft)} used · ${fmtKg(scLeft)} left</b></div>` +
      stageLines +
      `<div class="kv"><span>Time in flight</span><b>${esc(formatMet(res.elapsed, 0).replace(/^T[+−]/, ''))}</b></div>` +
      `<div class="kv"><span>Ended</span><b>${Number.isFinite(res.finalT) ? timeHtml(res.finalT - r.plan.epoch) : '—'}</b></div>`;
    foldNote(this.budget, `${fmtDv(res.totalDeltaV)} ${projected ? 'projected' : 'used'}`);
    foldNote(this.record, known ? `digest ${res.digest.slice(0, 8)}…` : 'estimate');
    const nodes = nodesOf(r.plan);
    hydrateTimes(this.table);
    this.burns.innerHTML = res.burns.length
      ? `<tr><th>#</th><th>planned</th><th>flown</th><th>time</th><th>prop.</th></tr>` +
        res.burns.map((x, i) => `<tr class="${i < done ? 'flown' : 'ahead'}"><td>${i + 1}</td><td>${fmtDvFine(dvMagnitude(nodes[i]?.node.dv ?? [0, 0, 0]))}</td><td>${i < done ? fmtDvFine(x.deltaV) : '—'}</td><td>${x.burnTime.toFixed(1)} s</td><td>${fmtKg(x.propellant)}</td></tr>`).join('')
      : '';
    // The digest of an estimate is no flight's: the true one is shown once tracking has settled every burn.
    setText(this.digest, `${known ? `digest ${res.digest}` : 'estimate (digest once tracking has settled)'} · ${res.steps} steps · replay ${r.replayMs.toFixed(0)} ms · edit→redraw ${r.latencyMs.toFixed(0)} ms`);
  }
}

// ---------------------------------------------------------------------------

/** A control of a list row, whose click does not select the row. */
function apart<T extends HTMLElement>(e: T, label: string): T {
  e.setAttribute('aria-label', label);
  e.addEventListener('click', (x) => x.stopPropagation());
  e.ondblclick = (x) => x.stopPropagation();
  e.addEventListener('keydown', (x) => x.stopPropagation());
  return e;
}

/** The checkbox of a burn: ticked, a click disables it; else a click enables it. The burn moves to a row with the other. */
function burnCheck(on: boolean, label: string, title: string, f: () => void): HTMLInputElement {
  const b = apart(checkbox({ checked: on, title }), label);
  b.onchange = () => {
    b.checked = on; // (this row stays, for the burn that takes its place)
    f();
  };
  return b;
}

/** The cross that deletes. */
function deleteCross(label: string, title: string, f: () => void): HTMLButtonElement {
  const b = apart(el('button', { className: 'ui-btn icon nact-btn', type: 'button', title }, '✕'), label);
  b.onclick = f;
  return b;
}

interface BurnRow {
  el: HTMLElement;
  on: HTMLElement | null;
  name: HTMLElement;
  met: HTMLElement;
  dv: HTMLElement;
  state: HTMLElement;
  del: HTMLElement;
  err: HTMLElement;
}

/** One line of the burn list, its cells in the list's columns: on / off, number, stage, name, time, delta-v, state, delete; its problems go under them. */
function burnRow(idx: string, chip: HTMLElement | null, on: HTMLElement | null, del: HTMLElement): BurnRow {
  const cell = (className: string) => el('span', { className });
  const [name, met, dv, state] = [cell('nname'), cell('nmet'), cell('ndv'), cell('nstate')];
  const err = el('div', { className: 'nerr', hidden: true });
  const row = el('div', { className: 'node-row' }, el('span', { className: 'non' }, on), el('span', { className: 'nidx', textContent: idx }), chip ?? cell('nchip'), name, met, dv, state, el('span', { className: 'ndel' }, del), err);
  return { el: row, on, name, met, dv, state, del, err };
}

/** A line of the burn list that others fold under. */
function foldRow(cls: string, toggle: () => void) {
  const [name, met, dv] = ['nname', 'nmet', 'ndv'].map((className) => el('span', { className }));
  const root = el('div', { className: `node-row fold-row ${cls}` }, el('span', { className: 'nfold', ariaHidden: 'true' }), name, met, dv);
  root.onclick = (e) => { if (!(e.target as Element).closest('.time-toggle')) toggle(); };
  activatable(root);
  return {
    set(text: string, t: number | null, sum: string, open: boolean, wrong: boolean, count?: Parameters<typeof setTimeEl>[3]): HTMLElement {
      setText(name, text);
      name.title = text;
      if (t !== null) setTimeEl(met, t, 0, count);
      setText(dv, sum);
      root.setAttribute('aria-expanded', String(open));
      root.setAttribute('aria-label', `${text}, ${sum}${wrong ? ', with a problem' : ''}`);
      root.classList.toggle('invalid', wrong);
      return root;
    },
  };
}

/** A clickable row reachable and operable from the keyboard. */
function activatable(e: HTMLElement, label?: string): void {
  e.tabIndex = 0;
  e.setAttribute('role', 'button');
  if (label) e.setAttribute('aria-label', label);
  e.addEventListener('keydown', (k) => {
    if ((k.key === 'Enter' || k.key === ' ') && k.target === e) {
      k.preventDefault();
      e.click();
    }
  });
}
