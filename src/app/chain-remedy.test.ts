/**
 * What is said of a ship that cannot fly a chain, and what it is offered instead: each offer flown as it stands. The
 * owner's case: Falcon 9 with the sandbox's 30 t spacecraft, Earth to Jupiter by Venus, Earth, Earth and Mars.
 */
import { describe, expect, it } from 'vitest';
import { chainRunner, type ChainCase } from '../../test/helpers/chain-run';
import { captureBurn, defaultCapture, type CaptureOrbit } from './capture-orbit';
import type { CaptureNeed } from './chain-flight';
import { chainOutcome } from './chain-flight-view';
import { chainRemedies, leftForCapture, noneText, remediesFor, remedyButton, remedyTexts, type Needs, type Remedy } from './chain-remedy';
import { loadTestCore } from './core-test-module';
import { catalogStages } from './mission-layer';
import { initialPlan, missionById, SPACECRAFT_PRESETS } from './missions';
import { setStages } from './nodes';
import { BODY_DATA } from './physics';
import { memberOf, minFlybyAltitude, systemOf, systemsOf } from './planning-layer';

const engine = await loadTestCore();
const run = engine ? chainRunner(engine) : null!;
const craft = (id: string) => SPACECRAFT_PRESETS.find((c) => c.id === id)!.craft;
const on = (vehicle: string, top: string) => [...catalogStages(vehicle), craft(top)];
const text = (html: string) => html.replace(/<button.*?<\/button>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const DEG = Math.PI / 180;
const OWNER: Omit<ChainCase, 'stages'> = {
  name: 'owner', seq: ['earth', 'venus', 'earth', 'earth', 'mars', 'jupiter'], dates: ['2027-12-05', '2028-06-12', '2029-02-20', '2031-02-20', '2031-05-22', '2033-08-27'], search: 1,
  legs: [{}, {}, { resonance: { m: 2, n: 1 }, crank: 177 * DEG }, {}, {}], capture: { periapsis: 2000e3, apoapsis: 643e6 },
};
const JUPITER: Omit<ChainCase, 'stages'> = {
  name: 'Jupiter', seq: ['earth', 'venus', 'earth', 'earth', 'jupiter'], dates: ['2026-09-09', '2027-02-24', '2027-12-30', '2029-12-30', '2032-09-21'], search: 20,
  legs: [{}, {}, { resonance: { m: 2, n: 1 }, crank: 165 * DEG }, {}], capture: { periapsis: 2000e3, apoapsis: 643e6 },
};
const MARS: Omit<ChainCase, 'stages'> = { name: 'Mars', seq: ['earth', 'mars'], dates: ['2028-12-01', '2029-09-20'], capture: { periapsis: 500e3, apoapsis: 500e3 } };

/** The chain as a remedy has it, flown: in orbit where asked, no lower than is safe, with what it was said to take at most. */
async function flown(c: Omit<ChainCase, 'stages'>, r: Remedy) {
  const capture = r.capture === undefined ? c.capture! : r.capture;
  const { f, ch } = await run.fly({ ...c, capture, stages: [...(r.lower ?? []), r.craft] });
  expect(f.state, text(chainOutcome(f, true))).toBe('done');
  const last = f.rows.at(-1)!;
  if (!capture) return { f, ch, dv: 0 };
  expect(Math.abs(last.capture!.orbit.apoapsis / capture.apoapsis - 1)).toBeLessThan(0.01);
  expect(last.capture!.orbit.periapsis).toBeGreaterThan(minFlybyAltitude(BODY_DATA.find((b) => b.id === last.body)!));
  if (r.takes) expect(last.burn!.dv).toBeLessThan(r.takes);
  return { f, ch, dv: last.burn!.dv };
}

describe.skipIf(!engine)('a ship that cannot fly the chain: what is offered, flown', () => {
  it('the owner’s: the upper stage burned out under 30 t; a kick stage flies it as it is, the small probe with a looser orbit', async () => {
    const { f, ch } = await run.fly({ ...OWNER, stages: on('falcon-9', 'tli-stage') });
    expect(ch.result.totalDv).toBeCloseTo(8020, -1);
    const said = text(chainOutcome(f, true));
    expect(said).toMatch(/^Falls short at leg 1, Earth → Venus\. The departure takes 4,57\d m\/s, and the spacecraft has 3,3\d\d m\/s\. The Falcon 9 Block 5 upper stage burned out getting this spacecraft to orbit, and the spacecraft spent 6\d\d m\/s finishing the climb\. Choose the spacecraft preset “Interplanetary probe” and capture into 2,000 × 2,000,000 km alt: 1,29\d m\/s \(up to 1,7\d\d m\/s with so small an engine\)\. The orbit asked for takes 3,089 m\/s, and that ship has [12],\d{3} m\/s left for it after the departure\. To keep the orbit of 2,000 × 643,000 km alt, choose the spacecraft preset “Hydrolox kick stage”: it has about 9,793 m\/s in all\. Nothing was applied; the plan is unchanged\.$/);
    const remedies = chainRemedies(f, true);
    expect(remedies.map(remedyButton)).toEqual(['Change ship and capture', 'Change ship']);
    expect(chainOutcome(f, true).match(/data-remedy="\d"/g)).toHaveLength(2);
    // Edited meanwhile: no buttons over it.
    expect(chainOutcome(f, true, true)).not.toContain('data-remedy');
    const [probe, kick] = [await flown(OWNER, remedies[0]), await flown(OWNER, remedies[1])];
    const all = (q: typeof kick) => q.f.rows.reduce((s, r) => s + (r.burn?.dv ?? 0) + (r.finish?.dv ?? 0), 0);
    expect(all(kick)).toBeLessThan(kick.ch.result.totalDv + 150);
    expect(all(probe)).toBeLessThan(6750);
    // The kick stage flies all of the departure: the old stage, with next to nothing left, is dropped before it.
    expect(kick.f.rows[0].finish).toBeUndefined();
    // With the probe there from the start: the same orbit, with this ship.
    const own = await run.fly({ ...OWNER, stages: on('falcon-9', 'probe') });
    expect(text(chainOutcome(own.f, true))).toMatch(/Keep this ship and capture into 2,000 × 2,000,000 km alt: 1,29\d m\/s .*\. The orbit asked for takes 3,089 m\/s, and this ship has [12],\d{3} m\/s left for it after the departure\. To keep the orbit of 2,000 × 643,000 km alt, choose/);
    expect(text(chainOutcome(own.f, false))).toMatch(/The capture is the problem: into 2,000 × 643,000 km alt it takes 3,089 m\/s, and this ship cannot do that after the rest\. Keep this ship and capture into 2,000 × 2,000,000 km alt/);
  }, 240_000);

  it('Jupiter by Venus, and Mars in a circle with an engine too weak for it: a looser orbit with the same ship, or a stronger one', async () => {
    for (const c of [JUPITER, MARS]) {
      const { f } = await run.fly({ ...c, stages: on('falcon-9', 'probe') });
      expect(f.applied).toBe(f.legs);
      const remedies = chainRemedies(f, true);
      expect(remedies.map(remedyButton)).toEqual(['Change capture', 'Change ship']);
      if (c === MARS) expect(text(chainOutcome(f, true))).toContain('too much for the engine of this ship. To keep the orbit of 500 km alt, choose');
      for (const r of remedies) await flown(c, r);
    }
  }, 240_000);

  it('the orbit to begin with at Jupiter is one the small probe can fly', async () => {
    const soi = memberOf(systemOf(BODY_DATA), 'jupiter')!.soi;
    const { f } = await run.fly({ ...OWNER, capture: defaultCapture('jupiter', 'ellipse', soi), stages: on('falcon-9', 'probe') });
    expect(f.state, text(chainOutcome(f, true))).toBe('done');
    expect(f.rows.at(-1)!.burn!.dv).toBeLessThan(1000);
  }, 120_000);
});

describe.skipIf(!engine)('what would fly it', () => {
  const plan = (stages: ReturnType<typeof on>) => setStages(initialPlan(missionById('sandbox')!, '01234567'), stages.slice(0, -1), stages[stages.length - 1]);
  const need = (body: string, vInf: number, orbit: CaptureOrbit): CaptureNeed => ({ body, vInf, orbit, dv: captureBurn(body, orbit, vInf), soi: systemsOf(BODY_DATA).flatMap((s) => s.members).find((m) => m.id === body)!.soi });
  const say = (n: Needs, stages = on('falcon-9', 'probe'), choose = true) => { const r = remediesFor(plan(stages), n, choose); return r.length ? remedyTexts(r, n, choose).join(' ') : noneText(n); };

  it('the departure is too much for all: none can, with or without a capture', () => {
    expect(say({ departure: 12e3, after: 100 })).toBe('No launch vehicle or spacecraft preset here can fly this chain.');
    expect(say({ departure: 12e3, after: 100, capture: need('mars', 3000, { periapsis: 500e3, apoapsis: 30e6 }) })).toBe('No launch vehicle or spacecraft preset here can fly this chain, even without the capture.');
  });

  it('the capture is what no ship here can do: into the tightest round orbit that one can, or none at all', () => {
    // (A burn of 7 km/s and more into a low circle, after a departure that leaves the kick stage 5 km/s.)
    const low = { departure: 4500, after: 300, capture: need('jupiter', 6000, { periapsis: 2000e3, apoapsis: 60e6 }) };
    expect(say(low)).toMatch(/^The capture is the problem: into 2,000 × 60,000 km alt it takes [\d,]+ m\/s, and no ship here can do that after the rest\. Keep this ship and capture into 2,000 × [\d,]+ km alt/);
    const [r] = remediesFor(plan(on('falcon-9', 'probe')), low);
    expect(r.capture!.apoapsis).toBeGreaterThan(60e6);
    expect(r.capture!.periapsis).toBe(2000e3);
    // Too fast for any orbit there.
    const fast = { departure: 4500, after: 300, capture: need('mars', 14e3, { periapsis: 500e3, apoapsis: 500e3 }) };
    expect(say(fast)).toMatch(/no ship here can do that after the rest, nor capture into a looser orbit\. Keep this ship and only fly past Mars\.$/);
    expect(remediesFor(plan(on('falcon-9', 'probe')), fast).map((q) => q.capture)).toEqual([null]);
  });

  it('works at a moon as at a planet: from the numbers of the body', () => {
    const [r] = remediesFor(plan(on('falcon-9', 'probe')), { departure: 4500, after: 1400, capture: need('ganymede', 2500, { periapsis: 200e3, apoapsis: 200e3 }) }, false);
    expect(r).toMatchObject({ vehicle: null, preset: null });
    expect(r.capture?.apoapsis ?? Infinity).toBeGreaterThan(200e3);
  });

  it('what the ship has left for the capture, before it is flown', () => {
    // Nothing, when it cannot even leave; the probe's own, less the burns between, on an upper stage that can.
    expect(leftForCapture(plan(on('falcon-9', 'tli-stage')), 4573, 358)).toBe(0);
    expect(leftForCapture(plan(on('falcon-9', 'probe')), 4573, 358)).toBeCloseTo(2506 - 358, -1);
    expect(leftForCapture(plan(on('falcon-9', 'kick-stage')), 4573, 358)).toBeCloseTo(9793 - 4573 - 358, -1);
    const shared = leftForCapture(plan(on('falcon-9', 'probe')), 5760, 300)!;
    expect(shared).toBeGreaterThan(1000);
    expect(shared).toBeLessThan(2506 - 300 - 500);
    // It does not reach orbit; its flight has begun.
    expect(leftForCapture(plan(on('electron', 'tli-stage')), 4573, 358)).toBeNull();
    expect(leftForCapture({ ...plan(on('falcon-9', 'probe')), now: 10 }, 4573, 358)).toBeNull();
  });
});
