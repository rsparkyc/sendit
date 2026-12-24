/**
 * Burn seeds from a hash of the burns, for tests and for the solvers of the shipped flights (campaign references,
 * historical missions): the same plan always flies with the same errors. A player's seeds are random (src/mission/seeds.ts).
 */
import { burnStage, type MissionPlan } from '../../src/mission/plan';
import { SEED_MODEL } from '../../src/mission/seeds';

const M = (1n << 64n) - 1n;
const hex = (x: bigint): string => x.toString(16).padStart(16, '0');

function mix(z: bigint): bigint {
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M;
  return z ^ (z >> 31n);
}

/**
 * The hash that gave each burn of a model-3 plan its fixed error (dispersion.rs
 * scheme 1, model3_seeds; src/app/core-engine.test.ts checks the flights agree).
 * The solvers use it as the seeds of the references they make, so that solving
 * again draws the same errors.
 */
export function model3Seeds(plan: MissionPlan): string[] {
  const view = new DataView(new ArrayBuffer(8));
  let h = 0x73656e6469740001n;
  const w = (x: bigint | number) => { h = mix(((h + 0x9e3779b97f4a7c15n) & M) ^ BigInt(x)); };
  const f = (x: number) => { view.setFloat64(0, x); w(view.getBigUint64(0)); };
  const s = (t: string) => { w(t.length); for (let i = 0; i < t.length; i++) w(t.charCodeAt(i)); };
  f(plan.epoch);
  const st = plan.start;
  if (st.kind === 'state') { w(0); s(st.center); st.state.forEach(f); }
  else { w(st.ascent === 'direct' ? 3 : st.ascent === 'vehicle' ? 2 : 1); s(st.site); w(st.params.length); st.params.forEach(f); }
  const context = h;
  return plan.burns.map((b, i) => {
    h = context;
    w(i); f(b.start); f(b.duration); w(burnStage(plan, b)); w(b.engine);
    b.direction.forEach(f);
    if (b.frame.kind === 'inertial') w(0);
    else { w(1); s(b.frame.body); }
    return hex(h);
  });
}

/**
 * The plan as a finished flight: every burn flown with the error its hash draws, the clock at the end. A model-3 plan
 * becomes the same flight in model 4, bit for bit; a later one stays of its model.
 * (A burn after the flight's end never fires: no seed.)
 */
export function flownToEnd(plan: MissionPlan): MissionPlan {
  const seeds = model3Seeds(plan);
  return { ...plan, model: Math.max(plan.model, SEED_MODEL), now: plan.duration, burns: plan.burns.map((b, i) => (b.start <= plan.duration ? { ...b, seed: seeds[i] } : b)) };
}

/** A plan with no burn flown yet, as it would fly with those errors; any other as it is (and a model-3 plan, which has them already). */
export const withHashSeeds = (plan: MissionPlan): MissionPlan =>
  (plan.model < SEED_MODEL || !plan.burns.length || plan.burns.some((b) => b.seed !== undefined) ? plan : flownToEnd(plan));
