/**
 * Feature flag for the Rust core (core/, as WebAssembly) in the replay worker.
 * Default: 'shadow' in production builds (the site players get), 'off' in dev
 * and unit tests (DEFAULT_CORE_MODE).
 *
 *  - 'off'     TypeScript only; the module is never fetched.
 *  - 'shadow'  (production default) the replay worker also flies full replays
 *              in the core and compares them bit for bit with the TypeScript
 *              (whole result, evaluation, every trajectory sample). The game
 *              always shows the TypeScript's result. The comparison is
 *              deferred until the worker has been idle (replay-worker.ts
 *              SHADOW_IDLE_MS; only the newest plan is compared) and the module
 *              is fetched once the page is idle, so play is not slowed. A
 *              mismatch or core error is logged (console.warn), counted in
 *              ReplayClient.core and reported (core-report.ts).
 *  - 'on'      the replay worker USES the core: it builds the chunks, flies the
 *              preview and the full replay and evaluates the mission; the
 *              TypeScript replay does not run. Any failure (the module does
 *              not load, the engine traps or throws) is logged, counted
 *              (coreStats.errors, .fallbacks) and the worker falls back to
 *              the TypeScript for the rest of its life. The chunk pool
 *              builds its chunks in the core and the planner worker
 *              propagates in it too (window.sendit.plannerCoreStats).
 *
 * Turn on with ?core=shadow or ?core=on in the page URL, or localStorage
 * 'sendit.core' = 'off' | 'shadow' | 'on' (per browser); the URL overrides the
 * stored value. window.sendit.coreStats shows the counts.
 */
export type CoreMode = 'off' | 'shadow' | 'on';

export const CORE_FLAG_KEY = 'sendit.core';

/** The mode without a URL or localStorage override. Step 1 of the rollout (core/README.md): shadow for players. */
export const DEFAULT_CORE_MODE: CoreMode = import.meta.env.PROD ? 'shadow' : 'off';

function parse(v: string | null | undefined): CoreMode | null {
  return v === 'shadow' || v === 'on' || v === 'off' ? v : null;
}

export function coreMode(): CoreMode {
  try {
    const q = parse(new URLSearchParams(globalThis.location?.search ?? '').get('core'));
    if (q) return q;
  } catch { /* no location */ }
  try {
    return parse(globalThis.localStorage?.getItem(CORE_FLAG_KEY)) ?? DEFAULT_CORE_MODE;
  } catch {
    return DEFAULT_CORE_MODE;
  }
}
