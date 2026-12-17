/**
 * Issue #179: the uncertainty cone contains the flight actually flown. For a few plans (a plane change, a
 * lunar flyby with its trims, the flyby's injection alone as a sandbox plan, and a lunar orbit), each burn's
 * cone is flown as the replay worker flies it (CONE_SAMPLES fixed draws: the error box's 8 corners, then its
 * centre), and the actual flight (the scoring replay, with the plan's own errors) is checked against the cone
 * as drawn: at matched times, inside the convex hull of the cone's flights projected along several view
 * directions (paths.ts coneExcess). The cone is exact in the linear regime (0.1% allowed for the linearisation);
 * a close lunar encounter bends it, and those cases' measured excess is pinned in their tolerance. The worst
 * excess per cone is printed.
 *
 * Flies in the Rust core: skipped without a module (core-test-module.ts).
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { CAMPAIGN, REPLAY_SAMPLE_STRIDE, WORLD_FINGERPRINT, type MissionPlan } from '../src/app/mission-layer';
import { coneExcess } from '../src/app/paths';
import { solutionPlan } from './helpers/campaign-solutions';

const engine = await loadTestCore();
/** As the replay worker (replay-worker.ts CONE_SAMPLES, coneEnd; not imported: it is a worker module). */
const CONE_SAMPLES = 9;
function coneEnd(plan: MissionPlan, k: number, finalT: number): number {
  const next = plan.burns[k + 1];
  return Math.min(finalT, next ? plan.epoch + next.start : plan.epoch + plan.duration);
}

/** Position at t from replay samples (REPLAY_SAMPLE_STRIDE each: t, position, velocity, ...), cubic Hermite. */
function at(x: Float64Array, t: number, hint: { k: number }): number[] | null {
  const S = REPLAY_SAMPLE_STRIDE, n = x.length / S;
  if (n < 2 || t < x[0] || t > x[(n - 1) * S]) return null;
  let k = Math.min(hint.k, n - 2);
  if (x[k * S] > t) k = 0;
  while (k < n - 2 && x[(k + 1) * S] < t) k++;
  hint.k = k;
  const a = k * S, b = (k + 1) * S, h = x[b] - x[a];
  if (!(h > 0)) return [x[a + 1], x[a + 2], x[a + 3]];
  const s = (t - x[a]) / h, s2 = s * s, s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
  return [0, 1, 2].map((c) => h00 * x[a + 1 + c] + h10 * h * x[a + 4 + c] + h01 * x[b + 1 + c] + h11 * h * x[b + 4 + c]);
}

const VIEWS = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.577, 0.577, 0.577], [0.707, -0.707, 0], [0, 0.6, -0.8]];

/** Worst excess of the actual flight outside burn k's cone (share of the cone's width, and metres), and when. */
function worst(plan: MissionPlan, missionId: string, k: number): { excess: number; metres: number; at: number } {
  const def = CAMPAIGN.find((m) => m.id === missionId) ?? null;
  const full = engine!.replayFull(plan, missionId, def, 6);
  const tStop = coneEnd(plan, k, full.result.finalT);
  const flights: Float64Array[] = [];
  for (let s = 0; s < CONE_SAMPLES; s++) {
    const x = engine!.cone(plan, k, s, tStop, 20_000, 4);
    expect(x, `burn ${k} sample ${s}`).not.toBeNull();
    flights.push(x!); // corners 0..7, centre 8 (last), as coneRings lays a ring out
  }
  // Rings at the centre flight's times after the burn's end (matched times, as coneRings, but interpolated with
  // the samples' velocities: linear chords of a low orbit are off by more than a fresh cone is wide).
  const S = REPLAY_SAMPLE_STRIDE, c = flights[8];
  const t0 = plan.epoch + plan.burns[k].start + plan.burns[k].duration;
  const ts: number[] = [];
  for (let i = 0; i < c.length / S; i++) if (c[i * S] > t0) ts.push(c[i * S]);
  const hints = flights.map(() => ({ k: 0 })), ha = { k: 0 };
  const times: number[] = [], pts: number[] = [], act: number[][] = [];
  for (const t of ts) {
    const ring = flights.map((f, j) => at(f, t, hints[j]));
    const p = at(full.samples, t, ha);
    if (!p || ring.some((r) => !r)) continue;
    times.push(t);
    for (const r of ring) pts.push(...r!);
    act.push(p);
  }
  const rings = { times: Float64Array.from(times), points: Float64Array.from(pts), perRing: CONE_SAMPLES };
  let excess = 0, metres = 0, when = NaN;
  for (let i = 0; i < times.length; i++) {
    for (const v of VIEWS) {
      const n = Math.hypot(v[0], v[1], v[2]);
      const e = coneExcess(rings, times[i], act[i], v.map((x) => x / n));
      if (e === null || e <= excess) continue;
      excess = e;
      when = times[i] - plan.epoch;
      // The cone's width there (largest distance between its points), to give the excess in metres.
      let d = 0;
      for (let a = 0; a < CONE_SAMPLES; a++) for (let b = a + 1; b < CONE_SAMPLES; b++) {
        const o = 3 * (CONE_SAMPLES * i);
        d = Math.max(d, Math.hypot(pts[o + 3 * a] - pts[o + 3 * b], pts[o + 3 * a + 1] - pts[o + 3 * b + 1], pts[o + 3 * a + 2] - pts[o + 3 * b + 2]));
      }
      metres = e * d;
    }
  }
  return { excess, metres, at: when };
}

describe.skipIf(!engine)('the uncertainty cone contains the actual flight (issue #179)', { timeout: 600_000 }, () => {
  const flyby = CAMPAIGN.find((m) => m.id === 'lunar-flyby')!;
  const cases: { name: string; plan: MissionPlan; missionId: string; tol: number }[] = [
    { name: 'plane change', plan: solutionPlan(CAMPAIGN.find((m) => m.id === 'plane-change')!, 'cape-canaveral', WORLD_FINGERPRINT), missionId: 'plane-change', tol: 0.001 },
    { name: 'lunar flyby with trims', plan: solutionPlan(flyby, 'cape-canaveral', WORLD_FINGERPRINT), missionId: 'lunar-flyby', tol: 0.001 },
    {
      name: 'lunar flyby injection alone (sandbox)',
      plan: (() => { const p = solutionPlan(flyby, 'tanegashima', WORLD_FINGERPRINT); return { ...p, burns: p.burns.slice(0, 1) }; })(),
      missionId: 'sandbox',
      // Untrimmed, the ±3.46σ corners scatter across the Moon's sphere of influence (a cone ~400,000 km wide
      // past the Moon): measured 1.9% (about 7,300 km) outside it, near T+88 h.
      tol: 0.03,
    },
    { name: 'lunar orbit', plan: solutionPlan(CAMPAIGN.find((m) => m.id === 'lunar-orbit')!, 'cape-canaveral', WORLD_FINGERPRINT), missionId: 'lunar-orbit',
      // The last trim, close to the Moon: measured 3.5% (about 28 km) outside, near T+98 h.
      tol: 0.05 },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const lines: string[] = [];
      let max = 0;
      for (let k = 0; k < c.plan.burns.length; k++) {
        const w = worst(c.plan, c.missionId, k);
        max = Math.max(max, w.excess);
        lines.push(`burn ${k}: ${(100 * w.excess).toFixed(3)}% of the cone's width${w.excess > 0 ? ` (${w.metres.toFixed(1)} m) at T+${(w.at / 3600).toFixed(2)} h` : ''}`);
      }
      console.log(`CONE ${c.name}: ${lines.join('; ')}`);
      expect(max, c.name).toBeLessThanOrEqual(c.tol);
    });
  }
});
