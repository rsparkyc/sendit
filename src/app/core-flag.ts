/**
 * Feature flag for the Rust core (core/, as WebAssembly) in the replay worker.
 * Default: 'on' everywhere (DEFAULT_CORE_MODE): production, dev and unit tests,
 * so there is a single code path to keep when the TypeScript physics is retired.
 *
 *  - 'off'     TypeScript only; the module is never fetched.
 *  - 'shadow'  the replay worker also flies full replays
 *              in the core and compares them bit for bit with the TypeScript
 *              (whole result, evaluation, every trajectory sample). The game
 *              always shows the TypeScript's result. The comparison is
 *              deferred until the worker has been idle (replay-worker.ts
 *              SHADOW_IDLE_MS; only the newest plan is compared) and the module
 *              is fetched once the page is idle, so play is not slowed. A
 *              mismatch or core error is logged (console.warn), counted in
 *              ReplayClient.core and reported (core-report.ts).
 *  - 'on'      (default) the replay worker USES the core: it builds the chunks, flies the
 *              preview and the full replay and evaluates the mission; the
 *              TypeScript replay does not run. Any failure (the module does
 *              not load, the engine traps or throws) is logged, counted
 *              (coreStats.errors, .fallbacks) and the worker falls back to
 *              the TypeScript for the rest of its life. The chunk pool
 *              builds its chunks in the core and the planner worker
 *              propagates in it too (window.sendit.plannerCoreStats).
 *
 * Choose with ?core=off or ?core=shadow in the page URL, or localStorage
 * 'sendit.core' = 'off' | 'shadow' | 'on' (per browser); the URL overrides the
 * stored value. window.sendit.coreStats shows the counts.
 */
export type CoreMode = 'off' | 'shadow' | 'on';

export const CORE_FLAG_KEY = 'sendit.core';

/**
 * The mode without a URL or localStorage override. Step 2 of the rollout (core/README.md): the core for
 * everyone. Dev and unit tests use the same default as production (a dev server without a built module
 * falls back to the TypeScript, with a warning), so retiring the TypeScript removes the flag, not a branch.
 */
export const DEFAULT_CORE_MODE: CoreMode = 'on';

export const CORE_DEBUG_KEY = 'sendit.core-debug';

/**
 * Verbose core logging (one console line per shadow comparison): ?core-debug=1 in the URL or
 * localStorage 'sendit.core-debug' = '1'. Without it only mismatches and errors are logged.
 */
export function coreDebug(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('core-debug');
    if (q !== null) return q === '1' || q === 'true';
  } catch { /* no location */ }
  try {
    const v = globalThis.localStorage?.getItem(CORE_DEBUG_KEY);
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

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
