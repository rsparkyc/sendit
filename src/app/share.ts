/**
 * Sharing and persistence. Pure apart from the small storage wrappers.
 *
 * Share link: `#m=<mission id>&p=<plan>` where <plan> is the plan layer's
 * encoder output (raw IEEE-754 doubles, so a link reproduces the flight bit
 * for bit). Local storage keeps the editor's working copy as JSON instead,
 * because a plan being edited may be temporarily invalid and the encoder only
 * accepts valid plans.
 *
 * Burn names (node-names.ts) are cosmetic and travel BESIDE the plan: `&n=`
 * in a link and `names` in storage. `p=` is the plan encoding alone, so a
 * plan's bytes (and its replay, digest and leaderboard check) are the same
 * with or without names.
 */
import { PHYSICS_MODEL, PlanError, decodePlan, encodePlan, validatePlan, type MissionPlan } from './mission-layer';
import type { ManeuverNode } from './nodes';
import { decodeNames, encodeNames, fitNames, sanitizeName } from './node-names';

export interface HashLoad {
  missionId: string | null;
  plan: MissionPlan | null;
  /** Burn names from `n=` (fitted to the plan's burns; [] without a plan or names). */
  names: string[];
  /** Why the link could not be used, or a warning about it. */
  error: string | null;
  /** The plan decodes but was made for another physics model or data set: replay will refuse it. */
  mismatch: string | null;
}

/** Build the hash for a plan (null if the plan is invalid and cannot be encoded). */
export function planHash(missionId: string, plan: MissionPlan, names: readonly string[] = []): string | null {
  if (validatePlan(plan).length > 0) return null;
  const n = encodeNames(fitNames(names, plan.burns.length));
  return `#m=${encodeURIComponent(missionId)}&p=${encodePlan(plan)}${n ? `&n=${encodeURIComponent(n)}` : ''}`;
}

/** Parse a location hash. A hash without `p=` (e.g. view parameters) gives plan null and no error. */
export function parsePlanHash(hash: string, fingerprint: string): HashLoad {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const missionId = params.get('m');
  const p = params.get('p');
  if (p === null) return { missionId, plan: null, names: [], error: null, mismatch: null };
  try {
    const plan = decodePlan(p);
    return { missionId, plan, names: [...fitNames(decodeNames(params.get('n')), plan.burns.length)], error: null, mismatch: versionNotice(plan, fingerprint, 'link') };
  } catch (e) {
    const msg = e instanceof PlanError ? e.message : String(e);
    return { missionId, plan: null, names: [], error: `Could not load the shared plan: ${msg}`, mismatch: null };
  }
}

/**
 * Notice for a plan made for another version of the game (physics model or
 * data fingerprint), or null when it matches this build. Older plans (e.g.
 * physics model 1 after the model 2 release) say so plainly: their replay is
 * refused (outcome: version mismatch) until the player adopts them, which
 * re-flies them under the current physics.
 */
export function versionNotice(plan: Pick<MissionPlan, 'model' | 'data'>, fingerprint: string, source: 'link' | 'saved'): string | null {
  if (plan.model === PHYSICS_MODEL && plan.data === fingerprint) return null;
  const what = source === 'link' ? 'This link was made' : 'Your saved plan was made';
  const age = plan.model < PHYSICS_MODEL ? 'an older version of the game' : plan.model > PHYSICS_MODEL ? 'a newer version of the game' : 'a different data version of the game';
  return `${what} for ${age} (physics model ${plan.model}, data ${plan.data}); this build is physics model ${PHYSICS_MODEL}, data ${fingerprint}. ` +
    'Its replay would not match the original, so it is refused (outcome: version mismatch). You can adopt the plan for this build, which re-flies it under the current physics and the current mission rules.';
}

// ---------------------------------------------------------------------------
// Local storage

export const STORAGE_KEY = 'sendit.editor.v1';

export interface SavedEditor {
  v: 1;
  missionId: string;
  plan: MissionPlan;
  parked: ManeuverNode[];
  /** Burn names by plan burn index (optional: older saves have none). */
  names?: string[];
}

export function serializeEditor(missionId: string, plan: MissionPlan, parked: readonly ManeuverNode[], names: readonly string[] = []): string {
  const n = fitNames(names, plan.burns.length);
  return JSON.stringify({ v: 1, missionId, plan, parked: [...parked], ...(n.length ? { names: [...n] } : {}) } satisfies SavedEditor);
}

/** Parse a saved editor state; null if absent or unusable. Structural problems are left to validatePlan (shown in the UI). */
export function parseSavedEditor(text: string | null): SavedEditor | null {
  if (!text) return null;
  try {
    const s = JSON.parse(text) as SavedEditor;
    if (s?.v !== 1 || typeof s.missionId !== 'string' || typeof s.plan !== 'object' || s.plan === null || !Array.isArray(s.plan.burns)) return null;
    if (!s.plan.start || !s.plan.spacecraft || !Array.isArray(s.plan.spacecraft.engines)) return null;
    const parked = (Array.isArray(s.parked) ? s.parked : []).map((n) => {
      if (!n || typeof n !== 'object' || !('name' in n)) return n;
      const name = sanitizeName(n.name);
      const { name: _drop, ...rest } = n;
      return name ? { ...rest, name } : rest;
    });
    return { ...s, parked, names: [...fitNames(s.names, s.plan.burns.length)] };
  } catch {
    return null;
  }
}

export function loadSaved(): SavedEditor | null {
  try {
    return parseSavedEditor(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function save(missionId: string, plan: MissionPlan, parked: readonly ManeuverNode[], names: readonly string[] = []): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeEditor(missionId, plan, parked, names));
  } catch {
    // Storage full or blocked: the share link still works.
  }
}
