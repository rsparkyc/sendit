/**
 * Burns relative to a body's turning surface (#214, ground.ts): the axes against hand calculation, the choice kept beside
 * the plan through every edit, a plan without it unchanged bit for bit, and "Stop relative to ground" flown in the
 * Rust core (when a module is built: core-test-module.ts), up to the geostationary mission's own verdict.
 */
import { describe, expect, it } from 'vitest';
import solutions from '../../test/fixtures/campaign-solutions.json';
import { loadTestCore } from './core-test-module';
import { Editor } from './editor';
import { canStandOn, coastTo, decodeGround, encodeGround, fitGround, fromIcrf, groundAxes, groundVelocity, newNodeFrame, nodeGroundAxes, overGround, stopOverGround, toIcrf, type Axes, type GroundWorld } from './ground';
import { encodePlan, missionForSite, REPLAY_SAMPLE_STRIDE, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, missionById, MISSIONS } from './missions';
import { addNode, nodesOf, updateNode, type Vec3 } from './nodes';
import { bodyOrientation } from './orientation';
import { BODIES, bodyIndex, sourcedEphemeris } from './physics';
import { parsePlanHash, parseSavedEditor, planHash, serializeEditor } from './share';
import { Store, type AppState } from './store';

/** Liftoff of the reference solutions, TDB s. */
const CAPE_LIFTOFF = 852854469.184;
const SANDBOX = MISSIONS.find((m) => m.id === 'sandbox')!;
const near = (a: readonly number[], b: readonly number[], digits = 12) => a.forEach((x, k) => expect(x).toBeCloseTo(b[k], digits));

describe('axes over the ground', () => {
  const W = 7.292115e-5; // Earth, about z

  it('match a hand calculation: a transfer apogee at geostationary height', () => {
    // r along x, moving along +y at 1,600 m/s; the ground there moves at omega r along +y, faster.
    const r = 42_164_000, ground = W * r;
    near(groundVelocity([r, 0, 0], [0, 1600, 0], [0, 0, W]), [0, 1600 - ground, 0], 9);
    expect(1600 - ground).toBeCloseTo(-1474.65, 1);
    // So over the ground it moves WEST: prograde -y, normal r x v = -z, radial-out prograde x normal = +x.
    const a = groundAxes([r, 0, 0], [0, 1600, 0], [0, 0, W])!;
    near(a[0], [0, -1, 0]); near(a[1], [0, 0, -1]); near(a[2], [1, 0, 0]);
    // Retrograde by the ground speed is what makes it stand still: +y in ICRF.
    near(toIcrf(a, [1600 - ground, 0, 0]), [0, ground - 1600, 0], 9);
  });

  it('are orthonormal, round-trip a burn, and are the orbital axes over a body that does not turn', () => {
    const r = [5e6, -3e6, 2e6], v = [1200, 6800, 2500];
    const a = groundAxes(r, v, [1e-5, -2e-5, W])!;
    a.forEach((x, i) => a.forEach((y, j) => expect(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]).toBeCloseTo(i === j ? 1 : 0, 12)));
    near(fromIcrf(a, toIcrf(a, [12.5, -340, 7])), [12.5, -340, 7], 9);
    const still = groundAxes(r, v, [0, 0, 0])!;
    const s = Math.hypot(...v);
    near(still[0], v.map((x) => x / s));
  });

  it('exist where the ground velocity has no direction: hovering, going straight up, over a pole', () => {
    const r = 42_164_000;
    const hover = groundAxes([r, 0, 0], [0, W * r, 0], [0, 0, W])!;
    near(hover[0], [0, 1, 0]); near(hover[1], [0, 0, 1]); near(hover[2], [1, 0, 0]); // east, north, up
    for (const a of [groundAxes([r, 0, 0], [50, W * r, 0], [0, 0, W])!, groundAxes([0, 0, r], [0, 0, 0], [0, 0, W])!]) for (const x of a) expect(Math.hypot(...x)).toBeCloseTo(1, 12);
  });

  it('are offered for bodies with a known rotation', () => {
    for (const id of ['earth', 'moon', 'venus', 'mars']) expect(canStandOn(id), id).toBe(true);
    expect(canStandOn('nowhere')).toBe(false);
  });
});

function basePlan(): MissionPlan {
  let plan = { ...initialPlan(SANDBOX, WORLD_FINGERPRINT), duration: 6 * 3600 };
  for (const [t, dv] of [[1800, [50, 0, 0]], [5400, [-20, 5, 0]], [9000, [3, 0, 0]]] as [number, Vec3][]) plan = addNode(plan, { t, dv, frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  return plan;
}
/** Axes easy to tell from ICRF x y z: prograde y, normal z, radial x. */
const AXES: Axes = [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
function makeEditor(plan = basePlan()) {
  const store = new Store({ missionId: 'sandbox', plan, now: null, parked: [], nodeNames: [], nodeGround: [], aims: [], selectedNode: null, selectedSeparation: null, selectedEvent: null, selectedCrossing: null, replay: null, replayStatus: 'idle', notice: null } as unknown as AppState);
  const editor = new Editor(store, WORLD_FINGERPRINT);
  editor.groundAxes = () => AXES;
  return { store, editor };
}
const GROUND = { kind: 'ground', body: 'earth' } as const;

describe('editing a node over the ground', () => {
  it('keeps the numbers when the frame changes, stores ICRF, and is one undo step', () => {
    const { store, editor } = makeEditor();
    const before = store.get().plan;
    editor.setFrame(1, GROUND);
    expect(store.get().nodeGround).toEqual(['', 'earth']);
    expect(store.get().plan.burns[1].frame).toEqual({ kind: 'inertial' });
    near(nodesOf(store.get().plan)[1].node.dv, [0, -20, 5], 6);
    near(editor.shownDv(1)!, [-20, 5, 0], 6);
    expect(store.get().plan.burns[0]).toBe(before.burns[0]);
    editor.undo();
    expect(store.get().plan).toBe(before);
    expect(store.get().nodeGround).toEqual([]);
    editor.redo();
    expect(store.get().nodeGround).toEqual(['', 'earth']);
    editor.setFrame(1, { kind: 'orbital', body: 'earth' });
    expect(store.get().nodeGround).toEqual([]);
    near(nodesOf(store.get().plan)[1].node.dv, [-20, 5, 0], 6);
  });

  it('nudges and sets along the ground axes; other nodes are edited as before', () => {
    const { store, editor } = makeEditor();
    editor.setFrame(1, GROUND);
    editor.nudgeDv(1, 0, -10);
    near(editor.shownDv(1)!, [-30, 5, 0], 6);
    editor.setDv(1, [-7, 0, 2]);
    near(nodesOf(store.get().plan)[1].node.dv, [2, -7, 0], 6);
    editor.nudgeDv(0, 0, 10);
    near(nodesOf(store.get().plan)[0].node.dv, [60, 0, 0], 6);
  });

  it('steps of a hundredth and a thousandth keep every other digit and gather no noise, and a gesture of them is one undo step', () => {
    const { store, editor } = makeEditor();
    const dv = () => nodesOf(store.get().plan)[1].node.dv;
    editor.setDv(1, [812.3456, 0, -11.6803]);
    const before = store.get().plan;
    editor.gesture(true);
    for (let k = 0; k < 300; k++) editor.nudgeDv(1, 2, k % 3 ? 0.001 : 0.01);
    editor.gesture(false);
    near(dv(), [812.3456, 0, -10.4803], 8);
    editor.undo();
    expect(store.get().plan).toBe(before);
    editor.setDv(1, [812.3456, 0, -11.68031234]);
    editor.nudgeDv(1, 2, 0.001);
    near(dv(), [812.3456, 0, -11.67931234], 8);
    editor.nudgeDv(1, 2, -0.001);
    near(dv(), [812.3456, 0, -11.68031234], 8);
  });

  it('a large step changes no other digit of a time or a delta-v', () => {
    const { store, editor } = makeEditor();
    const node = () => nodesOf(store.get().plan)[0].node;
    editor.updateNode(0, { t: 4000.37, dv: [55.1234, 0, 0] });
    editor.nudgeTime(0, 600);
    editor.nudgeDv(0, 0, 10);
    expect(node().t).toBeCloseTo(4600.37, 6);
    expect(node().dv[0]).toBeCloseTo(65.1234, 6);
  });

  it('holds the direction in space when the time changes, and the axes while a drag is open', () => {
    const { store, editor } = makeEditor();
    editor.setFrame(1, GROUND);
    const dv = nodesOf(store.get().plan)[1].node.dv;
    editor.updateNode(1, { t: 5500 });
    near(nodesOf(store.get().plan)[1].node.dv, dv, 6);
    let asked = 0;
    editor.groundAxes = () => (asked++, AXES);
    editor.gesture(true);
    for (let k = 0; k < 5; k++) editor.setDv(1, [-20 - k, 0, 0], 'gizmo');
    expect(asked).toBe(1);
    editor.gesture(false);
    editor.shownDv(1);
    expect(asked).toBe(2);
  });

  it('refuses edits, with a notice, while the axes are not known', () => {
    const { store, editor } = makeEditor();
    editor.groundAxes = () => null;
    const plan = store.get().plan;
    editor.setFrame(1, GROUND);
    expect(store.get().plan).toBe(plan);
    expect(store.get().notice).toContain('not known');
    editor.groundAxes = () => AXES;
    editor.setFrame(1, GROUND);
    editor.groundAxes = () => null;
    const over = store.get().plan;
    editor.nudgeDv(1, 0, 1);
    editor.setDv(1, [1, 2, 3]);
    expect(store.get().plan).toBe(over);
    expect(editor.shownDv(1)).toBeNull();
  });

  it('the choice stays with its burn: delete, disable, enable, reorder, insert', () => {
    const { store, editor } = makeEditor();
    editor.setFrame(1, GROUND);
    editor.addNode(600, { kind: 'orbital', body: 'earth' });
    expect(store.get().nodeGround).toEqual(['', '', 'earth']);
    editor.removeNode(0);
    expect(store.get().nodeGround).toEqual(['', 'earth']);
    editor.updateNode(1, { t: 12_000 }); // past the last burn
    expect(store.get().nodeGround).toEqual(['', '', 'earth']);
    editor.disableNode(2);
    expect(store.get().nodeGround).toEqual([]);
    expect(store.get().parked[0].ground).toBe('earth');
    editor.enableParked(0);
    expect(store.get().nodeGround).toEqual(['', '', 'earth']);
    expect(store.get().plan.burns.every((b) => !('ground' in b))).toBe(true);
    editor.removeNode(2);
    expect(store.get().nodeGround).toEqual([]);
    editor.undo();
    expect(store.get().nodeGround).toEqual(['', '', 'earth']);
  });
});

describe('the frame a new node starts in', () => {
  const at = (id: string) => bodyIndex(id);
  const always = () => true, never = () => false;

  it('is the one in view', () => {
    expect(newNodeFrame({ kind: 'surface', center: at('earth') }, 'earth', always)).toEqual({ kind: 'ground', body: 'earth' });
    expect(newNodeFrame({ kind: 'inertial', center: at('earth') }, 'earth', always)).toEqual({ kind: 'orbital', body: 'earth' });
    // An inertial view is followed also from outside the body's sphere.
    expect(newNodeFrame({ kind: 'inertial', center: at('mars') }, 'sun', never)).toEqual({ kind: 'orbital', body: 'mars' });
  });

  it('is the orbit about the body whose sphere holds the craft where the view has no node frame, or means nothing', () => {
    expect(newNodeFrame({ kind: 'barycentric' }, 'sun', always)).toEqual({ kind: 'orbital', body: 'sun' });
    expect(newNodeFrame({ kind: 'rotating', center: at('earth'), secondary: at('moon') }, 'moon', always)).toEqual({ kind: 'orbital', body: 'moon' });
    expect(newNodeFrame({ kind: 'surface', center: at('earth') }, 'sun', never)).toEqual({ kind: 'orbital', body: 'sun' });
  });

  it('over the ground: 1 m/s along its prograde, reloaded with it, undone in one step, other nodes untouched', () => {
    const { store, editor } = makeEditor();
    const before = store.get().plan;
    const i = editor.addNode(3000, GROUND);
    expect(i).toBe(1);
    expect(store.get().nodeGround).toEqual(['', 'earth']);
    near(editor.shownDv(i)!, [1, 0, 0], 6);
    near(nodesOf(store.get().plan)[i].node.dv, [0, 1, 0], 6);
    // Zeroed, it is still a node over the ground.
    editor.setDv(i, [0, 0, 0]);
    const s = store.get();
    const back = parseSavedEditor(serializeEditor('sandbox', s.plan, [], [], [], s.nodeGround))!;
    expect(back.ground).toEqual(['', 'earth']);
    expect(back.plan).toEqual(s.plan);
    if (planHash('sandbox', s.plan)) expect(parsePlanHash(planHash('sandbox', s.plan, [], [], s.nodeGround)!, WORLD_FINGERPRINT).ground).toEqual(['', 'earth']);
    editor.undo();
    editor.undo();
    expect(store.get().plan).toBe(before);
    expect(store.get().nodeGround).toEqual([]);
  });

  it('while the ground axes are not known it is the body\'s orbital frame', () => {
    const { store, editor } = makeEditor();
    editor.groundAxes = () => null;
    editor.addNode(3000, GROUND);
    expect(store.get().nodeGround).toEqual([]);
    expect(store.get().plan.burns[1].frame).toEqual({ kind: 'orbital', body: 'earth' });
  });
});

describe('beside the plan, never in it', () => {
  const { store, editor } = makeEditor();
  editor.setFrame(1, GROUND);
  const plan = store.get().plan;
  const ground = store.get().nodeGround;
  const link = planHash('sandbox', plan, [], [], ground)!;
  const plain = planHash('sandbox', plan)!;
  const p = (h: string) => new URLSearchParams(h.slice(1)).get('p')!;

  it('survives a link and a reload; without it the same plan is an inertial node', () => {
    expect(parsePlanHash(link, WORLD_FINGERPRINT).ground).toEqual(['', 'earth']);
    expect(parsePlanHash(plain, WORLD_FINGERPRINT).ground).toEqual([]);
    expect(p(link)).toBe(p(plain));
    expect(p(link)).toBe(encodePlan(plan));
    const parked = [{ t: 1, dv: [1, 0, 0] as Vec3, frame: { kind: 'inertial' as const }, engine: 0, ground: 'moon' }, { t: 1, dv: [1, 0, 0] as Vec3, frame: { kind: 'orbital' as const, body: 'earth' }, engine: 0, ground: 'moon' }];
    const back = parseSavedEditor(serializeEditor('sandbox', plan, parked, [], [], ground))!;
    expect(back.ground).toEqual(['', 'earth']);
    expect(back.plan).toEqual(plan);
    expect(back.parked.map((n) => n.ground)).toEqual(['moon', undefined]); // only an ICRF node can have one
    expect(serializeEditor('sandbox', plan, [])).not.toContain('ground');
  });

  it('ignores a choice that cannot be: not text, no such body, a burn that is not ICRF, too many', () => {
    expect(fitGround(['earth', 'earth'], plan.burns)).toEqual(['', 'earth']);
    expect(fitGround([null, 'nowhere'], plan.burns)).toEqual([]);
    expect(decodeGround('["","earth","","earth"]', plan.burns)).toEqual(['', 'earth']);
    for (const bad of ['{', '3', '{"1":"earth"}', null]) expect(decodeGround(bad, plan.burns)).toEqual([]);
    expect(encodeGround(['earth'], plan.burns)).toBeNull();
  });

  it('a plan with no such node has the link and the save it had before', () => {
    const old = basePlan();
    expect(planHash('sandbox', old, [], [], ['earth'])).toBe(`#m=sandbox&p=${encodePlan(old)}`);
    expect(JSON.parse(serializeEditor('sandbox', old, [], [], [], ['earth']))).toEqual({ v: 1, missionId: 'sandbox', plan: JSON.parse(JSON.stringify(old)), parked: [] });
  });
});

const engine = await loadTestCore();

describe.skipIf(!engine)('flown in the Rust core', () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  const w: GroundWorld = {
    engine: engine!,
    cover: (a, b) => { for (let k = eph.chunkIndex(a); k <= eph.chunkIndex(b); k++) engine!.ensureChunk(k); return true; },
    body: (i, t, out) => { eph.bodyState(i, t, out); return true; },
    orient: bodyOrientation,
  };
  const GEO = missionById('geo-from-leo')!;
  const fly = (p: MissionPlan, m = GEO) => engine!.replayFull(p, m.id, m.def, 12);
  type Flight = ReturnType<typeof fly>;
  /** Over the ground at burn i's cutoff, in the flight itself. */
  const atCutoff = (f: Flight, p: MissionPlan, i: number, body: string) => {
    const S = REPLAY_SAMPLE_STRIDE, t = p.epoch + p.burns[i].start + f.result.burns[i].burnTime;
    let k = 0;
    while (f.samples[k * S] < t - 1e-6) k++;
    return overGround(w, body, f.samples.slice(k * S + 1, k * S + 8), f.samples[k * S])!;
  };

  /** The geostationary mission from its par site: the reference's launch and transfer burn, and a node at apogee. */
  function atApogee(extra = 0): { plan: MissionPlan; i: number; f: Flight } {
    const base = initialPlan(GEO, WORLD_FINGERPRINT);
    const start = base.start as unknown as { site: string; params: number[] };
    const ref = (solutions as unknown as Record<string, Record<string, { params: number[]; burns: MissionPlan['burns']; separations: MissionPlan['separations'] }>>)['geo-from-leo'][start.site];
    let plan = { ...base, start: { ...start, params: [...ref.params.slice(0, 3), ...start.params.slice(3)] }, epoch: ref.params[0], burns: [ref.burns[0]], separations: ref.separations } as unknown as MissionPlan;
    if (extra) { const dv = nodesOf(plan)[0].node.dv; plan = updateNode(plan, 0, { dv: [dv[0] + extra, dv[1], dv[2]] }).plan; }
    const ap = fly(plan).result.events.find((e) => e.kind === 'apoapsis' && e.body === 'earth' && e.altitude > 3e7)!;
    const a = addNode(plan, { t: Math.round(ap.t - plan.epoch), dv: [1, 0, 0], frame: { kind: 'inertial' }, engine: 0 });
    return { plan: a.plan, i: a.index, f: fly(a.plan) };
  }
  const clock = (plan: MissionPlan) => ({ plan, now: null });
  const known = (plan: MissionPlan, f: Flight) => ({ plan, samples: f.samples });

  it('a transfer burn, a coast to apogee, then Stop: the geostationary mission is won', () => {
    const { plan, i, f } = atApogee();
    const s = stopOverGround(w, known(plan, f), clock(plan), i, 'earth');
    if (!s.ok) throw new Error(JSON.stringify(s));
    const next = updateNode(plan, i, { dv: s.dv }).plan;
    const g = fly(next);
    const c = atCutoff(g, next, i, 'earth');
    expect(c.speed).toBeLessThan(0.01);
    expect(s.after.orbit.rp).toBeCloseTo(c.orbit.rp, -1);
    const R = BODIES[bodyIndex('earth')].refRadius;
    for (const h of [c.orbit.rp - R, c.orbit.ra - R]) expect(Math.abs(h - 35_786e3)).toBeLessThan(5e3);
    // The transfer from Kourou, 5° inclined, reaches apogee a little off the equator: stopped there, the orbit keeps that tilt.
    expect(c.orbit.incDeg).toBeLessThan(0.15);
    expect(g.evaluation!.success, JSON.stringify(g.evaluation!.objectives)).toBe(true);
    // Pressed again on the flight it made: nothing changes.
    const again = stopOverGround(w, known(next, g), clock(next), i, 'earth');
    if (!again.ok) throw new Error(JSON.stringify(again));
    near(again.dv, s.dv, 2);
  });

  it('a burn that went 1.8 m/s wrong is put right by a second Stop, one revolution later', () => {
    const { plan, i, f } = atApogee();
    const s = stopOverGround(w, known(plan, f), clock(plan), i, 'earth');
    if (!s.ok) throw new Error(JSON.stringify(s));
    // The burn as it went: 1.8 m/s (its 1 sigma) too strong.
    const n = Math.hypot(...s.dv);
    let p = updateNode(plan, i, { dv: s.dv.map((x) => x * (1 + 1.8 / n)) as unknown as Vec3 }).plan;
    const wrong = fly(p);
    const off = atCutoff(wrong, p, i, 'earth');
    expect(off.speed).toBeCloseTo(1.8, 1);
    // Back at the height of the burn after one revolution, where stopping is a round orbit again.
    const a = addNode(p, { t: nodesOf(p)[i].node.t + off.orbit.period, dv: [1, 0, 0], frame: { kind: 'inertial' }, engine: 0 });
    const trim = stopOverGround(w, known(p, wrong), clock(a.plan), a.index, 'earth');
    if (!trim.ok) throw new Error(JSON.stringify(trim));
    expect(Math.hypot(...trim.dv)).toBeLessThan(6);
    p = updateNode(a.plan, a.index, { dv: trim.dv }).plan;
    const g = fly(p);
    expect(g.evaluation!.success).toBe(true);
  });

  describe('from Cape Canaveral, 28.4 degrees to take out', () => {
    const CAPE = missionForSite(GEO.def!, 'cape-canaveral');
    const flyCape = (p: MissionPlan): Flight => engine!.replayFull(p, GEO.id, CAPE, 12);
    const alt = (r: number) => r - 6_378_137;

    /** Due east to a 200 km parking orbit, burn 1 at the first equator crossing, a separation, and node 2 at apogee, which is over the equator again. */
    function transfer(dv: number): { plan: MissionPlan; i: number; f: Flight; apogee: number } {
      const base = initialPlan(GEO, WORLD_FINGERPRINT);
      const start = base.start as unknown as { params: number[] };
      let plan = { ...base, epoch: CAPE_LIFTOFF, start: { ...start, site: 'cape-canaveral', params: [CAPE_LIFTOFF, 90, 200e3, ...start.params.slice(3)] } } as unknown as MissionPlan;
      plan = addNode(plan, { t: 1666.6, dv: [dv, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
      plan = { ...plan, separations: [{ time: plan.burns[0].start + plan.burns[0].duration + 60 }] };
      const ap = flyCape(plan).result.events.find((e) => e.kind === 'apoapsis' && e.body === 'earth' && e.altitude > 3e7)!;
      const a = addNode(plan, { t: ap.t - plan.epoch, dv: [1, 0, 0], frame: { kind: 'inertial' }, engine: 0 });
      return { plan: a.plan, i: a.index, f: flyCape(a.plan), apogee: ap.altitude };
    }
    const stopAndFly = (x: ReturnType<typeof transfer>) => {
      const s = stopOverGround(w, known(x.plan, x.f), clock(x.plan), x.i, 'earth');
      if (!s.ok) throw new Error(JSON.stringify(s));
      const plan = updateNode(x.plan, x.i, { dv: s.dv }).plan;
      const g = flyCape(plan);
      return { s, plan, g, c: atCutoff(g, plan, x.i, 'earth') };
    };

    it('an apogee 57 km too high: Stop stops, but the orbit is outside the limits until it is rounded', () => {
      const x = transfer(2491);
      expect(Math.abs(x.apogee - 35_843e3)).toBeLessThan(5e3);
      const { s, plan, g, c } = stopAndFly(x);
      const n = nodesOf(plan)[x.i];
      expect(Math.hypot(...s.dv)).toBeCloseTo(1832, -1);
      expect(n.burn.duration / 60).toBeCloseTo(23.1, 0);
      expect(c.speed).toBeLessThan(0.01);
      expect(n.short).toBe(false);
      expect(c.orbit.incDeg).toBeLessThan(1);
      expect(alt(c.orbit.ra)).toBeGreaterThan(35_886e3);
      expect(g.evaluation!.success).toBe(false);
      // A few m/s less of the same burn (pull prograde over the ground): slower than the ground there is what keeps that height.
      const axes = nodeGroundAxes(w, known(x.plan, x.f), x.plan, x.i, 'earth')!;
      const [p, nn, r] = fromIcrf(axes, s.dv);
      const q = updateNode(plan, x.i, { dv: toIcrf(axes, [p + 7, nn, r]) }).plan;
      const h = flyCape(q), e = atCutoff(h, q, x.i, 'earth');
      for (const a of [e.orbit.rp, e.orbit.ra]) expect(Math.abs(alt(a) - 35_786e3)).toBeLessThan(100e3);
      expect(h.evaluation!.success, JSON.stringify(h.evaluation!.objectives)).toBe(true);
    });

    it('1 m/s less in the transfer burn puts apogee at the right height, and Stop alone wins', () => {
      const { c, g } = stopAndFly(transfer(2490));
      expect(c.speed).toBeLessThan(0.01);
      for (const a of [c.orbit.rp, c.orbit.ra]) expect(Math.abs(alt(a) - 35_786e3)).toBeLessThan(30e3);
      expect(g.evaluation!.success, JSON.stringify(g.evaluation!.objectives)).toBe(true);
    });
  });

  it('the axes do not depend on the burn itself, and retrograde over the ground slows it down', () => {
    const { plan, i, f } = atApogee();
    const a = nodeGroundAxes(w, known(plan, f), plan, i, 'earth')!;
    let last = atCutoff(f, plan, i, 'earth').speed;
    for (const v of [-300, -900, -1400]) {
      const p = updateNode(plan, i, { dv: toIcrf(a, [v, 0, 0]) }).plan;
      const g = fly(p);
      const b = nodeGroundAxes(w, known(p, g), p, i, 'earth')!;
      b.forEach((x, k) => near(x, a[k], 7));
      const now = atCutoff(g, p, i, 'earth').speed;
      expect(now).toBeLessThan(last);
      last = now;
    }
  });

  it('too high: it still stops, and says what orbit that is', () => {
    const { plan, i, f } = atApogee(2);
    const s = stopOverGround(w, known(plan, f), clock(plan), i, 'earth');
    if (!s.ok) throw new Error(JSON.stringify(s));
    expect(s.after.speed).toBeLessThan(0.01);
    expect(s.after.r - s.after.synchronous).toBeGreaterThan(50e3);
    expect(s.after.orbit.ra - s.after.orbit.rp).toBeGreaterThan(200e3);
  });

  it('refuses, with the reason, what cannot be flown', () => {
    const { plan, i, f } = atApogee();
    // Low in the transfer the ground is thousands of m/s away: more than the spacecraft has.
    const low = updateNode(plan, i, { t: 3600 }).plan;
    expect(stopOverGround(w, known(low, fly(low)), clock(low), i, 'earth')).toMatchObject({ ok: false, reason: 'propellant' });
    // Now just before the node: the burn would have to start in the past.
    const t = nodesOf(plan)[i].node.t;
    expect(stopOverGround(w, known(plan, f), { plan, now: t - 60 }, i, 'earth')).toMatchObject({ ok: false, reason: 'early' });
    const short = { ...plan, duration: t + 60 };
    expect(stopOverGround(w, known(short, f), clock(short), i, 'earth')).toMatchObject({ ok: false, reason: 'late' });
    expect(stopOverGround(w, null, clock(plan), i, 'earth')).toEqual({ ok: false, reason: 'unknown' });
    // A flight of another plan before this burn is not this one's.
    const other = updateNode(plan, 0, { dv: [2400, 0, 0] }).plan;
    expect(coastTo(w, known(plan, f), other, i)).toBeNull();
  });

  it.each(['venus', 'moon'])('a slow spinner works too: %s', (body) => {
    const b = bodyIndex(body), r = BODIES[b].refRadius + 20_000e3, v = Math.sqrt(BODIES[b].gm / r);
    const base = initialPlan(SANDBOX, WORLD_FINGERPRINT);
    const { lowerStages: _stages, separations: _seps, ...rest } = base;
    let plan = { ...rest, format: 1, duration: 86400, start: { kind: 'state', center: body, state: [r, 0, 0, 0, v, 0] } } as unknown as MissionPlan;
    plan = addNode(plan, { t: 7200, dv: [1, 0, 0], frame: { kind: 'inertial' }, engine: 0 }).plan;
    const f = fly(plan, SANDBOX);
    const s = stopOverGround(w, known(plan, f), clock(plan), 0, body);
    if (!s.ok) throw new Error(JSON.stringify(s));
    // The ground there turns at omega r (Moon 58 m/s, Venus 8 m/s backwards): stopping takes nearly the whole orbital speed, and the craft then falls.
    expect(Math.hypot(...s.dv)).toBeGreaterThan(0.85 * v);
    expect(s.after.orbit.rp).toBeLessThan(BODIES[b].refRadius);
    const p = updateNode(plan, 0, { dv: s.dv }).plan;
    expect(atCutoff(fly(p, SANDBOX), p, 0, body).speed).toBeLessThan(0.02);
  });

  it('a plan with the choice and without it flies the same, bit for bit', () => {
    const { plan, i } = atApogee();
    const ground = [...Array<string>(i).fill(''), 'earth'];
    const a = parsePlanHash(planHash(GEO.id, plan, [], [], ground)!, WORLD_FINGERPRINT);
    const b = parsePlanHash(planHash(GEO.id, plan)!, WORLD_FINGERPRINT);
    expect(a.ground).toEqual(ground);
    expect(encodePlan(a.plan!)).toBe(encodePlan(b.plan!));
    expect(fly(a.plan!).result.digest).toBe(fly(b.plan!).result.digest);
  });
});
