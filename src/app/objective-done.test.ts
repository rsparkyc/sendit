/** When a goal's mark turns green: one by one, as they are done and known, and never before (objective-done.ts). */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { flyEstimate, Tracker } from './estimate';
import { rewound } from './flight';
import { MISSIONS } from './missions';
import { WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { addNode } from './nodes';
import { doneNow } from './objective-done';
import { KNOWN } from './tracking';
import type { ReplayView } from './store';
import { defaultSite, flownSolution } from '../../test/helpers/campaign-solutions';

const EPOCH = 852_000_000;
const burn = (start: number, seed?: string) => ({ start, duration: 100, engine: 0, direction: [1, 0, 0], frame: { kind: 'orbital', body: 'earth' }, ...(seed ? { seed } : {}) });
const planOf = (...burns: unknown[]) => ({ epoch: EPOCH, duration: 1e6, start: { kind: 'state' }, burns }) as unknown as MissionPlan;
const venus = { kind: 'flyby', body: 'venus' }, dv = { kind: 'max-delta-v', max: 5000 }, days = { kind: 'max-time', max: 9e5 };
const flight = (plan: MissionPlan, objectives: unknown[], levels: number[] | null = null) =>
  ({ plan, result: { events: [], burns: [], finalT: EPOCH + 1e6 }, evaluation: { objectives }, tracking: levels && { times: [], end: 1e6, base: levels, levels, knownAt: null } }) as unknown as ReplayView;
const marks = (plan: MissionPlan, now: number | null, f: ReplayView) => doneNow({ plan, now }, f).map((d) => d.all);

describe('goals met at a moment, and the limits', () => {
  const objs = [{ objective: venus, ok: true, at: EPOCH + 50_000 }, { objective: dv, ok: true }, { objective: days, ok: true }];
  const one = planOf(burn(1000, 'a'));
  it('a flyby is done once it is behind now and the burns before it are known; the time with the last goal', () => {
    expect(marks(one, 49_000, flight(one, objs))).toEqual([false, true, false]);
    expect(marks(one, 51_000, flight(one, objs, [5]))).toEqual([false, false, false]);
    expect(marks(one, 51_000, flight(one, objs, [KNOWN]))).toEqual([true, true, true]);
    expect(marks(one, null, flight(one, objs))).toEqual([false, false, false]);
  });
  it('a burn ahead takes back the delta-v, not a flyby that has happened; nor does one flown after it whose error is open', () => {
    const next = planOf(burn(1000, 'a'), burn(80_000));
    expect(marks(next, 51_000, flight(next, objs))).toEqual([true, false, true]);
    const flown = planOf(burn(1000, 'a'), burn(80_000, 'b'));
    expect(marks(flown, 80_050, flight(flown, objs))).toEqual([true, false, true]); // still firing
    expect(marks(flown, 90_000, flight(flown, objs, [KNOWN, 3]))).toEqual([true, false, true]);
    expect(marks(flown, 90_000, flight(flown, objs, [3, 3]))).toEqual([false, false, false]);
  });
  it('a goal not met is never done, and a flight of another plan says nothing', () => {
    expect(marks(one, 60_000, flight(one, [{ objective: venus, ok: false }, { objective: dv, ok: false }, { objective: days, ok: false }]))).toEqual([false, false, false]);
    expect(marks(planOf(burn(1000, 'a')), 60_000, flight(one, objs))).toEqual([false, false, false]);
  });
});

const engine = await loadTestCore();
describe.skipIf(!engine)('geostationary, flown in the core', () => {
  const m = MISSIONS.find((x) => x.id === 'geo-from-leo')!;
  const full = flownSolution(m.def!, defaultSite(m.def!), WORLD_FINGERPRINT);
  const { now: _, ...rest } = full;
  void _;
  const tracker = new Tracker(engine!);
  /** The plan at `now`, its burns ignited by then flown, as the replay worker flies it. */
  const at = (now: number | null, plan: MissionPlan = rest) => {
    const burns = plan.burns.map((b, i) => { const { seed: _s, ...x } = b; void _s; return now !== null && b.start < now ? { ...x, seed: full.burns[i].seed! } : x; });
    const last = burns.filter((b) => 'seed' in b).at(-1);
    return fly({ ...plan, burns, ...(last ? { now: last.start } : {}) } as MissionPlan, now);
  };
  const fly = (plan: MissionPlan, now: number | null) => {
    const f = flyEstimate(engine!, plan, m.id, m.def!, now, tracker.at(plan, m.id, m.def!, now), 12);
    const view = { plan, result: f.flight.result, evaluation: f.flight.evaluation, tracking: f.tracking } as unknown as ReplayView;
    const objs = view.evaluation!.objectives;
    const d = doneNow({ plan, now }, view);
    const of = (kind: string) => d[objs.findIndex((o) => o.objective.kind === kind)];
    const orbit = objs.find((o) => o.objective.kind === 'orbit')!;
    const p = of('orbit').parts;
    // In the order of the panel: height, inclination, held, the orbit, delta-v, time.
    return { plan, view, orbit, marks: [p?.Height, p?.Inclination, p?.Held, of('orbit').all, of('max-delta-v').all, of('max-time').all].map((x) => (x ? '✓' : '●')).join('') };
  };
  const b = full.burns.at(-1)!, cutoff = b.start + b.duration;

  it('nothing before the last burn is over and known; then height, inclination and delta-v; then the rest with the last revolution', () => {
    expect(at(null).marks).toBe('●●●●●●');
    expect(at(1000).marks).toBe('●●●●●●'); // coasting, the burns ahead
    expect(at(b.start + b.duration / 2).marks).toBe('●●●●●●');
    const open = at(cutoff + 60);
    expect(open.view.tracking).not.toBeNull();
    expect(open.marks).toBe('●●●●●●');
    const known = open.view.tracking!.knownAt!;
    const done = at(known + 600).orbit.at! - full.epoch; // of the true flight, now that it is known
    expect(done - known).toBeGreaterThan(2 * 86164);
    // The moment tracking is done, in the first revolution, and until the last one is flown.
    for (const t of [known + 600, known + 86164, done - 600]) {
      const x = at(t);
      expect(x.view.tracking).toBeNull();
      expect(x.marks, `${t}`).toBe('✓✓●●✓●');
    }
    expect(at(done + 1).marks).toBe('✓✓✓✓✓✓');
  });

  it('a new burn, and a rewind to before the last one, take it back; the flight ending too soon does not', () => {
    const t = cutoff + 2 * 86164;
    const x = at(t);
    expect(x.marks).toBe('✓✓●●✓●');
    const more = addNode(x.plan, { t: t + 4000, dv: [0.5, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
    expect(fly(more, t).marks).toBe('●●●●●●');
    const back = rewound({ plan: x.plan, now: t }, b.start - 100);
    expect(fly(back.plan, back.now).marks).toBe('●●●●●●');
    const near = rewound({ plan: x.plan, now: t }, cutoff + 60);
    expect(fly(near.plan, near.now).marks).toBe('●●●●●●');
    // Two revolutions held is all this one has: they are in the right orbit all the same.
    const short = at(t, { ...rest, duration: t + 6 * 3600 });
    expect(short.orbit.ok).toBe(false);
    expect(short.marks).toBe('✓✓●●✓●');
  });
});
