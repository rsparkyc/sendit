/** What is said of the orbits explored once there are dates, and which dates those are. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keptText } from './explored-text';
import type { ChainResult, LegSpec, Orbit, RoutePlan } from './planning-layer';
import { RouteDates, type DatesJob, type FoundDates, type ToRouteWorker } from './route-dates';
import { systemView } from './system-view';

const AU = 149_597_870_700;
const { look, mu } = systemView();
const o = (rp: number, ra: number): Orbit => ({ rp: rp * AU, ra: ra * AU });
/** A result with these legs, each leaving from its closest distance. */
const flown = (...orbits: Orbit[]) => ({ ok: true, states: orbits.map(({ rp }) => [rp, 0, 0, 0, 0, 0]), legs: orbits.map(({ rp, ra }) => ({ v1: [0, Math.sqrt(mu * (2 / rp - 2 / (rp + ra))), 0] })) }) as unknown as ChainResult;
const plan = (...orbits: Orbit[]): RoutePlan => ({ stops: [], legs: orbits.map(() => ({ tof: 1, resonance: null, crank: 0, revs: 0 })), orbits });
const auto = (n: number): LegSpec[] => Array.from({ length: n }, () => ({ type: 'auto' }));

describe('what became of the orbits explored', () => {
  const asked = [o(0.52, 1), o(0.25, 0.74), o(0.24, 0.73)];

  it('near: it says so, and which legs go around more often for it', () => {
    const near = flown(o(0.51, 1.01), o(0.26, 0.75), o(0.25, 0.8));
    expect(keptText(look, plan(...asked), { result: near, legs: auto(3) }, mu)).toBe('Every leg is near the orbit you explored.');
    expect(keptText(look, plan(...asked), { result: near, legs: [{}, { revs: 2 }, {}] }, mu)).toBe('Every leg is near the orbit you explored; leg 2 goes around it more often, until the next stop is there.');
    expect(keptText(look, plan(...asked), { result: near, legs: [{}, { revs: 2 }, { revs: 1 }] }, mu)).toContain('legs 2 and 3 go around it more often');
  });

  it('not near: that these are the cheapest, that the orbits differ, and how', () => {
    expect(keptText(look, plan(...asked), { result: flown(asked[0], o(0.46, 0.94), o(0.47, 1)), legs: auto(3) }, mu))
      .toBe('No dates were found that keep near the orbits you explored, so these are the cheapest, and the orbits differ: leg 2 is 0.46 × 0.94 AU, explored 0.25 × 0.74 AU; leg 3 is 0.47 × 1.00 AU, explored 0.24 × 0.73 AU.');
    const five = Array.from({ length: 5 }, () => o(0.25, 0.74));
    expect(keptText(look, plan(...five), { result: flown(...five.map(() => o(0.46, 0.94))), legs: auto(5) }, mu)).toMatch(/leg 3 is [^;]*; and 2 more\.$/);
  });
});

describe('the searches for it, one after the other', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** What each of the tries finds, to what is taken: its number, and how many were begun. */
  async function taken(...finds: Pick<FoundDates, 'flyable' | 'near'>[]): Promise<[number, boolean, number]> {
    let begun = 0;
    vi.stubGlobal('Worker', class {
      onmessage: ((e: unknown) => void) | null = null;
      postMessage({ task }: ToRouteWorker) { begun++; const dates = finds[(task as unknown as { search: number }).search]; queueMicrotask(() => this.onmessage!({ data: { dates } })); }
      terminate() {}
    });
    const d = new RouteDates({ chunkIndex: () => 0, chunk: () => null } as never, { require: () => ({ ready: Promise.resolve(), release() {} }) } as never, 1);
    const got: FoundDates[] = [];
    await d.dates([{ seq: [], legs: [], tries: finds.map((_, i) => ({ search: i, over: [0, 1] })) } as unknown as DatesJob], (_, f) => got.push(f));
    expect(got).toHaveLength(1);
    return [got[0].at, got[0].flyable, begun];
  }
  const none = { flyable: false, near: false }, off = { flyable: true, near: false }, good = { flyable: true, near: true };

  it('ends with the first dates that can be flown and are near; else with the cheapest', async () => {
    expect(await taken(good, good)).toEqual([0, true, 1]);
    expect(await taken(off, good, good)).toEqual([1, true, 2]);
    expect(await taken(off, none, good, good)).toEqual([2, true, 3]);
    // Nothing for the cheapest, but something was there before: that.
    expect(await taken(off, none, none, none)).toEqual([0, true, 4]);
    expect(await taken(none, { flyable: false, near: true })).toEqual([1, false, 2]);
  });
});
