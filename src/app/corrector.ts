/**
 * The corrector on a burn still ahead: work out its direction, length and start so the flight passes a body as asked, put
 * it in the plan, and say what came of it. Shared by the planner's Refine and the Burns window's "Aim for a flyby…".
 * (What a burn already flown missed by takes a new burn: course-ui.ts.) The calculation is planner-core.ts's.
 */
import type { Aim } from './aims';
import { withAim } from './aims';
import { el, esc } from './dom';
import type { Editor } from './editor';
import { burnsIgnited, pastChange } from './flight';
import { errorCount, planErrors, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { nodesOf, splitAcrossSeparation } from './nodes';
import { BODIES } from './physics';
import { button, type Stale } from './planner-widgets';
import type { FlybyTarget, FromPlanner, StageReport, ToPlanner } from './protocol';
import type { AppState, Store } from './store';
import { DAY } from './time';
import { plannerDate } from './timefmt';
import { lowPassHtml } from './low-pass';
import { flownTolerance } from './transfer';
import { convertText, fromSurface } from './units';
import { stageRows } from './vehicle';

type Correction = Extract<FromPlanner, { type: 'correct' }>;
export type CorrectJob = Omit<Extract<ToPlanner, { type: 'correct' }>, 'id'>;
/** Run the job over an ephemeris span; null when canceled. */
export type RunCorrection = (job: CorrectJob, ta: number, tb: number) => Promise<Correction | null>;

export interface CorrectOptions {
  /** How a date in the report is written (HTML; absolute seconds). */
  date?(t: number): string;
  /** Leave the selection alone if it moved to another burn while this ran. */
  keepSelection?: boolean;
  /** Work it out again for burn `b` (a result gone stale), in place of calling `correct` again. */
  again?(b: number): void;
  /** The burn was split across a separation: `first` is its first part, which is then selected. */
  split?(first: number): void;
}

export interface CorrectorHost {
  /** Have the map show a burn just put in the plan. */
  showBurn(i: number): void;
  /** The corrector's stages, as an HTML table. */
  stageTable(stages: StageReport[]): string;
  /** Plan a new burn for a pass that a burn already flown misses. */
  correctCourse(a: Aim): void;
}

/** The outcome in a line or two; what bears it out is folded away, unless something is wrong. `ms`: the whole wait. */
function correctionSummary(r: Extract<FromPlanner, { type: 'correct' }>, body: string, want: number, applied: boolean, ms: number, date: (t: number) => string, stages: string): string {
  const name = BODIES.find((b) => b.id === body)?.name ?? body;
  const more = (html: string) => `<details class="ui-fold"><summary>Details</summary>${html}${stages}<div class="hint">${(r.ms / 1000).toFixed(2)} s in the worker, ${(ms / 1000).toFixed(2)} s including ephemeris.${applied ? ' The pass is remembered: after the burn has fired, Correct course aims for it again.' : ''}</div></details>`;
  if (!r.ok) return `<div class="pl-fail">${esc(convertText(r.message, body))}</div>${more('')}`;
  const flown = asFlown(r.measured, r.onTarget, body, want, date);
  return (
    `<div class="pl-ok">Burn designed: the exact flight passes ${esc(name)} at ${r.predicted !== null ? `<b>${esc(fromSurface(r.predicted, body))}</b>` : '—'} (requested ${esc(fromSurface(want, body))}).${r.message.includes('not applied') ? ` ${esc(r.message)}` : ''}</div>` +
    (r.onTarget ? more(flown) : flown + more(''))
  );
}

/** The verdict on the flight as flown (with every burn's execution error), from the scoring replay. */
function asFlown(m: Extract<FromPlanner, { type: 'correct' }>['measured'], hit: boolean, body: string, want: number, date: (t: number) => string): string {
  const name = BODIES.find((b) => b.id === body)?.name ?? body;
  if (!m) return `<div class="pl-fail pl-flown" data-on-target="false">With the burns flown so far as they went and the rest as planned, the replay shows no approach to ${esc(name)}.</div>`;
  const where = `<b>${esc(fromSurface(m.altitude, body))}</b> at ${date(m.t)}, ${(m.speed / 1e3).toFixed(2)} km/s${m.impact ? ' — enters the atmosphere or impacts' : ''}`;
  return hit
    ? `<div class="pl-ok pl-flown" data-on-target="true">With the burns flown so far as they went and the rest as planned: closest approach ${where}. On target (within ${(flownTolerance(want) / 1e3).toFixed(0)} km). Each burn's small random error comes when it fires; correct the miss after that. Replay outcome: ${esc(m.outcome)}.</div>`
    : `<div class="pl-fail pl-flown" data-on-target="false">With the burns flown so far as they went and the rest as planned, the closest approach is ${where}: not on target. Once the burns flown are well known, correct the course.</div>`;
}

export class Corrector {
  constructor(private readonly store: Store<AppState>, private readonly editor: Editor, private readonly host: CorrectorHost) {}

  /** A mission caps the plan duration; the planner may have extended it to reach the encounter. */
  within(plan: MissionPlan): MissionPlan {
    const def = missionById(this.store.get().missionId)?.def;
    return def && plan.duration > def.maxDuration ? { ...plan, duration: def.maxDuration } : plan;
  }

  /** The first validation problem of a plan (plan layer, with the ascent's staging), or null. */
  refusal(plan: MissionPlan): string | null {
    const e = planErrors(plan);
    if (errorCount(e) === 0) return pastChange(this.store.get(), { ...plan, now: this.store.get().plan.now });
    return [...e.plan, ...[...e.burns.values()].flat(), ...[...e.separations.values()].flat()][0] ?? 'invalid plan';
  }

  /** "Split across a separation": a button that applies the split plan (validated first) and selects burn `select`. */
  offerSplit(stale: Stale, plan: MissionPlan, after: () => void, select: number | null = null, again = 'Refine the first burn to aim it again.'): void {
    const out = stale.out;
    const from = this.store.get().plan;
    const why = this.refusal(plan);
    if (why) {
      out.append(el('div', { className: 'pl-fail', textContent: `A split across a separation would not be valid either (${why}).` }));
      return;
    }
    const b = button('✂ Split across a separation (the next stage finishes)', () => {
      if (this.store.get().plan !== from) {
        out.append(el('div', { className: 'pl-fail', textContent: 'Not split: the plan has changed since.' }));
        return;
      }
      this.editor.replacePlan(plan, select);
      after();
      stale.of(this.store.get().plan);
      b.disabled = true;
      out.append(el('div', { className: 'pl-ok', textContent: 'Split: the stage burns what it has, separates one second after cutoff, and the next stage flies the rest in the same direction. ' + again }));
    }, 'split-btn');
    out.append(b);
  }

  /**
   * Work out burn `burn` for the pass `target` and put it in the plan. The burn is the plan's as it is now: if the plan
   * is edited while this runs nothing is applied, so the result can only land on the burn it was asked for.
   */
  async correct(burn: number, target: FlybyTarget, stale: Stale, run: RunCorrection, o: CorrectOptions = {}): Promise<void> {
    const { body, altitude, theta } = target;
    const tArr = target.tArr ?? null;
    const date = o.date ?? ((t: number) => esc(plannerDate(t)));
    const out = stale.out;
    stale.clear();
    const before = this.store.get().plan;
    delete out.dataset.ok;
    if (!before.burns[burn]) {
      out.innerHTML = '<div class="pl-fail">No such burn.</div>';
      return;
    }
    if (burn < burnsIgnited(before)) {
      // A flown burn cannot be changed; what it missed by can be corrected.
      out.innerHTML = `<div class="hint">Burn #${burn + 1} has been flown. A new burn can still correct what it missed by.</div>`;
      const go = button('Correct course…', () => this.host.correctCourse({ body, altitude, theta: Number.isFinite(theta) ? theta : null, t: tArr ?? NaN }));
      out.append(el('div', { className: 'pl-row' }, go));
      return;
    }
    if (!(altitude >= 0)) {
      out.innerHTML = '<div class="pl-fail">Give a closest-approach altitude of 0 km or more.</div>';
      return;
    }
    if (theta !== null && !Number.isFinite(theta)) {
      out.innerHTML = '<div class="pl-fail">Give a pass side angle in degrees (0 prograde, 90 south, 180 retrograde, 270 north).</div>';
      return;
    }
    const end = Math.max(before.epoch + before.duration, (tArr ?? 0) + 30 * DAY);
    const t0 = performance.now();
    out.innerHTML = '<div class="hint">Correcting…</div>';
    const r = await run({ type: 'correct', plan: before, missionId: this.store.get().missionId, burn, target: { body, altitude, theta, tArr } }, before.epoch, end).catch((e: Error) => {
      out.innerHTML = `<div class="pl-fail">${esc(e.message)}</div>`;
      return null;
    });
    if (!r) {
      if (!out.querySelector('.pl-fail')) out.innerHTML = '<div class="hint">Canceled; the plan is unchanged.</div>';
      return;
    }
    // Only apply if the plan has not been edited meanwhile.
    let applied: MissionPlan | null = null;
    let looking = true;
    if (r.ok && r.plan && this.store.get().plan === before) {
      const p = this.within(r.plan);
      const why = this.refusal(p);
      if (why) { r.ok = false; r.message = `The corrected burn was not applied: the plan would not be valid (${why}).`; }
      else {
        // (The selection may have moved to another burn meanwhile: `keepSelection` leaves it, and the view, there.)
        const selected = this.store.get().selectedNode;
        looking = !o.keepSelection || selected === burn;
        this.editor.replacePlan(p, looking ? burn : selected, r.measured ? withAim(this.store.get().aims, { body, altitude, theta: r.side, t: r.measured.t }) : undefined);
        applied = p;
      }
    } else if (r.ok) r.message += ' (not applied: the plan changed while the corrector ran)';
    out.innerHTML = lowPassHtml(body, altitude) + correctionSummary(r, body, altitude, !!applied, performance.now() - t0, date, this.host.stageTable(r.stages));
    if (applied && looking) this.host.showBurn(burn);
    out.dataset.measured = r.measured ? String(r.measured.altitude) : '';
    // ok: on target as flown (#171). A burn designed for the exact flight that misses as flown is applied, not ok.
    out.dataset.ok = String(r.ok && !!applied && r.onTarget);
    out.dataset.applied = String(!!applied);
    stale.of(this.store.get().plan, burn, o.again ?? ((b) => void this.correct(b, target, stale, run, o)));
    // The stage that fires it cannot complete the corrected burn: say so and offer the split.
    const info = applied ? nodesOf(applied)[burn] : undefined;
    if (applied && info?.short) {
      const rows = stageRows(applied);
      const sp = splitAcrossSeparation(applied, burn);
      out.append(el('div', { className: 'pl-fail', textContent: `${rows[info.stage]?.name ?? 'This stage'} runs dry before completing this burn${sp ? `: it has about ${sp.available.toFixed(0)} m/s of the ${(sp.available + sp.rest).toFixed(0)} m/s` : ''}.` }));
      if (sp) this.offerSplit(stale, this.within(sp.plan), () => o.split?.(sp.first), o.split ? sp.first : null, o.split && 'Aim the first burn again.');
    }
  }
}
