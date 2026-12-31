/**
 * Burn names (#77): the model, the editor's undo behavior, persistence, and
 * the guarantee that names are cosmetic: the same plan with and without names
 * has the same encoding (what the leaderboard receives and verifies), and the
 * same replay digest and evaluation (in the Rust core, when a module is built:
 * core-test-module.ts; core/scripts/test.sh runs this file with one).
 */
import { describe, expect, it } from 'vitest';
import { burnLabel, decodeNames, encodeNames, fitNames, insertName, moveName, NAME_MAX, remapNames, removeName, sanitizeName, setName } from './node-names';
import { Editor } from './editor';
import { Store, type AppState } from './store';
import { encodePlan, decodePlan, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, MISSIONS } from './missions';
import { addNode } from './nodes';
import { parsePlanHash, parseSavedEditor, planHash, serializeEditor } from './share';
import { loadTestCore } from './core-test-module';

const SANDBOX = MISSIONS.find((m) => m.id === 'sandbox') ?? MISSIONS[0];

function basePlan(): MissionPlan {
  let plan = { ...initialPlan(SANDBOX, WORLD_FINGERPRINT), duration: 4 * 3600 };
  plan = addNode(plan, { t: 1800, dv: [50, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  plan = addNode(plan, { t: 5400, dv: [-20, 5, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  return plan;
}

function makeEditor(plan: MissionPlan) {
  const store = new Store({ missionId: SANDBOX.id, plan, parked: [], nodeNames: [], nodeGround: [], selectedNode: null, selectedSeparation: null, selectedEvent: null, selectedCrossing: null, replay: null, replayStatus: 'idle', notice: null } as unknown as AppState);
  return { store, editor: new Editor(store, WORLD_FINGERPRINT) };
}

describe('name model', () => {
  it('sanitizes untrusted text: type, control characters, whitespace, length', () => {
    expect(sanitizeName(42)).toBe('');
    expect(sanitizeName(null)).toBe('');
    expect(sanitizeName('  TLI \n burn\t')).toBe('TLI burn');
    expect(sanitizeName('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>'); // kept as text, rendered with textContent
    expect(sanitizeName('x'.repeat(100))).toHaveLength(NAME_MAX);
    expect(sanitizeName(`${'a'.repeat(NAME_MAX - 1)}😀`)).toBe('a'.repeat(NAME_MAX - 1)); // no half surrogate
  });

  it('labels fall back to "Burn N"', () => {
    expect(burnLabel(['TLI', ''], 0)).toBe('TLI');
    expect(burnLabel(['TLI', ''], 1)).toBe('Burn 2');
    expect(burnLabel([], 4)).toBe('Burn 5');
  });

  it('keeps names aligned through insert, remove, move and fit', () => {
    let n = setName([], 1, 'MCC');
    expect(n).toEqual(['', 'MCC']);
    n = insertName(n, 0, 'TLI');
    expect(n).toEqual(['TLI', '', 'MCC']);
    expect(moveName(n, 0, 2)).toEqual(['', 'MCC', 'TLI']);
    expect(removeName(n, 2)).toEqual(['TLI']);
    expect(setName(['a'], 0, '')).toEqual([]);
    expect(fitNames(['a', 'b', 'c'], 2)).toEqual(['a', 'b']);
    expect(fitNames(undefined, 3)).toEqual([]);
    expect(fitNames([1, 'x'], 2)).toEqual(['', 'x']);
  });

  it('remaps by burn identity when a planning aid changes the burn count', () => {
    const a = { k: 1 }, b = { k: 2 }, c = { k: 3 };
    expect(remapNames(['A', 'B'], [a, b], [a, c, b])).toEqual(['A', '', 'B']);
    expect(remapNames(['A', 'B'], [a, b], [c, b])).toEqual(['A', 'B']); // same count: by index
  });

  it('round-trips the link encoding and ignores junk', () => {
    expect(encodeNames([])).toBeNull();
    expect(encodeNames(['', ''])).toBeNull();
    expect(decodeNames(encodeNames(['TLI', '', 'Ünïcødé “quotes” & <b>']))).toEqual(['TLI', '', 'Ünïcødé “quotes” & <b>']);
    expect(decodeNames('{"a":1}')).toEqual([]);
    expect(decodeNames('not json')).toEqual([]);
    expect(decodeNames(null)).toEqual([]);
  });
});

describe('editor', () => {
  it('renames without touching the plan; a typing burst is one undo step', () => {
    const { store, editor } = makeEditor(basePlan());
    const plan = store.get().plan;
    for (const v of ['T', 'TL', 'TLI']) editor.renameNode(0, v);
    expect(store.get().nodeNames).toEqual(['TLI']);
    expect(store.get().plan).toBe(plan); // same object: no replay, nothing re-digested
    expect(editor.undo()).toBe(true);
    expect(store.get().nodeNames).toEqual([]);
    expect(editor.history.canUndo).toBe(false);
    expect(editor.redo()).toBe(true);
    expect(store.get().nodeNames).toEqual(['TLI']);
  });

  it('a sealed burst (field left) starts a new step; an unchanged name records nothing', () => {
    const { store, editor } = makeEditor(basePlan());
    editor.renameNode(0, 'A');
    editor.sealHistory();
    editor.renameNode(0, 'AB');
    editor.renameNode(0, 'AB ');
    editor.undo();
    expect(store.get().nodeNames).toEqual(['A']);
  });

  it('names follow their burns through add, re-sort, disable, enable and delete', () => {
    const { store, editor } = makeEditor(basePlan());
    editor.renameNode(0, 'First');
    editor.renameNode(1, 'Second');
    editor.addNode(600, { kind: 'orbital', body: 'earth' }); // becomes burn 0
    expect(store.get().nodeNames).toEqual(['', 'First', 'Second']);
    editor.updateNode(1, { t: 9000 }); // "First" moves to the end
    expect(store.get().nodeNames).toEqual(['', 'Second', 'First']);
    editor.disableNode(1);
    expect(store.get().nodeNames).toEqual(['', 'First']);
    expect(store.get().parked[0].name).toBe('Second');
    editor.enableParked(0);
    expect(store.get().nodeNames).toEqual(['', 'Second', 'First']);
    expect(store.get().plan.burns.every((b) => !('name' in b))).toBe(true);
    editor.removeNode(1);
    expect(store.get().nodeNames).toEqual(['', 'First']);
  });
});

describe('persistence', () => {
  it('round-trips names through local storage; old saves without names still load', () => {
    const plan = basePlan();
    const back = parseSavedEditor(serializeEditor('sandbox', plan, [{ t: 1, dv: [1, 0, 0], frame: { kind: 'inertial' }, engine: 0, name: ' Parked\u0007 ' }], ['TLI', 'MCC']))!;
    expect(back.names).toEqual(['TLI', 'MCC']);
    expect(back.parked[0].name).toBe('Parked');
    const old = parseSavedEditor(JSON.stringify({ v: 1, missionId: 'sandbox', plan, parked: [] }))!;
    expect(old.names).toEqual([]);
    expect(old.plan).toEqual(plan);
  });

  it('carries names in a share link beside the plan; old links load unnamed', () => {
    const plan = basePlan();
    const h = planHash('sandbox', plan, ['TLI', '<script>x</script>'])!;
    const back = parsePlanHash(h, WORLD_FINGERPRINT);
    expect(back.names).toEqual(['TLI', '<script>x</script>']);
    expect(back.plan).toEqual(plan);
    expect(parsePlanHash(planHash('sandbox', plan)!, WORLD_FINGERPRINT).names).toEqual([]);
    // Too many names for the plan are dropped; long ones are cut.
    expect(parsePlanHash(`${planHash('sandbox', plan)}&n=${encodeURIComponent(JSON.stringify(['a', 'b', 'c', 'd']))}`, WORLD_FINGERPRINT).names).toEqual(['a', 'b']);
    expect(parsePlanHash(`${planHash('sandbox', plan)}&n=${encodeURIComponent(JSON.stringify(['y'.repeat(500)]))}`, WORLD_FINGERPRINT).names[0]).toHaveLength(NAME_MAX);
  });
});

const engine = await loadTestCore();

describe('names are cosmetic', () => {
  const plan = basePlan();
  const named = planHash('sandbox', plan, ['Trans-lunar injection', 'Mid-course correction'])!;
  const plain = planHash('sandbox', plan)!;
  const p = (h: string) => new URLSearchParams(h.slice(1)).get('p')!;

  it('the plan encoding (what the leaderboard submits and verifies) is identical with and without names', () => {
    expect(p(named)).toBe(p(plain));
    expect(p(named)).toBe(encodePlan(plan));
    const a = parsePlanHash(named, WORLD_FINGERPRINT).plan!;
    const b = parsePlanHash(plain, WORLD_FINGERPRINT).plan!;
    expect(encodePlan(a)).toBe(encodePlan(b));
    expect(a).toEqual(b);
    // Storage too: the saved plan is the same plan.
    expect(encodePlan(parseSavedEditor(serializeEditor('sandbox', plan, [], ['X', 'Y']))!.plan)).toBe(encodePlan(plan));
  });

  it.skipIf(!engine)('the replay digest and evaluation are identical with and without names (Rust core)', () => {
    const a = decodePlan(p(named));
    const b = decodePlan(p(plain));
    const ra = engine!.replayFull(a, SANDBOX.id, SANDBOX.def, 12);
    const rb = engine!.replayFull(b, SANDBOX.id, SANDBOX.def, 12);
    expect(ra.result.digest).toBe(rb.result.digest);
    expect(ra.result.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(ra.evaluation)).toBe(JSON.stringify(rb.evaluation));
  });
});
