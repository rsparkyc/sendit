/** Searches for captures with the help of moons, held to what they once found: arrivals at Jupiter and at Neptune, and more starts never worse than fewer. */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { BODY_DATA, sourcedEphemeris } from './physics';
import { plannerCore } from './planner-core';
import { moonSystem, realCoaster, searchMoonCapture, startsOf, type MoonCaptureInput } from './planning-layer';

const engine = await loadTestCore();
const DAY = 86400;

describe.skipIf(!engine)('the cost of a capture with moons', () => {
  const core = engine!;
  if (engine) plannerCore(core, () => undefined, { core: 0 });
  const eph = sourcedEphemeris((k) => {
    core.ensureChunk(k);
    const c = core.chunk(k);
    if (!c) throw new Error(`no chunk ${k}`);
    return c;
  });
  const inputs = (body: string, t: number, vInf: [number, number, number], altitude: number, days: number): MoonCaptureInput =>
    ({ body, t, vInf, goal: { kind: 'planet', rp: null, ra: BODY_DATA.find((b) => b.id === body)!.referenceRadius + altitude }, longest: days * DAY });

  // The most each may take, m/s. The first and the third: what was found before many large first orbits crowded out the others (4,600 m/s then, #310).
  it.each([
    ['the chain by Venus and the Earth, 2033', inputs('jupiter', 1059584088.97, [-1557.7986, -5108.4882, -1993.1628], 990e6, 900), 819],
    // (The owner's: chain-flight.test.ts, flown on Falcon 9. 747 when it was put here.)
    ['Venus, Earth, 2:1 return, 2032', inputs('jupiter', 1028456444.577, [-4624.5961, -3354.3094, -1303.4699], 990e6, 900), 800],
    ['Venus, Earth, Earth, 2035', inputs('jupiter', 1126474537.614, [4360.8615, -3534.4011, -2050.2309], 990e6, 900), 971],
    ['Neptune, 2038', inputs('neptune', 1199232064, [3598.1, 1803.3, 782.0], 1e9, 900), 1000],
  ])('%s', (_, input, most) => {
    const [best] = searchMoonCapture(eph, BODY_DATA, input, realCoaster(eph, moonSystem(eph, BODY_DATA, input.body, input.t))).found;
    expect(best.dv).toBeLessThanOrEqual(most);
    expect(best.time).toBeLessThanOrEqual(input.longest);
  }, 120_000);

  it('is never worse for more ways to begin', () => {
    const input = inputs('jupiter', 1126474537.614, [4360.8615, -3534.4011, -2050.2309], 990e6, 400);
    const s = moonSystem(eph, BODY_DATA, input.body, input.t);
    const by = realCoaster(eph, s);
    const starts = startsOf(eph, s, input, by);
    const f = (some: typeof starts) => searchMoonCapture(eph, BODY_DATA, { ...input, starts: some }, by).found[0]?.f ?? Infinity;
    const groups = [...new Set(starts.map((q) => q.group))];
    expect(groups.length).toBeGreaterThan(2);
    const all = f(starts);
    for (const g of groups) expect(all).toBeLessThanOrEqual(f(starts.filter((q) => q.group === g)) + 1e-6);
  }, 120_000);
});
