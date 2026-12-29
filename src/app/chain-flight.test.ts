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
import { initialPlan, missionById, SPACECRAFT_PRESETS } from './missions';
import { remedyFor } from './chain-remedy';
import { lowestPass } from './lowest-pass';
import { BODY_DATA } from './physics';
import { nodesOf, separationsOf, setStages } from './nodes';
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
/** The owner's next one: Earth, Venus, Earth, 2:1 return, Mars, Jupiter. Its departure takes 500 m/s more than Falcon 9's upper stage has in orbit. */
const MARS_JUPITER: Omit<ChainCase, 'stages'> = {
  name: 'Mars and Jupiter', seq: ['earth', 'venus', 'earth', 'earth', 'mars', 'jupiter'], dates: ['2027-08-22', '2028-05-23', '2029-02-14', '2031-02-14', '2031-05-19', '2033-04-23'],
  legs: [{}, {}, { resonance: { m: 2, n: 1 }, crank: 150 * DEG }, {}, {}], capture: null,
};
/** The same planets on better dates (s TDB). The pass of Mars is as low as it may be: a day late there takes some 400 m/s on the leg to Jupiter. */
const LOW_AT_MARS: Omit<ChainCase, 'stages'> = {
  ...MARS_JUPITER, dates: [881330789.98, 897685427.21, 919579294.64, 982695778.5, 990513879.83, 1062226924.48],
  legs: [{}, {}, { resonance: { m: 2, n: 1 }, crank: 3.13287 }, {}, {}],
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

  it('a departure too much for the upper stage: it burns out and is dropped, and the probe finishes', async () => {
    const r = await run.fly({ ...MARS_JUPITER, stages: on('falcon-9') });
    const { burns } = whole(r);
    const [low, high, ...rest] = burns;
    expect(r.ch.result.departureDv).toBeGreaterThan(5700);
    expect([low.stage, high.stage]).toEqual([1, 2]);
    expect(low.dv).toBeLessThan(5300);
    // (What was missing, 513 m/s, and what a burn of 49 minutes on the way out loses.)
    expect(high.dv).toBeGreaterThan(513);
    expect(high.dv).toBeLessThan(700);
    // Burnout, a second, the separation, a second, and the next burn; no other separation later.
    const [a, b] = nodesOf(r.f.plan).map((x) => x.burn);
    const seps = separationsOf(r.f.plan);
    expect(seps.map((s) => s.dropped)).toEqual([1]);
    expect(seps[0].time - (a.start + a.duration)).toBeCloseTo(1, 3);
    expect(b.start - seps[0].time).toBeCloseTo(1, 3);
    expect(rest).toHaveLength(4);
    // Mars is met when the way on to Jupiter takes least, not when that leg alone does.
    expect(rest.reduce((s, x) => s + x.dv, 0)).toBeLessThan(200);
    // Which stage flew how much of it, and the burns in all, with both parts.
    expect(r.f.rows[0]).toMatchObject({ burn: { index: 0, stage: 1 }, finish: { index: 1, stage: 2 } });
    expect(text(chainNote(r.f))).toMatch(/The departure, 5,9\d\d m\/s, is shared: the Falcon 9 Block 5 upper stage burns out after 5,2\d\d m\/s of it and is dropped, and the spacecraft finishes the last 6\d\d m\/s in \d+ min\..*Spacecraft: burns #2 to #6/);
    expect(text(chainNote(r.f))).not.toContain('a day later');
    const all = Math.round(burns.reduce((s, x) => s + x.dv, 0)).toLocaleString('en-US');
    expect(text(chainOutcome(r.f, true))).toContain(`Burns ${all} m/s in all`);
  }, 120_000);

  it('a pass as low as it may be is met on time: no hundreds of m/s saved on one leg and paid double on the next', async () => {
    const r = await run.fly({ ...LOW_AT_MARS, stages: on('falcon-9') });
    const { burns } = whole(r);
    const planned = r.ch.result;
    const mars = planned.flybys[3];
    expect(mars.rpPowered - mars.radius).toBeLessThan(155e3);
    expect(planned.totalDv).toBeLessThan(4950);
    // (5,805 m/s when a late arrival at Mars counted for the speed it takes to make up.)
    expect(burns.reduce((s, b) => s + b.dv, 0)).toBeLessThan(planned.totalDv + 100);
    expect(Math.abs(r.f.rows[3].pass!.t - r.ch.times[4])).toBeLessThan(86400);
    expect(r.f.rows[4].burn?.dv ?? 0).toBeLessThan(20);
  }, 120_000);

  it('the same with a capture there is too little for: the legs stay, and both stages are added up', async () => {
    const { f } = await run.fly({ ...MARS_JUPITER, capture: { periapsis: 1e9, apoapsis: 5e9 }, stages: on('falcon-9') });
    expect(f.state).toBe('failed');
    expect(f.applied).toBe(5);
    const said = text(chainOutcome(f, true));
    const m = /Falls short at the capture at Jupiter\. The departure takes ([\d,]+) m\/s, shared by two stages, and the corrections and burns after it at least ([\d,]+) m\/s: ([\d,]+) m\/s together\. The Falcon 9 Block 5 upper stage has ([\d,]+) m\/s and the spacecraft 2,506 m\/s: ([\d,]+) m\/s together\./.exec(said);
    expect(m, said).not.toBeNull();
    const [dep, after, needs, low, has] = m!.slice(1).map((v) => Number(v.replace(/,/g, '')));
    expect(Math.abs(dep + after - needs)).toBeLessThan(2);
    expect(Math.abs(low + 2506 - has)).toBeLessThan(2);
    expect(needs).toBeGreaterThan(has);
    expect(said).toContain('The legs are in the plan, the capture burn is not');
  }, 120_000);

  it('a departure too much for both stages: nothing is put in, and both are added up', async () => {
    const { f } = await run.fly({ ...MARS_JUPITER, stages: on('atlas-v-401').map((s, i, all) => (i === all.length - 1 ? { ...s, dryMass: 1700 } : s)) });
    expect(f.applied).toBe(0);
    expect(text(chainOutcome(f, false))).toMatch(/Falls short at leg 1, Earth → Venus\. The departure takes 5,7\d\d m\/s, and the burns after it 3\d\d m\/s: 6,0\d\d m\/s together\. The Atlas V 401 upper stage has 4,\d{3} m\/s and the spacecraft 510 m\/s: 5,\d{3} m\/s together\. Nothing was applied/);
  }, 120_000);

  it('what to choose: the ship as it is when its stages can share the departure, and a launcher that can with the same probe', () => {
    const plan = (stages: ReturnType<typeof on>) => setStages(initialPlan(missionById('sandbox')!, '01234567'), stages.slice(0, -1), stages[stages.length - 1]);
    const needs = { departure: 5762, after: 440 };
    expect(remedyFor(plan(on('falcon-9')), needs)).toMatchObject({ vehicle: null, preset: null, stage: 'Falcon 9 Block 5 upper stage', finish: { stage: 'Spacecraft' } });
    expect(remedyFor(plan(on('atlas-v-401')), needs)).toMatchObject({ vehicle: 'Falcon 9 Block 5', preset: null, finish: { stage: 'Spacecraft' } });
    // One stage is enough: nothing is shared.
    expect(remedyFor(plan(on('atlas-v-401')), { departure: 4500, after: 440 })?.finish).toBeUndefined();
    // Not when nothing would be left for the rest.
    expect(remedyFor(plan(on('falcon-9')), { departure: 5762, after: 2300 })?.vehicle ?? 'other').not.toBeNull();
  });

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

describe.skipIf(!engine)('a capture no lower than is safe (#347)', () => {
  const TO_MARS: Omit<ChainCase, 'stages'> = { name: 'Mars', seq: ['earth', 'mars'], dates: ['2028-12-01', '2029-09-20'], from: 300e3 };
  const MOONS: Omit<ChainCase, 'stages'> = { name: 'Ganymede', central: 'jupiter', from: 200e3, seq: ['callisto', 'ganymede'], dates: [2.891467, 9.073152].map((d) => 946728000 + d * 86400) };
  // Asked for as low as is allowed, where the orbit would come back lower, or the burn itself goes too low.
  const cases: [string, Omit<ChainCase, 'stages'>, ChainCase['stages'], number, number][] = [
    ['Jupiter, a burn of two hours', JUPITER, on('falcon-9'), 2e9, 1900],
    ['Jupiter, a short burn', JUPITER, [...catalogStages('falcon-9'), craft('kick-stage')], 643e6, 3250],
    ['Mars, a burn that would enter the atmosphere', TO_MARS, [craft('kick-stage'), craft('probe')], 80e6, 1600],
    ['Mars, a loose orbit that the Sun would pull down', TO_MARS, [craft('kick-stage')], 250e6, 1050],
    ['Mars, a departure shared by two stages', { ...TO_MARS, from: undefined }, on('falcon-9'), 250e6, 1300],
    ['Ganymede, a loose orbit that Jupiter would pull down to the ground', MOONS, [craft('kick-stage'), craft('kick-stage')], 12e6, 1050],
  ];
  it.each(cases)('%s: neither the arrival nor the next pass is too low', async (_, chain, stages, apoapsis, most) => {
    const id = chain.seq[chain.seq.length - 1];
    const least = lowestPass(id);
    const { f } = await run.fly({ ...chain, capture: { periapsis: least, apoapsis }, stages });
    expect(f.state, text(chainOutcome(f, true))).toBe('done');
    const { capture, burn } = f.rows.at(-1)!;
    expect(capture!.orbit.flown).toBe(true);
    expect(capture!.orbit.periapsis).toBeGreaterThanOrEqual(least);
    expect(capture!.pass).toBeGreaterThanOrEqual(least);
    expect(Math.abs(capture!.orbit.apoapsis / apoapsis - 1)).toBeLessThan(0.01);
    expect(burn!.dv).toBeLessThan(most);
    // The scoring replay says the same: the arrival, and the pass after the first apoapsis.
    const n = nodesOf(f.plan).at(-1)!;
    const tb = f.plan.epoch + n.burn.start;
    const a = (BODY_DATA.find((b) => b.id === id)!.referenceRadius * 2 + least + apoapsis) / 2;
    const turn = 2 * Math.PI * Math.sqrt(a ** 3 / BODY_DATA.find((b) => b.id === id)!.gm);
    const { result } = engine!.replayFull({ ...f.plan, duration: n.burn.start + n.burn.duration + 1.4 * turn }, 'sandbox', null, 1);
    expect(result.outcome).toBe('completed');
    const lows = result.events.filter((e) => e.body === id && e.t > tb - 86400 && ['periapsis', 'impact', 'atmosphere-entry'].includes(e.kind));
    expect(lows.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...lows.map((e) => e.altitude))).toBeGreaterThanOrEqual(least);
    expect(text(chainTable(f))).toMatch(/aimed [\d,]+ km higher than the periapsis asked for.*closest approach with the burn/);
  }, 120_000);

  it('one that comes back too low wherever it arrives is not put in the plan', async () => {
    const low = chainRunner(engine!, 'sandbox', {}, (jobs) => ({ ...jobs, capture: async (...q) => { const c = (await jobs.capture(...q))!; return { ...c, orbit: { ...c.orbit!, periapsis: 100e3, flown: true } }; } }));
    const { f } = await low.fly({ ...TO_MARS, capture: { periapsis: 500e3, apoapsis: 80e6 }, stages: [craft('kick-stage')] });
    expect([f.state, f.applied, f.plan.burns.length]).toEqual(['failed', 1, 1]);
    expect(text(chainOutcome(f, true))).toMatch(/The capture at Mars, failed\. The orbit comes back to 100 km, below the lowest safe altitude there, 150 km\. An orbit with a higher periapsis or a lower apoapsis stays clear of it\. The legs are in the plan, the capture burn is not/);
  }, 120_000);
});

describe.skipIf(!engine)('a chain about another center than the Sun', () => {
  it('Callisto, Ganymede, Europa, Ganymede: each leg flown past its moon, high enough, for little more than the departure', async () => {
    const at = (d: number) => 852854400 + d * 86400;
    const { f, ch } = await run.fly({
      name: 'moons', central: 'jupiter', from: 200e3, seq: ['callisto', 'ganymede', 'europa', 'ganymede'], dates: [2.891467, 9.073152, 14.174759, 18.75056].map(at), stages: [craft('probe')],
    });
    expect(ch.result.totalDv).toBeLessThan(1300);
    expect([f.state, f.applied]).toEqual(['done', 3]);
    const { passes, burns } = run.flown(f);
    // (No lower than was asked but for the error a flight may have, and never near the surface.)
    f.rows.forEach((r, i) => {
      expect(Math.abs(passes[i] - r.asked!), r.body).toBeLessThan(2e3);
      expect(passes[i], r.body).toBeGreaterThan(30e3);
    });
    // Corrections between the moons are relative to Jupiter.
    expect(nodesOf(f.plan).slice(1).map((n) => n.burn.frame)).toEqual(burns.slice(1).map(() => expect.objectContaining({ kind: 'orbital', body: 'jupiter' })));
    expect(burns.slice(1).reduce((x, b) => x + b.dv, 0)).toBeLessThan(150);
  }, 60_000);
});
