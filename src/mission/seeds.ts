/**
 * Burn seeds (issues #202, #205; physics model 4). A burn gets a random 64-bit
 * seed when the game clock reaches its ignition; the core draws the burn's
 * execution error from it (core/src/mission/dispersion.rs, scheme 2). The page
 * only makes, stores and discards seeds: it never computes an error.
 *
 * A seed is kept as 16 lower-case hex digits (a JavaScript number can't hold 64 bits).
 */
import { burnStage, type MissionPlan } from './plan';

/** First physics model whose plans store a seed per flown burn. */
export const SEED_MODEL = 4;

/**
 * Whether a build of physics model `build` flies a plan of `model` on: its own, or a flight begun in model 4, which keeps
 * that model's burn errors to its end (plan.ts BURN_DISPERSION). The leaderboard takes the same (replay.rs submittable).
 */
export const flies = (model: number, build: number): boolean => model === build || (model === SEED_MODEL && build > SEED_MODEL);

/** Where seeds come from: 16 hex digits, uniformly random. Tests pass their own. */
export type SeedSource = () => string;

/** The platform's cryptographic generator. */
export const randomSeed: SeedSource = () => {
  const b = new Uint32Array(2);
  crypto.getRandomValues(b);
  return hex((BigInt(b[0]) << 32n) | BigInt(b[1]));
};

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
 * Stored as the burns' seeds, it makes the same flight in model 4, bit for bit:
 * how plans and links of the earlier version are carried over.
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
 * A model-3 plan as a finished flight of model 4 with the same errors: every burn flown, the clock at the end. A later
 * model's plan stays of its model, its burns' errors drawn from the same hash (the campaign's references: test/helpers/campaign-solutions.ts).
 * (A burn after the flight's end never fired, then or now: no seed.)
 */
export function carryOver(plan: MissionPlan): MissionPlan {
  const seeds = model3Seeds(plan);
  return { ...plan, model: Math.max(plan.model, SEED_MODEL), now: plan.duration, burns: plan.burns.map((b, i) => (b.start <= plan.duration ? { ...b, seed: seeds[i] } : b)) };
}
