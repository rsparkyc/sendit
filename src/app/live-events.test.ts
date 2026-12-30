/** The markers of a drag preview, found on the page (live-events.ts), against the events the core finds in the full replay of the same plan. */
import { describe, expect, it } from 'vitest';
import { defaultSite, flownSolution } from '../../test/helpers/campaign-solutions';
import { CAMPAIGN } from '../mission/campaign';
import { ATMOSPHERE_HEIGHT } from '../mission/world';
import { sandboxSpheres } from './core-ascent';
import { loadTestCore } from './core-test-module';
import { LiveEvents, previewEvents } from './live-events';
import { WORLD_FINGERPRINT, type MissionPlan, type TrajectoryEvent } from './mission-layer';
import { MISSIONS } from './missions';
import { BODIES, sourcedEphemeris } from './physics';

const bodies = BODIES.map((b) => ({ id: b.id, refRadius: b.refRadius, atmosphere: ATMOSPHERE_HEIGHT[b.id] ?? 0 }));

it('keeps the events of the line before and after the part that is drawn anew', () => {
  const e = (t: number, distance: number) => ({ t, distance }) as TrajectoryEvent;
  const shown = [e(1, 0), e(5, 0), e(7, 0), e(9, 0), e(11, 0)], at = (x: TrajectoryEvent[]) => x.map((y) => [y.t, y.distance]);
  expect(at(previewEvents(shown, 5, [e(6, 1), e(8, 1)], 10))).toEqual([[1, 0], [5, 0], [6, 1], [8, 1], [11, 0]]);
  // Of a flight whose first part is not drawn (a newer one's is), and one that is flown to its end.
  expect(at(previewEvents(shown, 7, [e(6, 1), e(8, 1)], Infinity))).toEqual([[1, 0], [5, 0], [7, 0], [8, 1]]);
});

const engine = await loadTestCore();
describe.skipIf(!engine)('against the core', () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  const soi = new Map(sandboxSpheres()!.map((x) => [x.body, x.radius]));
  /** As the map asks: what the event list would show. */
  const reach = BODIES.map((b) => 10 * (soi.get(b.id) ?? Infinity));
  /** The preview of `plan` from its burn k on, in slices, as the page gets it. */
  const live = (base: MissionPlan, plan: MissionPlan, k: number, id: string, perStep: number, slice: number) => {
    const def = CAMPAIGN.find((m) => m.id === id) ?? null;
    const spheres = def ? def.spheres ?? [] : sandboxSpheres()!;
    engine!.replayFull(base, id, def, perStep);
    const from = engine!.previewBegin(plan, k, perStep);
    if (from === null) return null;
    const x = new LiveEvents(bodies, (t, which, p, v) => { eph.evaluateBodies(t, which, p, v); return true; });
    x.begin(null, reach);
    let end = from;
    for (;;) {
      const r = engine!.previewStep(slice)!;
      end = r.t;
      x.add(r.samples, spheres, r.done && end < plan.epoch + plan.duration - 1e-3);
      if (r.done) break;
    }
    return { from, end, events: x.events };
  };
  const cases = ['plane-change', 'geo-from-leo', 'lunar-flyby', 'lunar-orbit', 'earth-escape'].flatMap((id) => {
    const m = MISSIONS.find((x) => x.id === id)?.def;
    if (!m) return [];
    const plan = flownSolution(m, defaultSite(m), WORLD_FINGERPRINT);
    // Also in the sandbox, which reports every sphere of influence.
    return [{ name: id, plan, missionId: id }, { name: `${id} (sandbox)`, plan, missionId: 'sandbox' }];
  });
  const grown = (p: MissionPlan, k: number, by: number): MissionPlan => ({ ...p, burns: p.burns.map((b, j) => (j === k ? { ...b, start: b.start - (b.duration * by) / 2, duration: b.duration * (1 + by) } : b)) });

  it('finds the same ones, body by body, to a fraction of the km shown', () => {
    let checked = 0, ends = 0, worst = 0, far = 0;
    for (const c of cases) {
      const def = CAMPAIGN.find((m) => m.id === c.missionId) ?? null;
      c.plan.burns.forEach((_, k) => {
        for (const by of [0.1, -0.2]) for (const perStep of [2, 12]) {
          const plan = grown(c.plan, k, by);
          const got = live(c.plan, plan, k, c.missionId, perStep, 40);
          if (!got) continue;
          const full = engine!.replayFull(plan, c.missionId, def, perStep).result;
          if (full.outcome === 'invalid-plan') continue;
          const name = `${c.name} burn ${k} ${by} ${perStep}`;
          const landed = full.finalT < plan.epoch + plan.duration - 1e-3;
          // (The first sample starts the search; a crossing found at the flight's end may be a step off, and the preview goes on to that step's end.)
          const stop = landed ? full.finalT - 1 : Infinity;
          const pick = (l: readonly TrajectoryEvent[]) => l.filter((e) => e.t > got.from + 3600 && e.t < stop && e.kind !== 'atmosphere-exit' && e.distance < reach[BODIES.findIndex((b) => b.id === e.body)]);
          for (const b of BODIES) {
            // (Two bodies' events moments apart may come in the other order.)
            const want = pick(full.events).filter((e) => e.body === b.id), have = pick(got.events).filter((e) => e.body === b.id);
            expect(have.map((e) => e.kind), `${name} ${b.id}`).toEqual(want.map((e) => e.kind));
            want.forEach((e, i) => {
              const off = Math.abs(have[i].distance - e.distance);
              if (e.distance < 1e9) worst = Math.max(worst, off);
              else far = Math.max(far, off / e.distance);
              checked++;
            });
          }
          if (landed) {
            expect(got.events.at(-1)!.body, name).toBe(full.events.at(-1)!.body);
            ends++;
          }
        }
      });
    }
    expect(checked).toBeGreaterThan(100);
    expect(ends).toBeGreaterThan(0);
    expect(worst, 'm, near a body').toBeLessThan(500);
    expect(far, 'of the distance, elsewhere').toBeLessThan(5e-6);
  }, 170_000);
});
