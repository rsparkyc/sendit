import { describe, expect, it } from 'vitest';
import { advance, atIgnition, burnsDone, burnsIgnited, CARRIED_OVER, flightOver, flightRecord, ignite, nextIgnition, nowMet, openPlan, pastChange, rewound, verdict } from './flight';
import { Editor } from './editor';
import { PHYSICS_MODEL, decodePlan, encodePlan, makePlan, validatePlan, type MissionPlan } from './mission-layer';
import { parsePlanHash, parseSavedEditor, planHash, serializeEditor, versionNotice } from './share';
import { statusOf } from './status';
import { Store, type AppState, type ReplayView } from './store';

const FP = 'abcdef01';
const EPOCH = 852_000_000;
const burn = (start: number, duration = 100) => ({ start, duration, engine: 0, direction: [1, 0, 0] as [number, number, number], frame: { kind: 'orbital' as const, body: 'earth' } });
const plan = (...starts: number[]): MissionPlan => makePlan({
  data: FP, epoch: EPOCH, duration: 100_000, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546, 0] },
  spacecraft: { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 10e3, isp: 450 }] }, burns: starts.map((s) => burn(s)),
});
/** Seeds that can be told apart: 0000000000000001, ...2, ... */
const counter = () => { let n = 0; return () => (++n).toString(16).padStart(16, '0'); };
const replayOf = (p: MissionPlan, over: Partial<ReplayView['result']> = {}, evaluation: unknown = null) =>
  ({ plan: p, result: { finalT: p.epoch + p.duration, outcome: 'completed', events: [], burns: [], totalDeltaV: 0, ...over }, evaluation, preview: null, samples: new Float64Array() }) as unknown as ReplayView;

function editorOn(p: MissionPlan) {
  const store = new Store({ missionId: 'sandbox', plan: p, now: null, t: EPOCH, paused: true, parked: [], nodeNames: [], nodeGround: [], selectedNode: null, selectedSeparation: null, selectedEvent: null, replay: null, ahead: null, replayStatus: 'idle', notice: null } as unknown as AppState);
  const editor = new Editor(store, FP, counter());
  /** Play on to mission time `to`, as the app does: stop at each ignition, then fire it. */
  const fly = (to: number) => {
    for (;;) {
      const a = advance(store.get(), to - nowMet(store.get()), null);
      store.set({ now: a.now });
      if (a.stop !== 'burn' || a.now >= to) return;
      editor.ignite();
    }
  };
  return { store, editor, fly, seeds: () => store.get().plan.burns.map((b) => b.seed ?? null) };
}
const s16 = (n: number) => n.toString(16).padStart(16, '0');

describe('the clock (#205)', () => {
  it('stops exactly at the next ignition, and at the end', () => {
    const p = plan(1000, 5000);
    expect(advance({ plan: p, now: null }, 500, null)).toEqual({ now: 500, stop: null });
    expect(advance({ plan: p, now: 500 }, 1e9, null)).toEqual({ now: 1000, stop: 'burn' });
    expect(atIgnition({ plan: p, now: 1000 })).toBe(true);
    const one = ignite(p, counter());
    expect(one.burns.map((b) => b.seed)).toEqual([s16(1), undefined]);
    expect(advance({ plan: one, now: 1000 }, 1e9, null)).toEqual({ now: 5000, stop: 'burn' });
    expect(advance({ plan: plan(), now: 5 }, 1e9, null)).toEqual({ now: 100_000, stop: 'end' });
  });
  it('ends where the flight does: a burn planned after an impact never fires', () => {
    const p = plan(1000, 5000);
    const one = ignite(p, counter());
    const hit = replayOf(one, { finalT: EPOCH + 3000, outcome: 'impact' as never });
    expect(advance({ plan: one, now: 1000 }, 1e9, hit)).toEqual({ now: 3000, stop: 'end' });
    expect(flightOver({ plan: one, now: 3000 }, hit)).toBe(true);
    expect(flightOver({ plan: one, now: 2000 }, hit)).toBe(false);
  });
  it('draws no seed before ignition, one per burn, and a burn is done at its cutoff', () => {
    const { store, fly, seeds } = editorOn(plan(1000, 5000));
    fly(999);
    expect(seeds()).toEqual([null, null]);
    fly(1000); // at the ignition, not past it: still not fired
    expect(seeds()).toEqual([null, null]);
    fly(1050);
    expect(seeds()).toEqual([s16(1), null]);
    expect(burnsDone(store.get())).toBe(0);
    fly(1100);
    expect(burnsDone(store.get())).toBe(1);
    expect(nextIgnition(store.get().plan)).toBe(5000);
  });
});

describe('rewinding', () => {
  it('discards the seeds of the burns from there on, keeps the ones before, and they get new ones', () => {
    const { store, editor, fly, seeds } = editorOn(plan(1000, 5000, 9000));
    fly(20_000);
    expect(seeds()).toEqual([s16(1), s16(2), s16(3)]);
    editor.rewind(4000);
    expect(store.get().now).toBe(4000);
    expect(store.get().t).toBe(EPOCH + 4000);
    expect(seeds()).toEqual([s16(1), null, null]);
    fly(20_000);
    expect(seeds()).toEqual([s16(1), s16(4), s16(5)]);
  });
  it('into a burn goes to its ignition, not fired; to its cutoff keeps it; at or before the start is a flight not begun', () => {
    const p = { ...plan(1000, 5000), now: 5000, burns: plan(1000, 5000).burns.map((b, i) => ({ ...b, seed: s16(i + 1) })) };
    const s = { plan: p, now: 9000 };
    const inside = rewound(s, 5050);
    expect(inside.now).toBe(5000);
    expect(burnsIgnited(inside.plan)).toBe(1);
    const cutoff = rewound(s, 5100);
    expect(cutoff.now).toBe(5100);
    expect(burnsIgnited(cutoff.plan)).toBe(2);
    const start = rewound(s, -5);
    expect(start).toEqual({ plan: plan(1000, 5000), now: null });
    expect(rewound(s, 1e9).now).toBe(9000); // never forward
  });
  it('says nothing of it in the plan: a re-flown flight is like any other', () => {
    const { store, editor, fly } = editorOn(plan(1000));
    fly(2000);
    const keys = Object.keys(flightRecord(store.get())).sort();
    editor.rewind(0);
    fly(2000);
    expect(Object.keys(flightRecord(store.get())).sort()).toEqual(keys);
  });
});

describe('undo and redo never bring a seed back', () => {
  it('nothing can be undone across an ignition or a rewind', () => {
    const { store, editor, fly, seeds } = editorOn(plan(1000, 5000));
    editor.updateNode(1, { dv: [20, 0, 0] });
    expect(editor.history.canUndo).toBe(true);
    fly(1500);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.undo()).toBe(false);
    editor.updateNode(1, { dv: [30, 0, 0] }); // the burn ahead can be edited, and that undone
    expect(editor.undo()).toBe(true);
    expect(seeds()).toEqual([s16(1), null]);
    editor.rewind(0);
    expect([editor.history.canUndo, editor.history.canRedo]).toEqual([false, false]);
    editor.undo();
    editor.redo();
    expect(seeds()).toEqual([null, null]);
    fly(1500);
    expect(seeds()[0]).toBe(s16(2));
    expect(store.get().plan.burns[0].seed).not.toBe(s16(1));
  });
  it('an older plan whose burn would now be in the past is not restored', () => {
    const { store, editor, fly } = editorOn(plan(5000));
    editor.updateNode(0, { t: 9000 });
    fly(6000);
    expect(store.get().plan.burns[0].seed).toBeUndefined();
    const before = store.get().plan;
    expect(editor.undo()).toBe(false);
    expect(store.get().plan).toBe(before);
    expect(store.get().notice).toMatch(/Cannot undo further/);
  });
});

describe('the past is locked', () => {
  const start = () => { const x = editorOn(plan(1000, 5000)); x.fly(2000); return x; };
  it('a flown burn cannot be edited, moved, disabled or deleted; one ahead can', () => {
    const { store, editor } = start();
    const was = store.get().plan;
    editor.updateNode(0, { dv: [5, 0, 0] });
    editor.nudgeTime(0, 60);
    editor.disableNode(0);
    editor.removeNode(0);
    expect(store.get().plan).toBe(was);
    expect(store.get().parked).toEqual([]);
    expect(store.get().notice).toMatch(/already been flown/);
    editor.updateNode(1, { dv: [5, 0, 0] });
    expect(store.get().plan.burns[0]).toBe(was.burns[0]);
    expect(store.get().plan.burns[1]).not.toEqual(was.burns[1]);
    editor.removeNode(1);
    expect(store.get().plan.burns.length).toBe(1);
  });
  it('burns go only ahead of now: one in the past is refused, one too near now starts at now', () => {
    const { store, editor } = start();
    expect(editor.addNode(1500, { kind: 'orbital', body: 'earth' })).toBe(-1);
    expect(store.get().notice).toMatch(/only be planned ahead of now/);
    const i = editor.addNode(2000, { kind: 'orbital', body: 'earth' }, [50, 0, 0]);
    const b = store.get().plan.burns[i];
    expect(b.start).toBeGreaterThanOrEqual(2000);
    expect(b.start).toBeLessThan(2000.01);
    editor.updateNode(i, { dv: [100, 0, 0] }); // a longer burn, still not in the past
    expect(store.get().plan.burns[i].start).toBeGreaterThanOrEqual(2000);
    expect(validatePlan(flightRecord(store.get()))).toEqual([]);
  });
  it('the start, the vehicle and an end before now are fixed once the flight has begun; a rewind to the start frees them', () => {
    const { store, editor } = start();
    const s = store.get();
    expect(pastChange(s, { ...s.plan, epoch: EPOCH + 1 })).toMatch(/has begun/);
    expect(pastChange(s, { ...s.plan, spacecraft: { ...s.plan.spacecraft, wetMass: 1 } })).toMatch(/has begun/);
    expect(pastChange(s, { ...s.plan, duration: 1000 })).toMatch(/end before now/);
    expect(pastChange(s, { ...s.plan, separations: [{ time: 1500 }] })).toMatch(/in the past/);
    expect(pastChange(s, { ...s.plan, separations: [{ time: 3000 }], duration: 50_000 })).toBeNull();
    editor.rewind(-Infinity);
    const z = store.get();
    expect(pastChange(z, { ...z.plan, epoch: EPOCH + 1, duration: 10 })).toBeNull();
  });
  it('no edit can plant a seed on a burn ahead', () => {
    const { store } = start();
    const s = store.get();
    expect(pastChange(s, { ...s.plan, burns: s.plan.burns.map((b) => ({ ...b, seed: s16(9) })) })).not.toBeNull();
  });
});

describe('links and saves carry the flight', () => {
  it('a reload in mid-flight restores the clock and the seeds, without a new draw', () => {
    const { store, fly } = editorOn(plan(1000, 5000));
    fly(1234.5678);
    const s = store.get();
    const link = parsePlanHash(planHash('sandbox', flightRecord(s))!, FP);
    expect(link.mismatch).toBeNull();
    const saved = parseSavedEditor(serializeEditor('sandbox', flightRecord(s), []))!;
    for (const p of [link.plan!, saved.plan]) {
      const o = openPlan(p, FP);
      expect(o.now).toBe(1234.5678);
      expect(o.plan.burns).toEqual(s.plan.burns);
      expect(o.notice).toBeNull();
    }
  });
  it('a flight not begun is an ordinary plan link', () => {
    const p = plan(1000);
    expect(flightRecord({ plan: p, now: null })).toEqual(p);
    expect(openPlan(decodePlan(encodePlan(p)), FP)).toEqual({ plan: p, now: null, notice: null });
  });
  it('a flight begun in model 4 keeps that model until it is rewound to its start; one not begun gets this one (#243)', () => {
    const p = { ...plan(1000, 5000), model: 4 };
    const begun = { ...ignite(p, counter()), now: 2000 };
    expect(openPlan(begun, FP)).toEqual({ plan: begun, now: 2000, notice: null });
    expect(versionNotice(begun, FP, 'saved')).toBeNull();
    expect(openPlan(p, FP)).toEqual({ plan: plan(1000, 5000), now: null, notice: null });
    expect(openPlan({ ...p, data: '2cb83544' }, FP).plan.model).toBe(4); // versionNotice's
    expect(rewound({ plan: begun, now: 2000 }, 1500).plan.model).toBe(4);
    const back = rewound({ plan: begun, now: 2000 }, -1);
    expect(back.now).toBeNull();
    expect(back.plan.model).toBe(PHYSICS_MODEL);
    expect(validatePlan(back.plan)).toEqual([]);
  });
  it('a plan of the version before opens as a finished flight with its errors kept; with no burns, as one not begun', () => {
    const old = { ...plan(1000, 5000), model: 3 };
    const o = openPlan(old, FP);
    expect(o.notice).toBe(CARRIED_OVER);
    expect(o.now).toBe(100_000);
    expect(o.plan.burns.every((b) => /^[0-9a-f]{16}$/.test(b.seed!))).toBe(true);
    expect(openPlan(old, FP)).toEqual(o); // the same errors every time
    expect(validatePlan(o.plan)).toEqual([]);
    expect(openPlan({ ...plan(), model: 3 }, FP)).toEqual({ plan: plan(), now: null, notice: null });
    // A burn past the end of the flight never fired: it has no seed, and the plan is valid.
    const cut = openPlan({ ...old, duration: 2000 }, FP);
    expect(cut.plan.burns.map((b) => b.seed !== undefined)).toEqual([true, false]);
    expect(validatePlan(cut.plan)).toEqual([]);
    expect(openPlan({ ...old, duration: -5 }, FP).now).toBeNull(); // saved half edited: never a flight
    expect(openPlan({ ...old, model: 2 }, FP).plan.model).toBe(2); // versionNotice's
  });
});

describe('what is said of a flight part way', () => {
  const ok = { success: true, missionTime: 8000, objectives: [{ ok: true, detail: '' }], keys: null };
  it('a success that rests on burns ahead, or on time not yet flown, is a projection', () => {
    const p = plan(1000, 5000);
    const one = ignite(p, counter());
    const two = ignite(one, counter());
    const v = (q: MissionPlan, now: number | null, ev: unknown = ok) => { const { confirming, ...rest } = verdict({ plan: q, now }, replayOf(q, {}, ev)); expect(confirming).toBe(false); return rest; };
    expect(v(p, null)).toEqual({ complete: false, projected: true });
    expect(v(one, 4000)).toEqual({ complete: false, projected: true });
    expect(v(two, 7000)).toEqual({ complete: false, projected: true });
    expect(v(two, 8000)).toEqual({ complete: true, projected: false });
    // The goals met early, with a burn still to fire: not complete until it has.
    expect(v(one, 4000, { ...ok, missionTime: 3000 })).toEqual({ complete: false, projected: true });
    expect(v(two, 100_000, { ...ok, success: false })).toEqual({ complete: false, projected: false });
  });
  it('goals met by the estimate are confirmed only once tracking has settled it, and the true end stops only the clock (#206)', () => {
    const one = ignite(plan(1000), counter());
    const r = (levels: number[], end = 100_000) => ({ ...replayOf(one, {}, ok), tracking: { times: [[]], end, base: levels, levels, knownAt: null } }) as ReplayView;
    const st = (now: number, x: ReplayView) => statusOf({ plan: one, now, replay: x, missionId: 'lunar-flyby', replayStatus: 'idle', t: EPOCH } as unknown as AppState, (b) => b).text;
    expect(verdict({ plan: one, now: 9000 }, r([5]))).toEqual({ complete: false, projected: true, confirming: true });
    expect(st(9000, r([5]))).toBe('Goals met by the estimate: tracking to confirm');
    expect(verdict({ plan: one, now: 9000 }, r([-1]))).toEqual({ complete: true, projected: false, confirming: false });
    // The true flight hits at 20,000 s; the estimate does not. Nothing says so until the clock stops there.
    const doomed = r([5], 20_000);
    expect([st(7000, doomed), st(7000, r([5]))]).toEqual(['Projected: goals met', 'Projected: goals met']);
    expect(flightOver({ plan: one, now: 19_000 }, doomed)).toBe(false);
    expect(advance({ plan: one, now: 19_000 }, 1e6, doomed)).toEqual({ now: 20_000, stop: 'end' });
    expect(st(20_000, doomed)).toBe('Replaying'); // until the worker has flown it as it was
  });
  it('the status says so', () => {
    const p = plan(1000);
    const one = ignite(p, counter());
    const st = (q: MissionPlan, now: number | null, r: ReplayView) => statusOf({ plan: q, now, replay: r, missionId: 'lunar-flyby', replayStatus: 'idle', t: EPOCH } as unknown as AppState, (x) => x);
    const ev = { ...ok, missionTime: 8000 };
    expect(st(p, null, replayOf(p, {}, ev)).text).toBe('Projected: goals met');
    expect(st(one, 8000, replayOf(one, {}, ev)).text).toBe('Mission complete');
    const hit = { finalT: EPOCH + 9000, outcome: 'impact' as never };
    expect(st(one, 2000, replayOf(one, hit)).text).toBe('Projected: impact');
    expect(st(one, 9000, replayOf(one, hit)).text).toBe('Impact');
  });
});
