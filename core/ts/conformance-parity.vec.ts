/**
 * The editor's mission rule check against the core's (#57), live, in V8 (Node).
 *
 * The browser decides in TypeScript whether a plan conforms to its mission
 * (src/mission/objectives.ts checkPlanConformance: the editor's rule warnings,
 * src/app/missions.ts, and the server tests' stand-in verifier). The core has
 * its own port (core/src/mission/objectives.rs check_plan_conformance, run by
 * verify.rs check_rules), which is the authority for the leaderboard. This
 * test runs both over the same plans and fails on any difference.
 *
 * How the core is asked: through its existing verifier exports (wasm.rs
 * verifier_new / verifier_direct, op "check"; no new exports). A rule
 * violation comes back as `detail.issues` (code, path, message: check_rules,
 * i.e. the conformance issues followed by the leaderboard's own server
 * rules). Every case is built so that the plan is valid (validatePlanIssues)
 * and no server rule fires (checked on the TypeScript side with
 * check-engine.ts checkRules), so the core's issues are exactly its
 * conformance issues; a conforming plan comes back `ok`. Compared: conforming
 * or not, and every issue's code, path and message, in order.
 *
 * Missions: every campaign mission, against the core's built-in mission data
 * (its initial plan, every committed reference solution of
 * test/fixtures/campaign-solutions.json, and plans that break each rule the
 * campaign uses), plus synthetic versioned missions, given to the core as a
 * replacement mission-data.json, for the rule kinds no campaign mission uses
 * (a given start state, a fixed free-delivery launch with an altitude band,
 * direct injection with C3 and altitude bands, a non-restartable vehicle).
 *
 * Coverage: the conformance codes are read from both sources (every `add(code`
 * in checkPlanConformance and check_plan_conformance); the two lists must be
 * equal and every code must be raised by at least one case.
 *
 * KNOWN_DIFFERENCES lists cases where the two sides disagree today, each with
 * an issue: the test stays green on them but fails on any new disagreement,
 * and on a known one that goes away (so the entry is removed with the fix).
 *
 * Run by core/scripts/test.sh with CORE_WASM (skipped without it).
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import missionData from '../../core/data/mission-data.json';
import { CAMPAIGN } from '../../src/mission/campaign';
import { LAUNCH_SITES, launchToParams } from '../../src/mission/launch';
import { allowedSites, checkPlanConformance, fixedLaunch, initialMissionPlan, vehicleLaunch, type CompleteMission, type MissionDefinition } from '../../src/mission/objectives';
import { encodePlan, makePlan, validatePlanIssues, type MissionPlan } from '../../src/mission/plan';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { checkRules } from '../../server/leaderboard/check-engine';
import { flownSolution, SOLUTIONS } from '../../test/helpers/campaign-solutions';
import { wasmVerifier } from './wasm-verifier';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const WASM = ENV.CORE_WASM ?? '';
const DAY = 86400;

/**
 * Case name -> why the two sides differ (and the issue filed for it). Empty
 * when they agree everywhere.
 */
const KNOWN_DIFFERENCES: Record<string, string> = {};

/** The conformance codes a source raises: every `add('code'` / `add("code"` inside the named function. */
function codesIn(path: string, start: string): string[] {
  const src = readFileSync(new URL(path, import.meta.url), 'utf8');
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`${start} not found in ${path}`);
  const body = src.slice(i, src.indexOf('\n}\n', i));
  return [...new Set([...body.matchAll(/add\(\s*['"]([a-z0-9-]+)['"]/g)].map((m) => m[1]))].sort();
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A copy of p with fn applied, its format recomputed (the fields decide it). */
function mut(p: MissionPlan, fn: (c: any) => void): MissionPlan {
  const c = structuredClone(p) as any;
  fn(c);
  const { format: _f, model, ...rest } = c;
  return { ...makePlan(rest), model };
}

interface Case {
  readonly name: string;
  readonly mission: MissionDefinition;
  /** Which core instance knows the mission: the built-in data, or the synthetic catalog. */
  readonly synthetic: boolean;
  readonly plan: MissionPlan;
  /** The conformance codes the case is there to raise (TypeScript side, as a set); [] for a conforming plan. */
  readonly expects: readonly string[];
}

const T0 = (Date.UTC(2027, 0, 10, 12) - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184;
const CRAFT = { wetMass: 3000, dryMass: 1200, engines: [{ thrust: 400, isp: 320 }, { thrust: 20, isp: 220 }] };
const LEO = [7e6, 0, 0, 0, 7546.05, 0];
const SCORING = { deltaVRef: 3000, deltaVWeight: 1, timeRef: 5 * DAY, timeWeight: 1 };
const BOOSTERS = [
  { wetMass: 4e5, dryMass: 2.4e4, engines: [{ thrust: 8e6, isp: 311, restartable: false, throttleable: false }] },
  { wetMass: 1e5, dryMass: 4e3, engines: [{ thrust: 9.8e5, isp: 348, restartable: false, throttleable: false }] },
];

/** Synthetic versioned missions for the rule kinds the campaign does not use. */
const STATE_MISSION: MissionDefinition = {
  id: 'parity-state', title: 'Given orbit', version: 1, objectives: [{ kind: 'max-time', max: 10 * DAY }], scoring: SCORING,
  epoch: T0, start: { kind: 'state', center: 'earth', state: LEO }, spacecraft: CRAFT, maxDuration: 10 * DAY,
};
const FIXED_MISSION: MissionDefinition = {
  id: 'parity-fixed', title: 'Free delivery', version: 1, objectives: [{ kind: 'max-time', max: 10 * DAY }], scoring: SCORING,
  epoch: T0, start: { kind: 'launch', site: 'kourou', azimuthDeg: 90, altitudeM: 200e3 }, spacecraft: CRAFT, maxDuration: 10 * DAY,
  rules: { launchOnly: true, sites: ['kourou', 'cape-canaveral'], window: [T0, T0 + 30 * DAY], altitude: [180e3, 400e3], launch: fixedLaunch(200e3) },
};
const DIRECT_MISSION: MissionDefinition = {
  id: 'parity-direct', title: 'Direct injection', version: 1, objectives: [{ kind: 'max-time', max: 10 * DAY }], scoring: SCORING,
  epoch: T0, start: { kind: 'launch', site: 'kourou', azimuthDeg: 90, altitudeM: 200e3 }, spacecraft: CRAFT, maxDuration: 10 * DAY,
  rules: {
    launchOnly: true, sites: ['kourou'], window: [T0, T0 + 30 * DAY], launchModes: ['direct'], nonRestartableVehicle: true,
    vehicle: { ...vehicleLaunch(BOOSTERS, [180e3, 1000e3]), direct: { injectionAltitude: [200e3, 600e3], c3: [0, 2e7] } },
  },
};
const SYNTHETIC = [STATE_MISSION, FIXED_MISSION, DIRECT_MISSION];

function cases(fp: string): Case[] {
  const out: Case[] = [];
  const add = (name: string, mission: MissionDefinition, plan: MissionPlan, expects: string[], synthetic = false) => out.push({ name, mission, synthetic, plan, expects });

  for (const m of CAMPAIGN as readonly CompleteMission[]) {
    const id = m.id;
    const base = initialMissionPlan(m, fp);
    const V = m.rules.vehicle!;
    const c = (name: string, plan: MissionPlan, expects: string[]) => add(`${id}/${name}`, m, plan, expects);
    c('initial', base, []);
    for (const site of Object.keys(SOLUTIONS[id] ?? {})) c(`solution/${site}`, flownSolution(m, site, fp), []);
    // The spacecraft, bit for bit.
    c('spacecraft-wet-mass', mut(base, (p) => { p.spacecraft.wetMass += 1; }), ['spacecraft']);
    c('spacecraft-dry-mass', mut(base, (p) => { p.spacecraft.dryMass *= 0.99; }), ['spacecraft']);
    c('spacecraft-thrust', mut(base, (p) => { p.spacecraft.engines[0].thrust *= 1.1; }), ['spacecraft']);
    c('spacecraft-isp', mut(base, (p) => { p.spacecraft.engines[0].isp += 1; }), ['spacecraft']);
    c('spacecraft-engine-count', mut(base, (p) => { p.spacecraft.engines.push({ ...p.spacecraft.engines[0] }); }), ['spacecraft']);
    c('spacecraft-flags', mut(base, (p) => { p.spacecraft.engines[0].throttleable = false; }), ['spacecraft']);
    // The vehicle below it.
    c('vehicle-stage', mut(base, (p) => { p.lowerStages[0].wetMass += 1; }), ['vehicle']);
    c('vehicle-stage-count', mut(base, (p) => { p.lowerStages.push(structuredClone(p.lowerStages[p.lowerStages.length - 1])); }), ['vehicle']);
    c('old-version-free-delivery', mut(base, (p) => { delete p.start.ascent; p.lowerStages = []; }), ['start-kind']);
    c('stages-without-vehicle-launch', mut(base, (p) => { delete p.start.ascent; }), ['start-kind']);
    // Duration and start.
    c('duration', mut(base, (p) => { p.duration = m.maxDuration + 1; }), ['duration']);
    c('state-start', mut(base, (p) => { p.start = { kind: 'state', center: 'earth', state: LEO }; }), ['start-kind']);
    // Sites: not offered (with its reason), and not listed at all.
    const allowed = allowedSites(m) ?? [];
    const notOffered = m.launchSites?.find((s) => !s.offered)?.site;
    const unlisted = LAUNCH_SITES.find((s) => !allowed.includes(s.id) && !m.launchSites?.some((o) => o.site === s.id))?.id;
    for (const [k, site] of [['site-not-offered', notOffered], ['site-not-allowed', unlisted]] as const) {
      if (!site) continue;
      // An azimuth the site's corridor allows (the plan must stay valid).
      const plan = [90, 45, 135, 0, 180, 270, 315, 225, 20, 160, 340, 200].map((az) => mut(base, (p) => {
        p.start.site = site;
        p.start.params = launchToParams({ mode: 'parking-orbit', siteId: site, launchTime: p.epoch, azimuthDeg: az, altitudeM: p.start.params[2], ascentTimeS: p.start.params[3], downrangeDeg: p.start.params[4] });
      })).find((p) => validatePlanIssues(p).length === 0);
      if (plan) c(k, plan, ['launch-site']);
    }
    // The launch window.
    const w = m.rules.window;
    if (w) {
      for (const [k, t] of [['window-late', w[1] + DAY], ['window-early', w[0] - DAY]] as const) {
        c(k, mut(base, (p) => { p.epoch = t; p.start.params[0] = t; }), ['launch-window']);
      }
    }
    // Launch mode, parking altitude band, the vehicle's fixed ascent.
    c('launch-mode-direct', mut(base, (p) => { p.start.ascent = 'direct'; p.start.params = [p.epoch, p.start.params[1], 1.2e7, 300e3, 900]; }), ['launch-mode']);
    c('parking-altitude', mut(base, (p) => { p.start.params[2] = V.altitude[1] + 500e3; }), ['launch-altitude']);
    c('ascent-time', mut(base, (p) => { p.start.params[3] += 10; }), ['launch-ascent']);
    c('downrange', mut(base, (p) => { p.start.params[4] += 1; }), ['launch-ascent']);
    c('circularization', mut(base, (p) => { p.start.params[5] = 1; }), ['launch-ascent']);
  }

  // Synthetic missions.
  const s = (m: MissionDefinition, name: string, plan: MissionPlan, expects: string[]) => add(`${m.id}/${name}`, m, plan, expects, true);
  const st = makePlan({ data: fp, epoch: T0, duration: 5 * DAY, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: LEO }, spacecraft: CRAFT, burns: [] });
  s(STATE_MISSION, 'conforming', st, []);
  s(STATE_MISSION, 'start-state', mut(st, (p) => { p.start.state[0] += 1; }), ['start-state']);
  s(STATE_MISSION, 'start-center', mut(st, (p) => { p.start.center = 'moon'; }), ['start-state']);
  s(STATE_MISSION, 'start-epoch', mut(st, (p) => { p.epoch += 60; }), ['launch-window']);
  s(STATE_MISSION, 'launch-start', mut(st, (p) => { p.start = { kind: 'launch', site: 'kourou', params: launchToParams({ mode: 'parking-orbit', siteId: 'kourou', launchTime: T0, azimuthDeg: 90, altitudeM: 200e3 }) }; }), ['start-kind']);
  s(STATE_MISSION, 'stages-added', mut(st, (p) => { p.lowerStages = [structuredClone(BOOSTERS[1])]; p.separations = [{ time: 100 }]; }), ['vehicle']);

  const fx = makePlan({ data: fp, epoch: T0, duration: 5 * DAY, rtol: 1e-10, start: { kind: 'launch', site: 'kourou', params: launchToParams({ mode: 'parking-orbit', siteId: 'kourou', launchTime: T0, azimuthDeg: 90, altitudeM: 200e3 }) }, spacecraft: CRAFT, burns: [] });
  s(FIXED_MISSION, 'conforming', fx, []);
  s(FIXED_MISSION, 'fixed-altitude', mut(fx, (p) => { p.start.params[2] = 300e3; }), ['launch-altitude']);
  s(FIXED_MISSION, 'altitude-band', mut(fx, (p) => { p.start.params[2] = 500e3; }), ['launch-altitude']);
  s(FIXED_MISSION, 'fixed-ascent-time', mut(fx, (p) => { p.start.params[3] += 10; }), ['launch-ascent']);
  s(FIXED_MISSION, 'fixed-downrange', mut(fx, (p) => { p.start.params[4] += 1; }), ['launch-ascent']);
  s(FIXED_MISSION, 'fixed-circularization', mut(fx, (p) => { p.start.params[5] = 1; }), ['launch-ascent']);
  s(FIXED_MISSION, 'fixed-short-params', mut(fx, (p) => { p.start.params = p.start.params.slice(0, 3); }), []);
  s(FIXED_MISSION, 'vehicle-launch', mut(fx, (p) => { p.start.ascent = 'vehicle'; p.lowerStages = structuredClone(BOOSTERS); p.separations = [{ time: 600 }, { time: 700 }]; }), ['start-kind', 'vehicle']);
  s(FIXED_MISSION, 'direct', mut(fx, (p) => { p.start.ascent = 'direct'; p.start.params = [T0, 90, 1.2e7, 300e3, 900]; p.lowerStages = structuredClone(BOOSTERS); p.separations = []; }), ['launch-mode', 'start-kind', 'vehicle']);
  s(FIXED_MISSION, 'site-cape', mut(fx, (p) => { p.start.site = 'cape-canaveral'; }), []);
  s(FIXED_MISSION, 'site-not-allowed', mut(fx, (p) => { p.start.site = 'mahia'; }), ['launch-site']);

  const dx = makePlan({ data: fp, epoch: T0, duration: 5 * DAY, rtol: 1e-10, start: { kind: 'launch', site: 'kourou', params: [T0, 90, 1.2e7, 300e3, 900], ascent: 'direct' }, lowerStages: structuredClone(BOOSTERS), spacecraft: CRAFT, separations: [], burns: [] });
  s(DIRECT_MISSION, 'conforming', dx, []);
  s(DIRECT_MISSION, 'c3', mut(dx, (p) => { p.start.params[2] = 3e7; }), ['launch-c3']);
  s(DIRECT_MISSION, 'injection-altitude', mut(dx, (p) => { p.start.params[3] = 800e3; }), ['launch-altitude']);
  s(DIRECT_MISSION, 'restartable-stage', mut(dx, (p) => { delete p.lowerStages[1].engines[0].restartable; }), ['vehicle', 'vehicle-restartable']);
  s(DIRECT_MISSION, 'parking-vehicle-launch', mut(dx, (p) => { p.start.ascent = 'vehicle'; p.start.params = launchToParams({ mode: 'parking-orbit', siteId: 'kourou', launchTime: T0, azimuthDeg: 90, altitudeM: 200e3 }); p.separations = [{ time: 600 }, { time: 700 }]; }), ['launch-mode']);
  return out;
}

it.skipIf(!WASM || !existsSync(WASM))('the core mission rule conformance agrees with checkPlanConformance', async () => {
  const fp = WORLD_FINGERPRINT;
  const builtIn = await wasmVerifier(WASM);
  const synthetic = await wasmVerifier(WASM, JSON.stringify({ ...missionData, campaign: SYNTHETIC }));

  const tsCodes = codesIn('../../src/mission/objectives.ts', 'export function checkPlanConformance(');
  const rsCodes = codesIn('../src/mission/objectives.rs', 'pub fn check_plan_conformance(');
  expect(rsCodes).toEqual(tsCodes);

  const all = cases(fp);
  const problems: string[] = [];
  const differ: Record<string, string> = {};
  const seen = new Set<string>();
  let conforming = 0;
  for (const c of all) {
    // The case must be a valid plan that only the mission's rules can object to.
    const valid = validatePlanIssues(c.plan);
    if (valid.length > 0) { problems.push(`${c.name}: invalid plan: ${valid.map((i) => i.message).join('; ')}`); continue; }
    const ts = checkPlanConformance(c.mission, c.plan).map((i) => ({ code: i.code, path: i.path, message: i.message }));
    const server = checkRules(c.plan, c.mission).slice(ts.length);
    if (server.length > 0) { problems.push(`${c.name}: a server rule fires: ${server.map((i) => i.message).join('; ')}`); continue; }
    for (const i of ts) seen.add(i.code);
    const codes = [...new Set(ts.map((i) => i.code))].sort();
    if (codes.join() !== [...c.expects].sort().join()) problems.push(`${c.name}: TypeScript raises [${codes}], the case is there for [${c.expects}]`);
    if (ts.length === 0) conforming++;
    const r = (c.synthetic ? synthetic : builtIn)({ op: 'check', missionId: c.mission.id, missionVersion: String(c.mission.version), plan: encodePlan(c.plan) });
    let core: unknown[];
    if (r.ok === true) core = [];
    else if (r.error === 'rule-violation') core = (r.detail as { issues: unknown[] }).issues;
    else { problems.push(`${c.name}: the core did not reach the rules: ${r.error}: ${r.message}`); continue; }
    if (JSON.stringify(core) !== JSON.stringify(ts)) differ[c.name] = `core ${JSON.stringify(core)}\n  TypeScript ${JSON.stringify(ts)}`;
  }
  console.log(`conformance parity: ${all.length} plans (${conforming} conforming), ${seen.size}/${tsCodes.length} codes raised, ${Object.keys(differ).length} disagreement(s)`);
  for (const [k, v] of Object.entries(differ)) console.log(`${k}${KNOWN_DIFFERENCES[k] ? ' (known)' : ''}: ${v}`);

  expect(problems).toEqual([]);
  // Every campaign mission's initial plan and every reference solution conform (on both sides, compared below).
  expect(conforming).toBeGreaterThanOrEqual(CAMPAIGN.length + Object.values(SOLUTIONS).reduce((a, s) => a + Object.keys(s).length, 0));
  // Every rule kind of either side is exercised.
  expect(tsCodes.filter((k) => !seen.has(k))).toEqual([]);
  // Agreement, apart from the documented known differences (each must still differ).
  expect(Object.keys(differ).sort()).toEqual(Object.keys(KNOWN_DIFFERENCES).sort());
});

// (`check` decodes and looks at the rules; it flies nothing.)
it.skipIf(!WASM || !existsSync(WASM))('a flight of 161 years, which Sandbox allows, is refused before it is flown', async () => {
  const check = await wasmVerifier(WASM);
  for (const m of CAMPAIGN) {
    const plan = mut(initialMissionPlan(m, WORLD_FINGERPRINT), (p) => { p.duration = 161 * 365.25 * DAY; });
    expect(validatePlanIssues(plan), m.id).toEqual([]);
    const r = check({ op: 'check', missionId: m.id, missionVersion: String(m.version), plan: encodePlan(plan) });
    expect(r, m.id).toMatchObject({ ok: false, error: 'rule-violation' });
    const issues = checkRules(plan, m);
    expect(issues.map((i) => i.code), m.id).toContain('date');
    expect((r.detail as { issues: unknown[] }).issues, m.id).toEqual(issues);
  }
});
