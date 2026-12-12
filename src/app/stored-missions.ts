/**
 * Stored missions (#137): historical and hypothetical showcase missions an
 * operator saved on the server (server/leaderboard/missions.ts) instead of
 * shipping them in the bundle. Fetched once at startup and added to the
 * picker next to the bundled ones (missions.ts addStoredMissions). Optional
 * by design: offline, on a dev server without the API, or on any error the
 * game keeps the bundled missions only.
 */
import type { StoredMission, StoredMissionsResponse } from '../leaderboard/api';
import { decodePlan, PHYSICS_MODEL, type HistoricalMission } from './mission-layer';

export const STORED_MISSIONS_URL = '/api/leaderboard/stored-missions';

/** The stored missions the server lists, or [] when they cannot be had (never throws). */
export async function fetchStoredMissions(o: { fetch?: typeof fetch; timeoutMs?: number; url?: string } = {}): Promise<StoredMission[]> {
  try {
    const f = o.fetch ?? fetch;
    const res = await f(o.url ?? STORED_MISSIONS_URL, { headers: { accept: 'application/json' }, credentials: 'omit', signal: AbortSignal.timeout(o.timeoutMs ?? 8000) });
    if (!res.ok) return [];
    const body = (await res.json()) as Partial<StoredMissionsResponse> | null;
    return Array.isArray(body?.missions) ? body.missions : [];
  } catch {
    return [];
  }
}

/**
 * A stored mission as the picker's historical missions are (view-only, never
 * scored), or null when this build cannot show it: a plan that does not decode
 * or was made for other physics (it would not replay as it was verified).
 */
export function historicalOf(s: StoredMission, fingerprint: string): HistoricalMission | null {
  try {
    if (typeof s?.id !== 'string' || typeof s.plan !== 'string' || typeof s.title !== 'string') return null;
    const plan = decodePlan(s.plan);
    if (plan.model !== PHYSICS_MODEL || plan.data !== fingerprint) return null;
    const events = (Array.isArray(s.events) ? s.events : []).map((e) => ({ label: String(e.label), body: '', historicalDate: String(e.date), historicalAltitudeKm: Number(e.altitudeKm), t: NaN, altitudeKm: NaN }));
    const hypothetical = s.hypothetical === true;
    const note = `${hypothetical ? 'Hypothetical: never flown.' : 'Reconstruction, not flight data.'} A plan in the game's own physics, verified by the server when it was saved. ${String(s.note ?? '')}`.trim();
    // The server's delta-v is the leaderboard total (launch included), not the spacecraft's own: not shown.
    return { id: s.id, title: s.title, vehicle: String(s.vehicle ?? ''), description: String(s.description ?? ''), note, plan, hypothetical, events, spacecraftDeltaV: NaN };
  } catch {
    return null;
  }
}
