/**
 * "Use this chain" from launch to the last stop, as the page runs it (chain-flight.ts), each finished plan flown by the
 * scoring replay (#317): returns to the Earth after whole years, the leg to Jupiter, burns at a flyby, launch vehicles
 * whose upper stage flies the departure, and what is said of a ship that cannot do it.
 */
import { describe, expect, it } from 'vitest';
import { chainRunner, type ChainCase } from '../../test/helpers/chain-run';
import { chainNote, chainOutcome, chainTable } from './chain-flight-view';
import { loadTestCore } from './core-test-module';
import { catalogStages } from './mission-layer';
import { SPACECRAFT_PRESETS } from './missions';
import { separationsOf } from './nodes';
import { flownTolerance } from './transfer';
import { stageRows } from './vehicle';

const engine = await loadTestCore();
const run = engine ? chainRunner(engine) : null!;
const craft = (id: string) => SPACECRAFT_PRESETS.find((c) => c.id === id)!.craft;
const on = (vehicle: string) => [...catalogStages(vehicle), craft('probe')];
const DEG = Math.PI / 180;
/** The owner's chain: Earth, Venus, Earth, 2:1 return to the Earth, Jupiter, into a loose ellipse. */
const JUPITER: Omit<ChainCase, 'stages'> = {
  name: 'Jupiter', seq: ['earth', 'venus', 'earth', 'earth', 'jupiter'], dates: ['2026-09-09', '2027-02-24', '2027-12-30', '2029-12-30', '2032-09-21'], search: 20,
  legs: [{}, {}, { resonance: { m: 2, n: 1 }, crank: 165 * DEG }, {}], capture: { periapsis: 2000e3, apoapsis: 5e9 },
};
/** Dates of a search (s TDB): Earth, Venus, Earth, 3:2 return with a burn of 650 m/s at its end, Jupiter. */
const BURN_AT_FLYBY = [890269487, 900354670, 923451939, 1018125794, 1118589225];
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

/** Every leg placed, and flown as said. */
function whole(r: Awaited<ReturnType<typeof run.fly>>) {
  const said = text(chainTable(r.f));
  expect(r.f.state, said).toBe('done');
  expect(r.f.applied).toBe(r.f.legs);
  const flown = run.flown(r.f);
  // (A capture of an hour moves the closest point while it burns.)
  const captured = r.f.rows.at(-1)!.capture ? r.f.legs : 0;
  r.f.rows.filter((q) => q.pass).forEach((q, i) => expect(Math.abs(flown.passes[i] - q.asked!), `leg ${q.leg}`).toBeLessThan(q.leg === captured ? 0.15 * q.asked! : flownTolerance(q.asked!)));
  return flown;
}

describe.skipIf(!engine)('Use this chain, flown', () => {
  it('Falcon 9 and the small probe: Earth, Venus, Earth, 2:1 return, Jupiter orbit, with a few m/s a correction', async () => {
    const r = await run.fly({ ...JUPITER, stages: on('falcon-9') });
    const flown = whole(r);
    const [dep, ...rest] = flown.burns;
    // The upper stage flies the departure and is dropped; the probe does the rest, with much left.
    expect(stageRows(r.f.plan)[dep.stage].name).toBe('Falcon 9 Block 5 upper stage');
    expect(Math.abs(dep.dv / r.ch.result.departureDv - 1)).toBeLessThan(0.01);
    expect(separationsOf(r.f.plan).map((s) => s.dropped)).toEqual([1]);
    expect(rest.map((b) => b.stage)).toEqual([2, 2, 2, 2]);
    expect(rest.slice(0, 3).reduce((s, b) => s + b.dv, 0)).toBeLessThan(60);
    // (The chain's 718 m/s, and what an engine of 400 N loses in an hour.)
    expect(rest[3].dv).toBeLessThan(770);
    expect(rest[3].m1).toBeGreaterThan(1.3 * 900);
    const c = r.f.rows.at(-1)!.capture!;
    expect(c.orbit.flown).toBe(true);
    expect(Math.abs(c.orbit.apoapsis - 5e9)).toBeLessThan(0.01 * 5e9);
    // The dates count from the flight worked out, not from the plan there was (#320): Venus is 167 days after liftoff or so.
    const said = text(chainTable(r.f));
    const days = Number(/T\+(\d+)d/.exec(said)![1]);
    expect(Math.abs(days - (r.f.rows[0].pass!.t - r.f.plan.epoch) / 86400)).toBeLessThan(1);
    expect(text(chainNote(r.f))).toMatch(/Falcon 9 Block 5 upper stage: burn #1, 3,7\d\d of the 5,2\d\d m\/s it has\. It is dropped a day later\. Spacecraft: burns #2 to #5, 7\d\d of the 2,506 m\/s it has\./);
    // How it ended, in short: the orbit, and the burns against the chain's.
    const ended = text(chainOutcome(r.f, true));
    expect(ended).toMatch(/In orbit about Jupiter, [\d,]+ × [45],\d{3},\d{3} km alt\. Burns 4,[45]\d\d m\/s in all, 4,4\d\d m\/s planned\./);
    expect(ended).not.toMatch(/Nothing was applied|in the plan/);
    expect(text(chainOutcome(r.f, true, true))).toContain('Not applied: the plan changed');
  }, 120_000);

  it('Ariane 5: its core, nearly empty in orbit, is dropped before the departure', async () => {
    const r = await run.fly({ ...JUPITER, capture: null, stages: on('ariane-5-eca') });
    const { burns } = whole(r);
    expect(burns.map((b) => b.stage)).toEqual([2, 3, 3, 3]);
    expect(separationsOf(r.f.plan).map((s) => s.dropped)).toEqual([1, 2]);
  }, 120_000);

  it('a strong single stage: the capture takes what the chain says, though Jupiter is flattened', async () => {
    const r = await run.fly({ ...JUPITER, stages: [craft('kick-stage')] });
    const { burns } = whole(r);
    expect(Math.abs(burns.at(-1)!.dv / r.ch.result.arrivalDv - 1)).toBeLessThan(0.03);
    expect(Math.abs(r.f.rows.at(-1)!.capture!.orbit.apoapsis - 5e9)).toBeLessThan(0.01 * 5e9);
  }, 120_000);

  it('a chain with a burn at a flyby flies it there', async () => {
    const r = await run.fly({
      name: 'burn at the Earth', seq: ['earth', 'venus', 'earth', 'earth', 'jupiter'], dates: BURN_AT_FLYBY, legs: [{}, {}, { resonance: { m: 3, n: 2 }, crank: 150 * DEG }, {}], capture: null,
      stages: [{ wetMass: 60000, dryMass: 3000, engines: [{ thrust: 300e3, isp: 450 }] }],
    });
    whole(r);
    const planned = r.ch.result.flybys[2].periapsisDv;
    expect(planned).toBeGreaterThan(300);
    expect(r.f.rows[3].burn!.dv).toBeLessThan(1.05 * planned);
  }, 120_000);

  it('a ship that cannot: which part is short, both numbers, and what to choose', async () => {
    const say = async (c: Partial<ChainCase> & Pick<ChainCase, 'stages'>) => { const { f } = await run.fly({ ...JUPITER, ...c }); return { f, note: text(chainOutcome(f, true)) }; };
    const probe = await say({ stages: [craft('probe')] });
    expect(probe.f.applied).toBe(0);
    expect(probe.note).toMatch(/Falls short at leg 1, Earth → Venus\..*Nothing was applied; the plan is unchanged\./);
    expect(probe.note).toMatch(/The departure takes 3,7\d\d m\/s, and the spacecraft has 2,506 m\/s\. To fly it, choose the vehicle preset Falcon 9 Block 5 in the Vehicle window: the Falcon 9 Block 5 upper stage has about 5,2\d\d m\/s in orbit/);
    // The sandbox's own 30 t stage leaves, and flies past Jupiter.
    const own = await say({ stages: [craft('tli-stage')] });
    expect(own.f.applied).toBe(4);
    expect(own.note).toMatch(/The corrections and burns after the departure take at least 7\d\d m\/s, and the spacecraft has \d+ m\/s left for them\. To fly it, choose/);
    expect(own.note).toMatch(/Falls short at the capture at Jupiter\..*A looser orbit .*The legs are in the plan, the capture burn is not: as it is, the ship flies past Jupiter\./);
    expect(text(chainOutcome(own.f, false))).not.toMatch(/choose/);
    // A leg that failed for another reason: which, why, and what is in the plan.
    const lost = { ...own.f, applied: 2, rows: [...own.f.rows.slice(0, 2), { leg: 3, from: 'earth', body: 'earth', ok: false, error: 'the replay shows no approach to Earth' }] };
    expect(text(chainOutcome(lost, true))).toContain('Leg 3, Earth → Earth, failed. The replay shows no approach to Earth. In the plan: legs 1 to 2 of 4.');
    expect(text(chainOutcome({ ...lost, state: 'canceled' }, true))).toContain('Canceled. The plan is unchanged.');
  }, 120_000);
});
