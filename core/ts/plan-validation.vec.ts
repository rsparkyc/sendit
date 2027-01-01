/**
 * The browser's plan checks against the core's (#56), live, in V8 (Node).
 *
 * The browser decides in TypeScript whether a plan may be flown or submitted
 * (src/mission/plan.ts decodePlan, validatePlanIssues and the stagingIssues /
 * propulsionIssues / ascentRestartIssues it runs; used by planErrors in
 * src/app/mission-layer.ts, the editor, share.ts and leaderboard-ui.ts). The
 * core has its own port (core/src/mission/plan.rs decode_plan, parse_plan,
 * validate_plan_issues), which is the authority for scoring. This test runs
 * both over the same plans and fails on any difference.
 *
 * Plans: every plan of the replay corpus (core/ts/replay-corpus.ts) and the
 * campaign missions' initial plans, hand-made bases of every format and start
 * kind, and deliberately invalid plans: at least one per issue code the
 * TypeScript validator can raise for a plan the wire format can hold, and one
 * per rejection of the core's decoder. Each plan is written with a raw,
 * non-validating writer of the wire format, so the core sees exactly the plan
 * TypeScript validated.
 *
 * What is compared, through the core's existing plan parity section
 * (run_section 12, core/src/parity3.rs plan_codec; no new exports): for each
 * plan string, the decode outcome (the re-encoding, or the error message) and
 * validatePlanIssues in 'full' and 'structural' mode, with and without
 * ascentFirstStage, issue by issue (code, path, burn, message). So accept /
 * reject and the reason are both compared, exactly.
 *
 * TypeScript issue codes that no wire plan can carry (the core's typed Plan
 * cannot hold them, so there is nothing to compare): 'model' (u16 on the
 * wire), 'data' (u32), 'start-kind' and 'start-state' (the start tag fixes
 * kind and ascent; a state is six f64), 'burn-frame' (frame tag),
 * 'engine-flags' (flag bits). Their wire counterparts (unknown start kind,
 * frame kind, flag bits) are decode rejections and are compared here. 'ascent'
 * is raised by the ascent (replay), not by the plan checks.
 *
 * KNOWN_DIFFERENCES lists cases where the two sides disagree today, each with
 * an issue: the test stays green on them but fails on any new disagreement,
 * and on a known one that goes away (so the entry is removed with the fix).
 *
 * Run by core/scripts/test.sh with CORE_WASM (skipped without it).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { initialMissionPlan, type CompleteMission } from '../../src/mission/objectives';
import { decodePlan, encodePlan, LIMITS, toBase64Url, validatePlanIssues, type MissionPlan } from '../../src/mission/plan';
import * as STAGED from '../../src/fixtures/staged-replay';
import { replayCorpus } from './replay-corpus';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const WASM = ENV.CORE_WASM ?? '';

/**
 * Case name -> why the two sides differ (and the issue filed for it). Empty
 * when they agree everywhere.
 */
const KNOWN_DIFFERENCES: Record<string, string> = {};

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The wire format of plan.ts encodePlan without any validation. Test-only
 * overrides write bytes no MissionPlan can describe: engine `flagsRaw`, burn
 * `frameRaw`, `startTagRaw`, `actionKindRaw` (the first action's kind).
 */
function rawEncode(p: any): Uint8Array {
  const out: number[] = [];
  const dv = new DataView(new ArrayBuffer(8));
  const u8 = (v: number) => { dv.setUint8(0, v); out.push(dv.getUint8(0)); };
  const u16 = (v: number) => { dv.setUint16(0, v, true); out.push(dv.getUint8(0), dv.getUint8(1)); };
  const u32 = (v: number) => { dv.setUint32(0, v, true); for (let i = 0; i < 4; i++) out.push(dv.getUint8(i)); };
  const f64 = (v: number) => { dv.setFloat64(0, v, true); for (let i = 0; i < 8; i++) out.push(dv.getUint8(i)); };
  const str = (s: string) => { u8(s.length); for (let i = 0; i < s.length; i++) u8(s.charCodeAt(i)); };
  u8(0x53);
  if (p.now !== undefined) u8(4); // a flight record: the plan's own format, then its clock and seeds after the plan
  u8(p.format); u16(p.model); u32(parseInt(p.data, 16)); f64(p.epoch); f64(p.duration); f64(p.rtol);
  const st = p.start;
  if (st.kind === 'state') { u8(p.startTagRaw ?? 0); str(st.center); for (let i = 0; i < 6; i++) f64(st.state[i]); }
  else { u8(p.startTagRaw ?? (st.ascent === 'direct' ? 3 : st.ascent === 'vehicle' ? 2 : 1)); str(st.site); u8(st.params.length); for (const x of st.params) f64(x); }
  const stage = (s: any) => {
    f64(s.wetMass); f64(s.dryMass); u8(s.engines.length);
    for (const e of s.engines) { f64(e.thrust); f64(e.isp); if (p.format === 3) u8(e.flagsRaw ?? ((e.restartable === false ? 1 : 0) | (e.throttleable === false ? 2 : 0))); }
  };
  const burn = (b: any, withStage: boolean) => {
    f64(b.start); f64(b.duration); if (withStage) u8(b.stage ?? (p.lowerStages?.length ?? 0)); u8(b.engine);
    for (let i = 0; i < 3; i++) f64(b.direction[i]);
    if (b.frameRaw !== undefined) u8(b.frameRaw);
    else if (b.frame.kind === 'inertial') u8(0); else { u8(1); str(b.frame.body); }
  };
  if (p.format === 1) { stage(p.spacecraft); u16(p.burns.length); for (const b of p.burns) burn(b, false); }
  else {
    const stages = [...(p.lowerStages ?? []), p.spacecraft];
    u8(p.stageCountRaw ?? stages.length); for (const s of stages) stage(s);
    // Actions in the order given: burns in array order, each separation (in array order) before the first burn
    // at or after it, so unsorted burns or separations give out-of-order actions.
    const seps = p.separations ?? []; const acts: [number, any][] = []; let j = 0;
    for (const b of p.burns) { while (j < seps.length && seps[j].time <= b.start) acts.push([1, seps[j++]]); acts.push([0, b]); }
    while (j < seps.length) acts.push([1, seps[j++]]);
    u16(acts.length);
    acts.forEach(([k, a], i) => { u8(i === 0 && p.actionKindRaw !== undefined ? p.actionKindRaw : k); if (k === 0) burn(a, true); else f64(a.time); });
  }
  if (p.now !== undefined) {
    const n = p.seedCountRaw ?? p.burns.findLastIndex((b: any) => b.seed !== undefined) + 1;
    f64(p.now); u16(n);
    for (let i = 0; i < n; i++) { const s = p.burns[i]?.seed ?? '0'.repeat(16); u8(p.seedKindRaw ?? 1); u32(parseInt(s.slice(8), 16)); u32(parseInt(s.slice(0, 8), 16)); }
  }
  return Uint8Array.from(out);
}

/** The plan as the wire bytes describe it (decodePlan's shape: format 2/3 have a stage on every burn, lowerStages, separations). */
function canon(p: any): MissionPlan {
  const eng = (e: any) => ({ thrust: e.thrust, isp: e.isp, ...(p.format === 3 && e.restartable === false ? { restartable: false } : {}), ...(p.format === 3 && e.throttleable === false ? { throttleable: false } : {}) });
  const stg = (s: any) => ({ wetMass: s.wetMass, dryMass: s.dryMass, engines: s.engines.map(eng) });
  const st = p.start.kind === 'state' ? { kind: 'state', center: p.start.center, state: [...p.start.state] }
    : { kind: 'launch', site: p.start.site, params: [...p.start.params], ...(p.start.ascent ? { ascent: p.start.ascent } : {}) };
  const lower = p.format === 1 ? [] : (p.lowerStages ?? []);
  const burns = p.burns.map((b: any) => {
    const o: any = { start: b.start, duration: b.duration, engine: b.engine, direction: [...b.direction], frame: b.frame.kind === 'inertial' ? { kind: 'inertial' } : { kind: 'orbital', body: b.frame.body } };
    return p.format === 1 ? o : { start: o.start, duration: o.duration, stage: b.stage ?? lower.length, engine: o.engine, direction: o.direction, frame: o.frame };
  });
  const base: any = { format: p.format, model: p.model, data: p.data, epoch: p.epoch, duration: p.duration, rtol: p.rtol, start: st, spacecraft: stg(p.spacecraft), burns };
  if (p.format !== 1) { base.lowerStages = lower.map(stg); base.separations = (p.separations ?? []).map((s: any) => ({ time: s.time })); }
  if (p.now !== undefined) { base.now = p.now; base.burns = base.burns.map((o: any, i: number) => (p.burns[i].seed === undefined ? o : { ...o, seed: p.burns[i].seed })); }
  return base;
}

const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex') || '-';

interface Case {
  readonly name: string;
  /** The plan string the core and decodePlan read. */
  readonly s: string;
  /** The plan the bytes describe (null: they describe none, a decode-only case). */
  readonly plan: MissionPlan | null;
  /** Issue codes (validator) or decode error prefix the case is there to exercise, checked on the TypeScript side. */
  readonly expects: readonly string[];
}

/** The section-12 text of one case, and the TypeScript side's codes / decode error. */
function caseText(c: Case): { text: string; codes: Set<string>; decodeErr: string | null } {
  const L = [`plan 0 ${c.s}`];
  let decodeErr: string | null = null;
  try {
    L.push(`decode ok ${encodePlan(decodePlan(c.s))}`);
  } catch (e) {
    decodeErr = (e as Error).message;
    L.push(`decode err ${hex(decodeErr)}`);
  }
  const codes = new Set<string>();
  if (c.plan) {
    const p = c.plan;
    const ns = p.format === 1 ? 1 : 1 + (p.lowerStages?.length ?? 0);
    for (const mode of ['full', 'structural'] as const) {
      for (const afs of [...new Set([undefined, 0, 1, ns - 1])]) {
        const is = validatePlanIssues(p, { launch: mode, ...(afs === undefined ? {} : { ascentFirstStage: afs }) });
        L.push(`issues ${mode} ${afs ?? -1} ${is.length}`);
        for (const i of is) {
          codes.add(i.code);
          L.push(`issue ${i.code} ${hex(i.path)} ${i.burn ?? -1} ${hex(i.message)}`);
        }
      }
    }
  }
  return { text: L.join('\n') + '\n', codes, decodeErr };
}

function cases(): Case[] {
  const fp = STAGED.DATA;
  const out: Case[] = [];
  const add = (name: string, p: any, expects: string[] = [], describes = true) => {
    out.push({ name, s: toBase64Url(rawEncode(p)), plan: describes ? canon(p) : null, expects });
  };
  const addString = (name: string, s: string, expects: string[]) => out.push({ name, s, plan: null, expects });

  // The corpus: every replay-corpus plan and every campaign mission's initial plan.
  for (const c of replayCorpus(fp)) add(`corpus/${c.name}`, c.plan);
  for (const m of CAMPAIGN as readonly CompleteMission[]) add(`initial/${m.id}`, initialMissionPlan(m, fp));

  // Hand-made valid bases: format 1 state and parking-orbit launch, format 2 state (staged) and vehicle launch,
  // format 3 direct injection with propulsion flags.
  const sc = { wetMass: 2000, dryMass: 800, engines: [{ thrust: 400, isp: 310 }, { thrust: 22, isp: 220 }] };
  const burn = (start: number, duration: number, extra: any = {}) => ({ start, duration, engine: 0, direction: [1, 0, 0], frame: { kind: 'inertial' }, ...extra });
  const S1 = { format: 1, model: 2, data: fp, epoch: 8.5e8, duration: 86400, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546.05, 0] }, spacecraft: sc,
    burns: [burn(100, 50, { engine: 1, direction: [0, 1, 0] }), burn(1000, 5, { frame: { kind: 'orbital', body: 'moon' } })] };
  const L1 = { format: 1, model: 2, data: fp, epoch: 8.6e8, duration: 86400, rtol: 1e-10, start: { kind: 'launch', site: 'cape-canaveral', params: [8.6e8, 45, 300e3] }, spacecraft: sc, burns: [burn(5000, 30)] };
  const lower = { wetMass: 3e5, dryMass: 2e4, engines: [{ thrust: 4e6, isp: 300 }] };
  const S2 = { format: 2, model: 2, data: fp, epoch: 8.5e8, duration: 86400, rtol: 1e-10, start: S1.start, lowerStages: [lower], spacecraft: sc, separations: [{ time: 500 }],
    burns: [burn(100, 50, { stage: 0 }), burn(1000, 5, { stage: 1 })] };
  const V2 = { format: 2, model: 2, data: fp, epoch: 8.5e8, duration: 86400, rtol: 1e-9, start: { kind: 'launch', site: 'baikonur', params: [8.5e8, 63, 200e3, 540, 13.5, 1], ascent: 'vehicle' },
    lowerStages: [lower], spacecraft: sc, separations: [{ time: 600 }, { time: 700 }],
    burns: [burn(650, 30, { stage: 0, frame: { kind: 'orbital', body: 'earth' } }), burn(900, 10, { stage: 1, engine: 1, direction: [0, 0, 1] })] };
  const D3 = { format: 3, model: 2, data: fp, epoch: 9e8, duration: 3 * 86400, rtol: 1e-10, start: { kind: 'launch', site: 'kourou', params: [9e8, 90, 1.2e7, 300e3, 900], ascent: 'direct' },
    lowerStages: [{ wetMass: 4e5, dryMass: 2.4e4, engines: [{ thrust: 8e6, isp: 311, restartable: false, throttleable: false }] }, { wetMass: 1e5, dryMass: 4e3, engines: [{ thrust: 9.8e5, isp: 348, throttleable: false }] }],
    spacecraft: { wetMass: 3000, dryMass: 1200, engines: [{ thrust: 400, isp: 320, restartable: false }, { thrust: 20, isp: 220 }] }, separations: [{ time: 1000 }],
    burns: [burn(2000, 30, { stage: 2, frame: { kind: 'orbital', body: 'earth' } }), burn(5000, 30, { stage: 2, engine: 1, frame: { kind: 'orbital', body: 'earth' } })] };
  // Flights in progress (model 4): format 4 around each plan format, part way, at an ignition (fired or not) and at the end.
  const s1 = '0123456789abcdef', s2 = 'ffffffff00000001';
  const F1 = { ...S1, model: 4, now: 500, burns: [{ ...S1.burns[0], seed: s1 }, S1.burns[1]] };
  const F1end = { ...F1, now: 86400, burns: [F1.burns[0], { ...S1.burns[1], seed: s2 }] };
  const F1due = { ...F1, now: 1000 };
  const F1lit = { ...F1end, now: 1000 };
  const FL = { ...L1, model: 4, now: 700 };
  const F2 = { ...S2, model: 4, now: 600, burns: [{ ...S2.burns[0], seed: s2 }, S2.burns[1]] };
  const F3 = { ...D3, model: 4, now: 2010, burns: [{ ...D3.burns[0], seed: s1 }, D3.burns[1]] };
  const bases = { S1, L1, S2, V2, D3, F1, F1end, F1due, F1lit, FL, F2, F3 } as Record<string, any>;
  for (const [k, b] of Object.entries(bases)) add(`base/${k}`, b);

  /** A copy of base b with fn applied. */
  const mut = (b: any, fn: (c: any) => void) => { const c = structuredClone(b); fn(c); return c; };
  const bad = (name: string, b: any, expects: string[], fn: (c: any) => void, describes = true) => add(`invalid/${name}`, mut(b, fn), expects, describes);

  // One or more per validator issue code.
  bad('format-staged-in-1', V2, ['format'], (c) => { c.format = 1; });
  bad('format-direct-in-2', D3, ['format'], (c) => { c.format = 2; });
  bad('range-epoch-nan', S1, ['range'], (c) => { c.epoch = NaN; });
  bad('range-epoch-late', S1, ['range'], (c) => { c.epoch = LIMITS.latest + 1; });
  bad('range-epoch-early', S1, ['range'], (c) => { c.epoch = -LIMITS.maxEpoch - 1; });
  bad('range-end-late', S1, ['range'], (c) => { c.epoch = LIMITS.latest - 86399; });
  bad('range-duration-long', S1, ['range'], (c) => { c.duration = LIMITS.maxDuration + 1; });
  bad('range-duration-zero', S1, ['range'], (c) => { c.duration = 0; });
  bad('range-rtol', S1, ['range'], (c) => { c.rtol = 1e-3; });
  bad('range-state', S1, ['range'], (c) => { c.start.state[0] = 1e30; });
  bad('range-velocity-inf', S1, ['range'], (c) => { c.start.state[4] = Infinity; });
  bad('range-burn-start', S1, ['range'], (c) => { c.burns[0].start = -1; });
  bad('range-burn-duration', S1, ['range'], (c) => { c.burns[0].duration = 0; });
  bad('range-wet-mass', S1, ['range'], (c) => { c.spacecraft.wetMass = 0; });
  bad('range-thrust', S1, ['range'], (c) => { c.spacecraft.engines[0].thrust = -1; });
  bad('range-isp-nan', S1, ['range'], (c) => { c.spacecraft.engines[0].isp = NaN; });
  bad('range-separation', S2, ['range'], (c) => { c.separations[0].time = -5; });
  bad('id-center', S1, ['id'], (c) => { c.start.center = 'Earth'; });
  bad('id-center-long', S1, ['id'], (c) => { c.start.center = 'a'.repeat(LIMITS.maxIdLength + 1); });
  bad('id-frame-body', S1, ['id'], (c) => { c.burns[1].frame.body = 'x y'; });
  bad('id-site', L1, ['id'], (c) => { c.start.site = 'Cape'; });
  bad('launch-params-too-few', L1, ['launch-params'], (c) => { c.start.params = [c.epoch, 45]; });
  bad('launch-params-too-many', L1, ['launch-params'], (c) => { c.start.params = [c.epoch, 45, 300e3, 600, 0, 0, 0]; });
  bad('launch-params-limit', L1, ['launch-params'], (c) => { c.start.params = [c.epoch, ...Array(LIMITS.maxLaunchParams).fill(1)]; });
  bad('launch-params-nan', L1, ['launch-params'], (c) => { c.start.params = [c.epoch, 45, 300e3, 600, NaN]; });
  bad('launch-params-direct-count', D3, ['launch-params'], (c) => { c.start.params = c.start.params.slice(0, 4); });
  bad('launch-epoch', L1, ['launch-epoch'], (c) => { c.start.params[0] = c.epoch + 1; });
  bad('launch-ascent', L1, ['launch-ascent'], (c) => { c.start.params = [c.epoch, 45, 300e3, -5]; });
  bad('launch-duration', L1, ['launch-duration'], (c) => { c.duration = 100; c.burns = []; });
  bad('launch-site', L1, ['launch-site'], (c) => { c.start.site = 'nowhere'; });
  bad('launch-site-direct', D3, ['launch-site'], (c) => { c.start.site = 'nowhere'; });
  bad('launch-azimuth', L1, ['launch-azimuth'], (c) => { c.start.params[1] = 270; });
  bad('launch-azimuth-direct', D3, ['launch-azimuth'], (c) => { c.start.params[1] = 270; });
  bad('launch-altitude', L1, ['launch-altitude'], (c) => { c.start.params[2] = 0; });
  bad('launch-altitude-high', L1, ['launch-altitude'], (c) => { c.start.params[2] = 3e6; });
  bad('launch-altitude-direct', D3, ['launch-altitude'], (c) => { c.start.params[3] = 1e3; });
  bad('launch-c3', D3, ['launch-c3'], (c) => { c.start.params[2] = 1e9; });
  bad('launch-mode', L1, ['launch-mode'], (c) => { c.start.params = [c.epoch, 45, 300e3, 600, 0, 2]; });
  bad('burn-before-insertion', L1, ['burn-before-insertion'], (c) => { c.burns[0].start = 10; });
  bad('mass-order', S1, ['mass-order'], (c) => { c.spacecraft.dryMass = 3000; });
  bad('engines-none', S1, ['engines'], (c) => { c.spacecraft.engines = []; c.burns = []; });
  bad('engines-too-many', S1, ['engines'], (c) => { c.spacecraft.engines = Array(LIMITS.maxEngines + 1).fill(sc.engines[0]); });
  bad('burns-too-many', S1, ['burns'], (c) => { c.burns = Array.from({ length: LIMITS.maxBurns + 1 }, (_, i) => burn(10 * i, 1)); });
  bad('burn-engine', S1, ['burn-engine'], (c) => { c.burns[0].engine = 3; });
  bad('burn-engine-staged', S2, ['burn-engine'], (c) => { c.burns[0].engine = 1; });
  bad('burn-direction-zero', S1, ['burn-direction'], (c) => { c.burns[0].direction = [0, 0, 0]; });
  bad('burn-direction-huge', S1, ['burn-direction'], (c) => { c.burns[0].direction = [2e6, 0, 0]; });
  bad('burn-direction-nan', S1, ['burn-direction'], (c) => { c.burns[0].direction = [NaN, 1, 0]; });
  bad('burn-overlap', S1, ['burn-overlap'], (c) => { c.burns[1].start = 120; });
  bad('stages-vehicle-none', V2, ['stages'], (c) => { c.lowerStages = []; c.separations = []; c.burns = c.burns.map((b: any) => ({ ...b, stage: 0 })); });
  bad('stages-too-many', S2, ['stages'], (c) => { c.lowerStages = Array(LIMITS.maxStages).fill(lower); });
  bad('burn-stage-index', S2, ['burn-stage'], (c) => { c.burns[1].stage = 5; });
  bad('burn-stage-active', S2, ['burn-stage'], (c) => { c.burns[0].stage = 1; });
  bad('burn-spans-separation', S2, ['burn-spans-separation'], (c) => { c.separations[0].time = 120; });
  bad('separation-last', S2, ['separation-last'], (c) => { c.separations = [{ time: 500 }, { time: 600 }]; });
  bad('separation-before-insertion', V2, ['separation-before-insertion'], (c) => { c.separations[0].time = 100; });
  bad('action-order-unsorted', S2, ['action-order'], (c) => { c.separations = [{ time: 700 }, { time: 600 }]; c.burns = [burn(100, 50, { stage: 0 })]; });
  bad('action-order-too-many', S2, ['action-order'], (c) => { c.separations = Array.from({ length: LIMITS.maxSeparations + 1 }, (_, i) => ({ time: 500 + i })); c.burns = [burn(100, 50, { stage: 0 })]; });
  bad('engine-restart', D3, ['engine-restart'], (c) => { c.burns.push(burn(8000, 10, { stage: 2, engine: 0 })); });
  bad('engine-restart-ascent', D3, ['engine-restart'], (c) => { c.lowerStages[1].engines[0].restartable = false; c.separations = []; c.burns = [burn(2000, 30, { stage: 1 })]; });
  bad('engine-throttle', D3, ['engine-throttle'], (c) => { c.spacecraft.engines[1].throttleable = false; });

  // The clock and the seeds of a flight in progress.
  bad('now-past-the-end', F1end, ['now'], (c) => { c.now = 86401; });
  bad('now-before-the-start', F1, ['now'], (c) => { c.now = -1; delete c.burns[0].seed; });
  bad('now-before-the-start-direct', F3, ['now'], (c) => { c.now = 0; delete c.burns[0].seed; });
  bad('now-nan', F1, ['now'], (c) => { c.now = NaN; });
  bad('seed-missing', F1, ['seed'], (c) => { delete c.burns[0].seed; });
  bad('seed-too-early', F1, ['seed'], (c) => { c.burns[1].seed = s2; });
  bad('seed-in-model-3', F1, ['seed'], (c) => { c.model = 3; });

  // One or more per decoder rejection (core plan.rs from_base64url / parse_plan / decode_plan, plan.ts decodePlan).
  const good = toBase64Url(rawEncode(S1));
  const bytes = rawEncode(S1);
  const patched = (i: number, v: number) => { const b = Uint8Array.from(bytes); b[i] = v; return toBase64Url(b); };
  addString('decode/too-long', 'A'.repeat(LIMITS.maxEncodedLength + 4), ['plan string is too long']);
  addString('decode/impossible-length', good + 'A'.repeat((5 - (good.length % 4)) % 4), ['plan string has an impossible length']);
  addString('decode/invalid-character', `${good.slice(0, 4)}!${good.slice(5)}`, ['plan string has an invalid character']);
  addString('decode/bad-magic', patched(0, 0), ['not a mission plan']);
  addString('decode/unsupported-format', patched(1, 9), ['unsupported plan format']);
  addString('decode/truncated', toBase64Url(bytes.slice(0, bytes.length - 3)), ['plan is truncated']);
  addString('decode/trailing', toBase64Url(Uint8Array.from([...bytes, 0])), ['plan has 1 unexpected trailing bytes']);
  addString('decode/unknown-start-kind', patched(32, 9), ['unknown start kind']);
  bad('decode/start-tag-vehicle-in-1', L1, ['unknown start kind', 'format'], (c) => { c.start.ascent = 'vehicle'; });
  bad('decode/bad-id-length', S1, ['start.center: bad id length'], (c) => { c.start.center = ''; }, false);
  bad('decode/frame-kind', S1, ['burns[0]: unknown frame kind'], (c) => { c.burns[0].frameRaw = 7; }, false);
  bad('decode/engine-flag-bits', D3, ['unknown engine flag bits'], (c) => { c.spacecraft.engines[1].flagsRaw = 4; }, false);
  bad('decode/action-kind', S2, ['actions[0]: unknown action kind'], (c) => { c.actionKindRaw = 5; }, false);
  bad('decode/stage-count-zero', S2, ['a vehicle needs 1-'], (c) => { c.stageCountRaw = 0; }, false);
  bad('decode/burns-staged-too-many', S2, ['too many burns', 'burns'], (c) => { c.separations = []; c.lowerStages = []; c.burns = Array.from({ length: LIMITS.maxBurns + 1 }, (_, i) => burn(10 * i, 1, { stage: 0 })); });
  bad('decode/actions-too-many', S2, ['too many actions', 'burns'], (c) => { c.separations = []; c.lowerStages = []; c.burns = Array.from({ length: LIMITS.maxBurns + LIMITS.maxSeparations + 1 }, (_, i) => burn(10 * i, 1, { stage: 0 })); });
  bad('decode/seed-kind', F1, ['unknown seed kind'], (c) => { c.seedKindRaw = 2; }, false);
  bad('decode/seed-count', F1, ['seeds for 2 burns'], (c) => { c.seedCountRaw = 3; }, false);
  // Non-canonical base64url: stray low bits in the last character.
  const tail = good.length % 4;
  if (tail !== 0) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(good[good.length - 1]);
    addString('decode/non-canonical', good.slice(0, -1) + alphabet[last ^ 1], ['plan string is not canonical']);
  }
  return out;
}

/** Validator codes a wire plan cannot carry (see the header). */
const NOT_ON_THE_WIRE = new Set(['model', 'data', 'start-kind', 'start-state', 'burn-frame', 'engine-flags', 'ascent']);
/** Every PlanIssueCode (src/mission/plan.ts). */
const ALL_CODES = ['format', 'model', 'data', 'range', 'id', 'start-kind', 'start-state', 'launch-params', 'launch-epoch', 'launch-ascent', 'launch-duration', 'launch-site',
  'launch-azimuth', 'launch-altitude', 'launch-mode', 'burn-before-insertion', 'mass-order', 'engines', 'burns', 'burn-engine', 'burn-direction', 'burn-frame', 'burn-overlap',
  'stages', 'burn-stage', 'burn-spans-separation', 'separation-last', 'separation-before-insertion', 'action-order', 'ascent', 'engine-flags', 'engine-restart', 'engine-throttle',
  'launch-c3', 'seed', 'now'];
/** Every error the core's decoder (core/src/mission/plan.rs from_base64url, parse_plan, decode_plan) can return, as a message prefix. */
const CORE_DECODE_ERRORS = ['plan string is too long', 'plan string has an impossible length', 'plan string has an invalid character', 'plan string is not canonical',
  'not a mission plan', 'unsupported plan format', 'plan is truncated', 'bad id length', 'id has invalid characters', 'unexpected trailing bytes', 'too many launch parameters',
  'unknown start kind', 'too many engines', 'unknown engine flag bits', 'unknown frame kind', 'too many burns', 'a vehicle needs 1-', 'too many actions', 'too many separations',
  'unknown action kind', 'unknown seed kind', 'seeds for', 'actions are not in time order', 'invalid plan: '];

it.skipIf(!WASM || !existsSync(WASM))('the core plan checks agree with the TypeScript plan validation', async () => {
  const { instance } = await WebAssembly.instantiate(readFileSync(WASM), { env: { on_step: () => 1 } });
  const X = instance.exports as any;
  const run = (text: string): { mismatches: number; report: string } => {
    const b = new TextEncoder().encode(text);
    const p = X.alloc(b.length);
    new Uint8Array(X.memory.buffer, p, b.length).set(b);
    const mismatches = X.run_section(12, p, b.length) >>> 0;
    X.dealloc(p, b.length);
    const report = new TextDecoder().decode(new Uint8Array(X.memory.buffer, X.report_ptr(), X.report_len()));
    return { mismatches, report };
  };

  const all = cases();
  const differ: Record<string, string> = {};
  const codesSeen = new Set<string>();
  const decodeErrs: string[] = [];
  const unexercised: string[] = [];
  let corpusValid = 0;
  for (const c of all) {
    const { text, codes, decodeErr } = caseText(c);
    for (const k of codes) codesSeen.add(k);
    if (decodeErr) decodeErrs.push(decodeErr);
    // The case must exercise what it is there for, on the TypeScript side.
    for (const e of c.expects) if (!codes.has(e) && !(decodeErr ?? '').includes(e)) unexercised.push(`${c.name}: ${e}`);
    if ((c.name.startsWith('corpus/') || c.name.startsWith('base/')) && !decodeErr) corpusValid++;
    const { mismatches, report } = run(text);
    if (mismatches !== 0) differ[c.name] = report;
  }
  console.log(`plan validation parity: ${all.length} plans, ${codesSeen.size} TypeScript issue codes, ${new Set(decodeErrs).size} distinct decode errors, ${Object.keys(differ).length} disagreement(s)`);
  for (const [k, v] of Object.entries(differ)) console.log(`${k}${KNOWN_DIFFERENCES[k] ? ' (known)' : ''}: ${v}`);

  expect(unexercised).toEqual([]);
  expect(corpusValid).toBeGreaterThan(50);
  // Coverage: every validator code a wire plan can carry, and every decoder rejection of the core.
  expect(ALL_CODES.filter((k) => !NOT_ON_THE_WIRE.has(k) && !codesSeen.has(k))).toEqual([]);
  expect(CORE_DECODE_ERRORS.filter((e) => !decodeErrs.some((m) => m.includes(e)))).toEqual([]);
  // Agreement, apart from the documented known differences (each must still differ).
  expect(Object.keys(differ).sort()).toEqual(Object.keys(KNOWN_DIFFERENCES).sort());
});
