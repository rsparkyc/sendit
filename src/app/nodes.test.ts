import { describe, expect, it } from 'vitest';
import { makePlan, PHYSICS_MODEL, validatePlan, type MissionPlan } from './mission-layer';
import { addNode, budget, burnToNode, disableNode, dvLeft, elementsFromState, enableNode, followBurn, G0, nodesOf, nodeTimeFor, nodeToBurn, parkedIgnition, orbitOf, propellantLeft, removeNode, setSpacecraft, stageCutoffMass, stageDv, stateFromElements, unbound, updateNode, type OrbitElements, type ManeuverNode } from './nodes';
import { fmtDv } from './numfmt';
import { readout, type ReadoutSource } from './readouts';

const craft = { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 200e3, isp: 450 }, { thrust: 2000, isp: 300 }] };
const base: MissionPlan = makePlan({ data: '01234567', epoch: 0, duration: 86400, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546, 0] }, spacecraft: craft, burns: [] });
const node = (t: number, dv: [number, number, number], engine = 0): ManeuverNode => ({ t, dv, frame: { kind: 'orbital', body: 'earth' }, engine });

describe('node <-> burn', () => {
  it('uses the rocket equation with the mass at ignition, centered on the node time', () => {
    const b = nodeToBurn(node(1000, [3000, 0, 0]), craft, 30000);
    const ve = 450 * G0;
    const mf = 30000 * Math.exp(-3000 / ve);
    expect(b.duration).toBeCloseTo(((30000 - mf) * ve) / 200e3, 9);
    expect(b.start + b.duration / 2).toBeCloseTo(1000, 9);
    expect(b.direction).toEqual([1, 0, 0]);
    expect(b.frame).toEqual({ kind: 'orbital', body: 'earth' });
  });

  it('round-trips a node to a few ulps', () => {
    for (const dv of [[0.01, 0, 0], [1234.5, -20, 3.25], [-5, 0.5, 100], [0, 0, 1e-3]] as [number, number, number][]) {
      for (const m0 of [30000, 20000, 12500]) {
        const n = node(4321.5, dv, 1);
        const back = burnToNode(nodeToBurn(n, craft, m0), craft, m0);
        expect(back.t).toBeCloseTo(n.t, 7);
        back.dv.forEach((v, k) => expect(Math.abs(v - dv[k])).toBeLessThan(1e-9 * Math.max(1, Math.hypot(...dv))));
        expect(back.engine).toBe(1);
      }
    }
  });

  it('a zero delta-v node becomes a burn the plan layer rejects (shown as an error on that node)', () => {
    const p = addNode(base, node(100, [0, 0, 0])).plan;
    expect(validatePlan(p).some((e) => e.includes('burns[0]'))).toBe(true);
  });
});

describe('delta-v left after a burn', () => {
  const ve = 450 * G0, full = ve * Math.log(30000 / 12000);

  it('is what the tanks hold less the burns so far, and nothing once they are dry', () => {
    const p = addNode(addNode(base, node(1000, [1000, 0, 0])).plan, node(5000, [500, 0, 0])).plan;
    const [a, b] = nodesOf(p);
    expect(dvLeft(p, a)).toBeCloseTo(full - 1000, 6);
    expect(dvLeft(p, b)).toBeCloseTo(full - 1500, 6);
    const dry = addNode(base, node(1000, [90000, 0, 0])).plan;
    const x = nodesOf(dry)[0];
    expect(x.short).toBe(true);
    expect(dvLeft(dry, x)).toBe(0);
    expect(propellantLeft(dry, x)).toBe(0);
  });

  it('is on the engine that fires the burn', () => {
    const p = addNode(base, node(1000, [100, 0, 0], 1)).plan;
    const x = nodesOf(p)[0];
    expect(dvLeft(p, x)).toBeCloseTo(300 * G0 * Math.log(x.m1 / 12000), 9);
  });

  it('of a lower stage: its own, with the stages above it as payload', () => {
    const lower = { wetMass: 60000, dryMass: 6000, engines: [{ thrust: 1e6, isp: 350 }] };
    const { format: _one, ...rest } = base;
    const staged = makePlan({ ...rest, burns: [], lowerStages: [lower], separations: [{ time: 20000 }] });
    const p = addNode(addNode(staged, node(1000, [500, 0, 0])).plan, node(30000, [700, 0, 0])).plan;
    const [a, b] = nodesOf(p);
    expect([a.stage, b.stage]).toEqual([0, 1]);
    expect(dvLeft(p, a)).toBeCloseTo(350 * G0 * Math.log(90000 / 36000) - 500, 6);
    expect(dvLeft(p, b)).toBeCloseTo(full - 700, 6);
    // The chain's shortage is of the same sum, before the burn: to the bit what it was.
    [a, b].forEach((x, i) => expect(stageDv(p, x, x.m0, 0)).toBe([350, 450][i] * G0 * Math.log(x.m0 / stageCutoffMass(p, i))));
  });

  it('after the last burn of one stage on engine 1 is the readout “Δv left at end” before the flight', () => {
    const p = addNode(addNode(base, node(1000, [1000, 0, 0])).plan, node(5000, [500, 0, 0])).plan;
    const says = readout('dvleft').value({ s: { plan: p, replay: null } } as unknown as ReadoutSource);
    expect(says).toBe(fmtDv(dvLeft(p, nodesOf(p)[1])));
    expect(dvLeft(p, nodesOf(p)[1])).toBeCloseTo(budget(p).remaining, 9);
  });
});

describe('plan editing', () => {
  it('keeps nodes sorted by time and tracks the edited node', () => {
    let p = addNode(base, node(5000, [100, 0, 0])).plan;
    const r = addNode(p, node(1000, [50, 0, 0]));
    expect(r.index).toBe(0);
    p = r.plan;
    expect(nodesOf(p).map((x) => Math.round(x.node.t))).toEqual([1000, 5000]);
    const moved = updateNode(p, 0, { t: 9000 });
    expect(moved.index).toBe(1);
    expect(nodesOf(moved.plan).map((x) => Math.round(x.node.t))).toEqual([5000, 9000]);
    expect(validatePlan(moved.plan)).toEqual([]);
  });

  it('editing a node keeps earlier burns bit-identical and later nodes’ requested delta-v', () => {
    let p = addNode(base, node(1000, [500, 0, 0])).plan;
    p = addNode(p, node(5000, [200, 10, 0])).plan;
    p = addNode(p, node(9000, [300, 0, 0])).plan;
    const before = nodesOf(p);
    const q = updateNode(p, 1, { dv: [400, 10, 0] }).plan;
    expect(q.burns[0]).toBe(p.burns[0]);
    const after = nodesOf(q);
    expect(after[2].node.dv[0]).toBeCloseTo(before[2].node.dv[0], 9);
    expect(after[2].burn.duration).toBeLessThan(before[2].burn.duration); // lighter craft, same delta-v, shorter burn
    expect(after[1].node.dv[0]).toBeCloseTo(400, 9);
  });

  it('overlapping burns are plan errors on the later burn', () => {
    let p = addNode(base, node(1000, [3000, 0, 0])).plan; // ~ 200 s burn
    p = addNode(p, node(1050, [10, 0, 0])).plan;
    expect(validatePlan(p).some((e) => /burns\[1\] starts before the previous burn ends/.test(e))).toBe(true);
  });

  it('disable / enable / delete', () => {
    let p = addNode(base, node(1000, [500, 0, 0])).plan;
    p = addNode(p, node(5000, [200, 0, 0])).plan;
    const d = disableNode(p, 0);
    expect(d.plan.burns.length).toBe(1);
    expect(nodesOf(d.plan)[0].node.dv[0]).toBeCloseTo(200, 9);
    const e = enableNode(d.plan, d.parked);
    expect(e.index).toBe(0);
    expect(nodesOf(e.plan).map((x) => x.node.dv[0].toFixed(6))).toEqual(['500.000000', '200.000000']);
    expect(removeNode(e.plan, 1).burns.length).toBe(1);
  });

  it('changing the spacecraft keeps requested delta-v and remaps missing engines', () => {
    let p = addNode(base, node(1000, [500, 0, 0], 1)).plan;
    p = setSpacecraft(p, { wetMass: 40000, dryMass: 10000, engines: [{ thrust: 100e3, isp: 320 }] });
    const n = nodesOf(p)[0];
    expect(n.node.engine).toBe(0);
    expect(n.node.dv[0]).toBeCloseTo(500, 9);
    expect(n.m0).toBe(40000);
  });

  it('budget: total, requested, remaining, and a burn larger than the tanks is flagged short', () => {
    const p = addNode(base, node(1000, [1000, 0, 0])).plan;
    const b = budget(p);
    expect(b.total).toBeCloseTo(450 * G0 * Math.log(30000 / 12000), 6);
    expect(b.requested).toBeCloseTo(1000, 9);
    expect(b.remaining).toBeCloseTo(b.total - 1000, 6);
    const big = addNode(base, node(1000, [9000, 0, 0])).plan;
    expect(nodesOf(big)[0].short).toBe(true);
  });

  it('plans built by the editor carry the current physics model', () => {
    expect(base.model).toBe(PHYSICS_MODEL);
  });
});

describe('a burn\'s time is its ignition', () => {
  /** What the Time field does: burn i set to ignite at `start`. */
  const ignite = (p: MissionPlan, i: number, start: number) => updateNode(p, i, { t: nodeTimeFor(p, i, start) });
  const weak = { ...base, spacecraft: { ...craft, engines: [{ thrust: 20e3, isp: 450 }] } };

  it('both ways, also for a burn of most of an hour', () => {
    const p = addNode(weak, node(20000, [3000, 0, 0])).plan;
    expect(p.burns[0].duration).toBeGreaterThan(3000);
    expect(p.burns[0].start).toBeCloseTo(20000 - p.burns[0].duration / 2, 6);
    const q = ignite(p, 0, 12345.6).plan;
    expect(q.burns[0].start).toBeCloseTo(12345.6, 6);
    expect(q.burns[0].duration).toBeCloseTo(p.burns[0].duration, 6);
    expect(nodesOf(q)[0].node.dv[0]).toBeCloseTo(3000, 6);
  });

  it('a burn moved past another is as long as its new mass makes it, and still ignites on time', () => {
    let p = addNode(weak, node(10000, [1500, 0, 0])).plan;
    p = addNode(p, node(40000, [1500, 0, 0])).plan;
    const r = ignite(p, 0, 60000);
    expect(r.index).toBe(1);
    expect(r.plan.burns[1].duration).toBeLessThan(p.burns[0].duration - 60);
    expect(r.plan.burns[1].start).toBeCloseTo(60000, 6);
    const back = ignite(r.plan, 1, 5000);
    expect(back.index).toBe(0);
    expect(back.plan.burns[0].start).toBeCloseTo(5000, 6);
  });

  it('a burn moved past a separation is another stage\'s, and still ignites on time', () => {
    const { format: _one, ...rest } = weak;
    const staged = makePlan({ ...rest, burns: [], lowerStages: [{ wetMass: 60000, dryMass: 6000, engines: [{ thrust: 100e3, isp: 350 }] }], separations: [{ time: 20000 }] });
    const p = addNode(staged, node(10000, [800, 0, 0])).plan;
    const r = ignite(p, 0, 30000);
    expect([nodesOf(p)[0].stage, nodesOf(r.plan)[0].stage]).toEqual([0, 1]);
    expect(Math.abs(r.plan.burns[0].duration - p.burns[0].duration)).toBeGreaterThan(60);
    expect(r.plan.burns[0].start).toBeCloseTo(30000, 6);
  });

  it('a hundred steps out and back end where they began; showing it changes nothing', () => {
    let p = addNode(weak, node(20000.123, [2000, 5, 0])).plan;
    const { start, duration } = p.burns[0];
    for (const step of [60, -60]) for (let k = 0; k < 100; k++) p = ignite(p, 0, Math.round((p.burns[0].start + step) * 1e6) / 1e6).plan;
    expect(p.burns[0].start).toBeCloseTo(start, 5);
    expect(p.burns[0].duration).toBeCloseTo(duration, 6);
    expect(nodeTimeFor(p, 0, p.burns[0].start)).toBeCloseTo(nodesOf(p)[0].node.t, 6);
  });

  it('a disabled burn: when it would ignite, put back', () => {
    const p = addNode(weak, node(20000, [3000, 0, 0])).plan;
    const d = disableNode(p, 0);
    expect(d.parked.t).toBeCloseTo(20000, 6);
    expect(parkedIgnition(d.plan, d.parked)).toBeCloseTo(p.burns[0].start, 6);
  });
});

describe('orbit elements for free starts', () => {
  it('round-trips periapsis, apoapsis and inclination', () => {
    const mu = 3.986004418e14;
    const R = 6371e3;
    const pole = [0.1, -0.05, 0.99];
    const s = stateFromElements(mu, R, pole, { periAlt: 300e3, apoAlt: 35786e3, incDeg: 27, raanDeg: 40, argPeDeg: 180, trueAnomalyDeg: 33 });
    const e = elementsFromState(mu, R, pole, s);
    expect(e.periAlt).toBeCloseTo(300e3, 0);
    expect(e.apoAlt).toBeCloseTo(35786e3, -1);
    expect(e.incDeg).toBeCloseTo(27, 9);
  });
});

describe('orbitOf: the elements of a start that came without them (#300)', () => {
  const bodies = [
    { name: 'Earth', mu: 3.986004418e14, R: 6378136.3, pole: [0.1, -0.05, 0.99] },
    { name: 'the Moon', mu: 4.9028e12, R: 1737.4e3, pole: [-0.02, -0.38, 0.92] },
    { name: 'a body with the ICRF pole', mu: 4e13, R: 3e6, pole: null },
  ];
  const el = (periKm: number, apoKm: number, incDeg: number, raanDeg: number, argPeDeg: number, trueAnomalyDeg: number): OrbitElements => ({ periAlt: periKm * 1e3, apoAlt: apoKm * 1e3, incDeg, raanDeg, argPeDeg, trueAnomalyDeg });
  /** How far apart two states are, as a part of the distance and of the speed. */
  const apart = (a: readonly number[], b: readonly number[]) => Math.max(...[0, 3].map((o) => Math.hypot(a[o] - b[o], a[o + 1] - b[o + 1], a[o + 2] - b[o + 2]) / Math.hypot(b[o], b[o + 1], b[o + 2])));

  for (const { name, mu, R, pole } of bodies) {
    const back = (e: OrbitElements) => orbitOf(mu, R, pole, stateFromElements(mu, R, pole, e));
    it(`${name}: the very numbers it was made from`, () => {
      for (const e of [el(300, 35786, 28.5, 40, 180, 33), el(250.5, 251, 51.64, 359.5, 12.25, 270), el(185, 185.001, 97.4, 10, 20, 30), el(100, 400000, 5, 1, 2, 3)]) expect(back(e)).toEqual(e);
    });
    it(`${name}: round, flat or both, the angles that mean nothing are 0`, () => {
      expect(back(el(300, 300, 0, 0, 0, 0))).toEqual(el(300, 300, 0, 0, 0, 0));
      expect(back(el(300, 300, 28.5, 40, 70, 50))).toEqual(el(300, 300, 28.5, 40, 0, 120));
      expect(back(el(300, 900, 0, 40, 70, 50))).toEqual(el(300, 900, 0, 0, 110, 50));
      expect(back(el(300, 900, 180, 40, 70, 50))).toEqual(el(300, 900, 180, 0, 30, 50));
      expect(back(el(300, 300, 0, 40, 70, 50))).toEqual(el(300, 300, 0, 0, 0, 160));
    });
    it(`${name}: any state comes back from its elements, nearly round, nearly flat and unbound ones too`, () => {
      const c = Math.sqrt(mu / (1.3 * R)), r = [0.9 * R, -0.7 * R, 0.62 * R];
      for (const f of [0.6, 1, 1.0000001, 1.3, 1.5, 2.5]) for (const d of [[0.61, 0.75, -0.1], [-0.4, 0.2, 0.9]]) {
        const s = [...r, ...d.map((x) => x * f * c)], e = orbitOf(mu, R, pole, s);
        expect(apart(stateFromElements(mu, R, pole, e), s), `${f} ${d}`).toBeLessThan(1e-11);
        expect(unbound(e, R)).toBe((f * c * Math.hypot(...d)) ** 2 / 2 > mu / Math.hypot(...r));
      }
      for (const e of [el(300, 300.0000004, 1e-7, 40, 70, 50), el(300, 300.01, 1e-5, 40, 70, 50), el(300, 301, 179.99999, 40, 70, 50)]) {
        const s = stateFromElements(mu, R, pole, e);
        expect(apart(stateFromElements(mu, R, pole, orbitOf(mu, R, pole, s)), s)).toBeLessThan(1e-12);
      }
    });
  }
  it('there is no orbit past the asymptote of an unbound one, or for a fall straight down', () => {
    const mu = 4e14, R = 6.4e6, s = [7e6, 0, 0, 0, 13e3, 0], e = orbitOf(mu, R, null, s);
    expect(unbound(e, R)).toBe(true);
    expect(stateFromElements(mu, R, null, { ...e, trueAnomalyDeg: 100 }).every(Number.isFinite)).toBe(true);
    expect(stateFromElements(mu, R, null, { ...e, trueAnomalyDeg: 175 }).every(Number.isFinite)).toBe(false);
    expect(orbitOf(mu, R, null, [7e6, 0, 0, 1000, 0, 0]).argPeDeg).toBeNaN();
  });
});

describe('followBurn', () => {
  const plan = (ts: number[]) => ts.reduce((p, t) => addNode(p, node(t, [50, 0, 0])).plan, base);
  const three = plan([1000, 20000, 40000]);
  it('finds an untouched burn wherever it moved to', () => {
    expect(followBurn(three.burns, addNode(three, node(500, [5, 0, 0])).plan.burns, 1)).toBe(2);
    expect(followBurn(three.burns, removeNode(three, 0).burns, 1)).toBe(0);
  });
  it('is null when the burn was removed', () => {
    expect(followBurn(three.burns, removeNode(three, 1).burns, 1)).toBeNull();
    expect(followBurn(three.burns, [], 0)).toBeNull();
    expect(followBurn(three.burns, three.burns, 7)).toBeNull();
  });
  it('follows the edited burn, also when it moved past another', () => {
    expect(followBurn(three.burns, updateNode(three, 1, { dv: [80, 1, 0] }).plan.burns, 1)).toBe(1);
    expect(followBurn(three.burns, updateNode(three, 1, { t: 60000 }).plan.burns, 1)).toBe(2);
    // The others stay themselves.
    expect(followBurn(three.burns, updateNode(three, 1, { t: 60000 }).plan.burns, 2)).toBe(1);
  });
});
