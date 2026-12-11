/**
 * Solves the historical missions' plans (src/mission/historical.ts) and writes
 * src/mission/data/historical-plans.json. Slow (minutes); run on demand:
 *
 *   SOLVE_HISTORICAL=1 ONLY=messenger pnpm vitest run test/historical-solve.test.ts --silent=false
 *
 * The design (patched conic, fixed historical encounter dates) is
 * test/helpers/historical-design.ts; its optimised parameters are pinned below
 * (found by a random multistart, see the comments). The N-body realisation is
 * test/helpers/historical-solver.ts.
 */
import { it } from 'vitest';
import { encodePlan, type MissionPlan, type Stage } from '../src/mission/plan';
import { catalogueStages } from '../src/mission/vehicles';
import { utcToTdb } from '../src/planning/bodies';
import { norm, type Vec3 } from '../src/planning/kepler';
import { evaluateDesign, helio, perihelion, replanBeta, turn, gmOf, type Encounter, type Leg } from './helpers/historical-design';
import { lambertGuess, aimLeg, DAY, departure, flyAll, polarBeta, polishLeg, pseudoMission } from './helpers/historical-solver';
import { bodyIdx, eph, nelderMead, refRadius, stateAt } from './helpers/campaign-solver';
import { HISTORICAL_SPACECRAFT } from '../src/mission/historical';

const FS = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync: (u: URL, e: string) => string; writeFileSync: (u: URL, s: string) => void; appendFileSync: (u: URL, s: string) => void; existsSync: (u: URL) => boolean };
const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const RUN = ENV.SOLVE_HISTORICAL === '1';
const ONLY = ENV.ONLY;
const OUT = new URL('../src/mission/data/historical-plans.json', import.meta.url);
const U = (y: number, m: number, d: number, h = 0, mi = 0) => utcToTdb(y, m, d + (h + mi / 60) / 24);
const log = (s: string) => fs.appendFileSync(new URL(`../solve-${ONLY ?? 'all'}.log`, import.meta.url), s + '\n');

interface Solved {
  plan: MissionPlan;
  encounters: { label: string; body: string; t: number; alt: number }[];
}

function store(id: string, s: Solved): void {
  const all = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
  const r = flyAll(s.plan);
  if (!r.ok) throw new Error(`${id}: final replay ${r.outcome} ${r.reason}`);
  // Achieved encounters from the replay itself: the periapsis of that body closest to the aimed time.
  const achieved = s.encounters.map((e) => {
    let best: (typeof r.events)[number] | null = null;
    for (const ev of r.events) if (ev.kind === 'periapsis' && ev.body === e.body && Math.abs(ev.t - e.t) < 20 * DAY && (!best || Math.abs(ev.t - e.t) < Math.abs(best.t - e.t))) best = ev;
    if (!best) throw new Error(`${id}: no ${e.body} periapsis near ${e.label}`);
    log(`  ${e.label}: aimed ${new Date(Date.UTC(2000, 0, 1, 12) + (e.t - 69.184) * 1000).toISOString()} got ${new Date(Date.UTC(2000, 0, 1, 12) + (best.t - 69.184) * 1000).toISOString()} alt ${(best.altitude / 1e3).toFixed(0)} km`);
    return { label: e.label, body: e.body, t: best.t, altitudeKm: Math.round(best.altitude / 100) / 10 };
  });
  all[id] = { plan: encodePlan(s.plan), digest: r.digest, deltaV: Math.round(r.stages[r.stages.length - 1].deltaV * 10) / 10, totalDeltaV: Math.round(r.totalDeltaV), achieved };
  fs.writeFileSync(OUT, JSON.stringify(all, null, 1) + '\n');
  log(`${id}: ${r.outcome} spacecraft dv ${r.stages[r.stages.length - 1].deltaV.toFixed(1)} m/s, propellant left ${r.stages[r.stages.length - 1].propellantLeft.toFixed(1)} kg, digest ${r.digest}, steps ${r.steps}`);
}

const SC = (stack: Stage[]) => stack.length - 1;

it.skipIf(!RUN || (ONLY && ONLY !== 'messenger'))('solve messenger', () => {
  const enc: Encounter[] = [
    { body: 'earth', t: U(2004, 8, 3, 7, 0), rp: 0 },
    { body: 'earth', t: U(2005, 8, 2, 19, 13), rp: refRadius('earth') + 2347e3 },
    { body: 'venus', t: U(2006, 10, 24, 8, 34), rp: refRadius('venus') + 2987e3 },
    { body: 'venus', t: U(2007, 6, 5, 23, 8), rp: refRadius('venus') + 338e3 },
    { body: 'mercury', t: U(2008, 1, 14, 19, 4), rp: refRadius('mercury') + 200e3 },
    { body: 'mercury', t: U(2008, 10, 6, 8, 40), rp: refRadius('mercury') + 200e3 },
    { body: 'mercury', t: U(2009, 9, 29, 21, 55), rp: refRadius('mercury') + 228e3 },
    { body: 'mercury', t: U(2011, 3, 18, 0, 50), rp: refRadius('mercury') + 200e3 },
  ];
  const labels = ['Earth flyby', 'Venus flyby 1', 'Venus flyby 2', 'Mercury flyby 1', 'Mercury flyby 2', 'Mercury flyby 3', 'Mercury orbit insertion'];
  const mid = (k: number) => (enc[k].t + enc[k + 1].t) / 2;
  const legs: Leg[] = [{ tDsm: mid(0) }, { tDsm: U(2005, 12, 12) }, { tDsm: mid(2) }, { tDsm: U(2007, 10, 17) }, { tDsm: U(2008, 3, 19) }, { tDsm: U(2008, 12, 4) }, { tDsm: U(2009, 11, 24) }];
  // Multistart optimum (DSMs 17, 318, 12, 216, 73, 251, 179 m/s; C3 16.41 km2/s2; arrival v-inf 2.21 km/s).
  const x = [-2.870013284079212, 2.4299550666569, 1.5055523419842118, -0.27829806986794065, -2.0411744585326224, 3.0470847602187745, 0.1858174738691615, 0.0018574580071034105, 6.266424970087439];
  const vInf0: Vec3 = [x[0] * 1e3, x[1] * 1e3, x[2] * 1e3];
  const d = evaluateDesign(enc, legs, { vInf0, beta: x.slice(3) });
  const lower = catalogueStages('delta-ii-7925h');
  const craft = HISTORICAL_SPACECRAFT.messenger;
  const m = pseudoMission('messenger', lower, craft);
  const sc = SC([...lower, craft]);
  const muM = gmOf('mercury');
  const rpM = refRadius('mercury') + 200e3;
  const moiDv = (vi: number) => Math.sqrt(vi * vi + (2 * muM) / rpM) - Math.sqrt(muM * (2 / rpM - 2 / (rpM + refRadius('mercury') + 15193e3)));
  const dep = departure(m, 'cape-canaveral', vInf0, U(2004, 8, 3, 12, 0), log, U(2004, 8, 3, 6, 16));
  log(`liftoff ${new Date(Date.UTC(2000, 0, 1, 12) + (dep.l.t - 69.184) * 1000).toISOString()} az ${dep.l.az.toFixed(1)}`);
  let plan = dep.plan;
  for (let k = 0; k < legs.length; k++) {
    const last = k === legs.length - 1;
    const t0 = k === 0 ? dep.tFree : enc[k].t + 2 * DAY;
    const tBurn = k === 0 ? dep.l.t + 15 * DAY : legs[k].tDsm;
    const g = lambertGuess(plan, t0, tBurn, enc[k + 1].body, enc[k + 1].t, d.dsm[k].revs, d.dsm[k].mag);
    const vIn = g?.vInfIn ?? (last ? d.vInfArrive : d.flybys[k].vInfIn);
    let beta = last ? polarBeta('mercury', enc[k + 1].t, vIn) : d.flybys[k].beta;
    if (!last && g && k > 0) {
      const rb = replanBeta(enc, legs, k + 1, vIn, d.flybys.slice(k + 1).map((f) => f.beta), (r) => moiDv(Math.hypot(...r.vInfArrive)), undefined, (f, x0, st) => nelderMead(f, x0, st, 400 * x0.length));
      log(`  replanned beta ${beta.toFixed(3)} -> ${rb.beta.toFixed(3)}; rest of tour ${rb.cost.toFixed(0)} m/s`);
      beta = rb.beta;
    }
    const aim = { body: enc[k + 1].body, t: enc[k + 1].t, rp: enc[k + 1].rp, vInfIn: vIn, beta };
    plan = { ...plan, duration: aim.t + 3 * DAY - plan.epoch };
    log(`leg ${k} -> ${labels[k]} (design DSM ${d.dsm[k].mag.toFixed(0)} m/s)`);
    const r = aimLeg(plan, sc, t0, tBurn, d.dsm[k].dv, aim, log, d.dsm[k].revs);
    log(`  burn ${r.dv.toFixed(1)} m/s; closest ${(r.alt / 1e3).toFixed(1)} km at ${((r.tClosest - aim.t) / 60).toFixed(1)} min from aim`);
    plan = polishLeg(r.plan, r.plan.burns.findIndex((b) => b.start === r.burnStart), aim, log);
  }
  // Mercury orbit insertion: retrograde at periapsis into a 200 x 15 193 km orbit (12 h), tuned on the flown result.
  const tP = enc[7].t;
  const mu = eph.gm[bodyIdx('mercury')];
  const R = refRadius('mercury');
  const ra = R + 15193e3;
  const rel = (p: MissionPlan, t: number) => {
    const y = stateAt({ ...p, duration: t - p.epoch + 1 }, t);
    const b = new Float64Array(6);
    eph.bodyState(bodyIdx('mercury'), t, b);
    return { r: [y[0] - b[0], y[1] - b[1], y[2] - b[2]] as Vec3, v: [y[3] - b[3], y[4] - b[4], y[5] - b[5]] as Vec3, m: y[6] };
  };
  const pre = rel(plan, tP - 3600);
  const rp = R + 200e3;
  let dv = Math.sqrt(norm(pre.v) ** 2 - (2 * mu) / norm(pre.r) + (2 * mu) / rp) - Math.sqrt(mu * (2 / rp - 2 / (rp + ra)));
  const e = craft.engines[0];
  const ve = e.isp * 9.80665;
  const base = plan;
  for (let it = 0; it < 6; it++) {
    const dur = ((pre.m * ve) / e.thrust) * (1 - Math.exp(-dv / ve));
    plan = { ...base, duration: tP + 4 * DAY - base.epoch, burns: [...base.burns, { start: tP - dur / 2 - base.epoch, duration: dur, engine: 0, stage: sc, direction: [-1, 0, 0], frame: { kind: 'orbital', body: 'mercury' } }] };
    const after = rel(plan, tP + dur / 2 + 600);
    const a = 1 / (2 / norm(after.r) - norm(after.v) ** 2 / mu);
    const aWant = (rp + ra) / 2;
    log(`  MOI ${dv.toFixed(1)} m/s (${dur.toFixed(0)} s): a ${(a / 1e3).toFixed(0)} km want ${(aWant / 1e3).toFixed(0)}`);
    if (!(a > 0) || Math.abs(a - aWant) < 20e3) { if (a > 0) break; }
    // d(v^2)/da = mu / a^2 at fixed r: dv ~ -(mu / (2 v a^2)) da.
    const vNow = norm(after.v);
    dv += a > 0 ? (mu / (2 * vNow * a * a)) * (a - aWant) : 100;
  }
  store('messenger', { plan, encounters: labels.map((label, k) => ({ label, body: enc[k + 1].body, t: enc[k + 1].t, alt: enc[k + 1].rp })) });
}, 6 * 3600_000);

it.skipIf(!RUN || (ONLY && ONLY !== 'parker'))('solve parker', () => {
  const R = refRadius('venus');
  // Polished design: periapsis altitudes freed (penalised) and DSM times free; DSMs 14, 2, 3, 90, 51, 32, 0 m/s.
  const x = [-7.984385518132095, -7.83160259592746, -5.243153621982121, 6.872320362985498, 6.338897718041589, 3.2839642433074703, 2.8421927706042895, -0.039134294636279376, 6.2345467527656115, 3.5495390735022356, -0.05300847745964736, -0.0038801538098186903, -0.1153818788972211, -0.033803101683226845, -0.18630180525065249, 0.03998101169473699, 0.051520790211578064, -0.2444797720271198, -0.19116323588093873, -0.05934843723082894, -0.014271966435237765, 0.10074669893929919, -0.04389448718868376, 0.187818057437073];
  const hist = [0, 2548e3, 3023e3, 834e3, 2392e3, 3786e3, 3939e3, 317e3];
  const times = [U(2018, 8, 12, 8, 30), U(2018, 10, 3, 8, 44), U(2019, 12, 26, 18, 14), U(2020, 7, 11, 3, 22), U(2021, 2, 20, 20, 5), U(2021, 10, 16, 9, 37), U(2023, 8, 21, 18, 28), U(2024, 11, 6, 17, 28)];
  const enc: Encounter[] = times.map((t, k) => ({ body: k === 0 ? 'earth' : 'venus', t, rp: k === 0 ? 0 : R + Math.max(300e3, hist[k] * Math.exp(x[9 + k])) }));
  const legs: Leg[] = enc.slice(0, -1).map((_, k) => ({ tDsm: enc[k].t + (enc[k + 1].t - enc[k].t) * (0.5 + 0.45 * Math.tanh(x[17 + k])) }));
  const vInf0: Vec3 = [x[0] * 1e3, x[1] * 1e3, x[2] * 1e3];
  const d = evaluateDesign(enc, legs, { vInf0, beta: x.slice(3, 10) }, 6, { rp: enc[7].rp, beta: x[9] });
  const lower = catalogueStages('delta-iv-heavy-star48bv');
  const craft = HISTORICAL_SPACECRAFT.parker;
  const m = pseudoMission('parker', lower, craft);
  const sc = SC([...lower, craft]);
  const dep = departure(m, 'cape-canaveral', vInf0, U(2018, 8, 12, 9, 30), log);
  log(`liftoff ${new Date(Date.UTC(2000, 0, 1, 12) + (dep.l.t - 69.184) * 1000).toISOString()} az ${dep.l.az.toFixed(1)}`);
  let plan = dep.plan;
  const labels = ['Venus flyby 1', 'Venus flyby 2', 'Venus flyby 3', 'Venus flyby 4', 'Venus flyby 5', 'Venus flyby 6', 'Venus flyby 7'];
  for (let k = 0; k < legs.length; k++) {
    const t0 = k === 0 ? dep.tFree : enc[k].t + 2 * DAY;
    const tBurn = k === 0 ? dep.l.t + 10 * DAY : Math.max(legs[k].tDsm, enc[k].t + 10 * DAY);
    const g = lambertGuess(plan, t0, tBurn, 'venus', enc[k + 1].t, d.dsm[k].revs, d.dsm[k].mag);
    const vIn = g?.vInfIn ?? d.flybys[k].vInfIn;
    const qLast = helio('venus', enc[7].t);
    const periCost = (vOutHelio: Vec3) => Math.abs(perihelion(qLast.r, vOutHelio) - 6.9e9) / 1e6;
    let beta = d.flybys[k].beta;
    if (g && k === legs.length - 2) {
      const rb = replanBeta(enc, legs, k + 1, vIn, d.flybys.slice(k + 1).map((f) => f.beta), (r) => 0.1 * periCost(r.vOutLast!), enc[7].rp, (f, x0, st) => nelderMead(f, x0, st, 400 * x0.length), refRadius('venus') + 300e3);
      enc[k + 1] = { ...enc[k + 1], rp: rb.rp };
      log(`  replanned beta ${beta.toFixed(3)} -> ${rb.beta.toFixed(3)}; rest of tour ${rb.cost.toFixed(0)} (m/s + perihelion term), altitude ${((rb.rp - refRadius('venus')) / 1e3).toFixed(0)} km`);
      beta = rb.beta;
    } else if (g && k === legs.length - 1) {
      // Last flyby: the B-plane angle that brings the perihelion closest to 6.9 million km.
      let bb = { b: beta, c: Infinity };
      for (let i = 0; i < 3600; i++) {
        const b = (i / 3600) * 2 * Math.PI;
        const vo = turn(vIn, enc[7].rp, gmOf('venus'), b);
        const c = periCost([qLast.v[0] + vo[0], qLast.v[1] + vo[1], qLast.v[2] + vo[2]]);
        if (c < bb.c) bb = { b, c };
      }
      log(`  last flyby beta ${beta.toFixed(3)} -> ${bb.b.toFixed(3)} (perihelion off by ${bb.c.toFixed(0)} thousand km)`);
      beta = bb.b;
    }
    const aim = { body: 'venus', t: enc[k + 1].t, rp: enc[k + 1].rp, vInfIn: vIn, beta };
    plan = { ...plan, duration: aim.t + 3 * DAY - plan.epoch };
    log(`leg ${k} -> ${labels[k]} (design DSM ${d.dsm[k].mag.toFixed(0)} m/s)`);
    const r = aimLeg(plan, sc, t0, tBurn, d.dsm[k].dv, aim, log, d.dsm[k].revs);
    log(`  burn ${r.dv.toFixed(1)} m/s; closest ${(r.alt / 1e3).toFixed(1)} km at ${((r.tClosest - aim.t) / 60).toFixed(1)} min from aim`);
    plan = polishLeg(r.plan, r.plan.burns.findIndex((b) => b.start === r.burnStart), aim, log);
  }
  plan = { ...plan, duration: U(2025, 1, 2) - plan.epoch };
  store('parker', { plan, encounters: [...labels.map((label, k) => ({ label, body: 'venus', t: enc[k + 1].t, alt: enc[k + 1].rp })), { label: 'Closest perihelion', body: 'sun', t: U(2024, 12, 24, 11, 53), alt: 6.9e9 }] });
}, 6 * 3600_000);
