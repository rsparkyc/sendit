/**
 * The operator's side of saving a stored mission (missions.ts): read the
 * mission from a JSON file (SaveMissionRequest) whose `plan` is an encoded
 * plan or a whole share link (`…#m=…&p=<plan>…`), and send it to the submit
 * function as a direct invocation. admin.ts `save-mission` is the command;
 * the tests drive the same functions against the in-memory harness.
 */
import type { SaveMissionRequest, SaveMissionResponse } from '../../src/leaderboard/api';
import type { UrlEvent, UrlResponse } from './http';
import { parseSave } from './missions';

/** The encoded plan of a share link (its `p=`), or the string itself when it is not a link. */
export function planOf(s: string): string {
  const t = s.trim();
  const hash = t.includes('#') ? t.slice(t.indexOf('#') + 1) : /(^|&)p=/.test(t) ? t : null;
  if (hash === null) return t;
  const p = new URLSearchParams(hash).get('p');
  if (!p) throw new Error('the share link has no plan (p=)');
  return p;
}

/** The request from the file's JSON (and a plan or share link that replaces the file's `plan`). Throws with the reason when it is not one. */
export function saveRequestOf(json: unknown, plan?: string): SaveMissionRequest {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('the mission file must hold a JSON object');
  const o = { ...(json as Record<string, unknown>) };
  if (plan !== undefined) o.plan = plan;
  if (typeof o.plan === 'string') o.plan = planOf(o.plan);
  const r = parseSave(o);
  if (typeof r === 'string') throw new Error(r);
  return r;
}

/** The direct-invocation event of a save (no domainName: not through the site). */
export function saveEvent(req: SaveMissionRequest): UrlEvent {
  return { rawPath: '/api/leaderboard/admin/missions', requestContext: { http: { method: 'POST' } }, headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), isBase64Encoded: false };
}

/** Send a save through `invoke` (Lambda Invoke of the submit function, or the harness). Throws with the server's error. */
export async function saveMission(req: SaveMissionRequest, invoke: (ev: UrlEvent) => Promise<UrlResponse>): Promise<SaveMissionResponse> {
  const res = await invoke(saveEvent(req));
  const body = JSON.parse(res.body) as SaveMissionResponse & { error?: string; message?: string; detail?: unknown };
  if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode} ${body.error ?? ''}: ${body.message ?? res.body}${body.detail === undefined ? '' : ` ${JSON.stringify(body.detail)}`}`);
  return body;
}
