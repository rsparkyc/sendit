/**
 * Stored missions (#137): historical and hypothetical showcase missions saved
 * at run time, so a new one needs no code change, CI run or deploy.
 *
 * STORAGE. The leaderboard table (store.ts), one partition apart from every
 * leaderboard row, so the leaderboard's keys, indexes and ranking never see it:
 *    pk = MISSION#catalog   sk = M#<id>
 *    m: the StoredMission as JSON; version: its version (optimistic concurrency)
 * No GSI attributes (the items are in no index); one Query lists them all.
 *
 * SAVING (POST /api/leaderboard/admin/missions, SaveMissionRequest). Operator
 * only. AUTH: the route answers only a direct Lambda invocation of the submit
 * function (lambda:InvokeFunction, which needs the operator's own AWS
 * credentials: scripts/save-mission.ts). A request through the site arrives as
 * a function URL event (CloudFront, origin access control), which always
 * carries requestContext.domainName, and is refused with `forbidden`; the
 * site's /api/* routing sends that path to the read function anyway, which
 * does not serve it. So there is no secret to create, store or rotate.
 *
 * VALIDATION. The reference plan goes through the leaderboard's own verifier
 * (engine.ts `verify`: the Rust core's decode, launch validation, physics
 * version, server rules, then the replay within the submit path's step budget
 * and the objectives), with the mission's definition sent along (`mission` in
 * the verifier request) since it is not in the core's built-in catalog. A plan
 * the leaderboard would refuse is refused here with the same error.
 */
import type { SaveMissionRequest, StoredMission, StoredMissionEvent } from '../../src/leaderboard/api';
import { DynamoError, marshalItem, unmarshalItem, type DynamoApi, type Item } from './dynamo';
import { buildCatalog, type MissionDef, type MissionInfo } from './engine';

export const MISSION_PK = 'MISSION#catalog';
const SK_PREFIX = 'M#';

export const MISSION_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_TEXT = 2000;
const MAX_EVENTS = 32;
const MAX_OBJECTIVES = 16;

/** Neutral weights: a showcase is never scored, but a definition needs them. */
const SCORING = { deltaVRef: 1000, deltaVWeight: 1, timeRef: 86400, timeWeight: 1 };

/** The definition the verifier checks the reference plan against. */
export function definitionOf(m: { id: string; title: string; version: number; objectives: readonly unknown[] }): MissionDef & { objectives: readonly unknown[]; scoring: typeof SCORING } {
  return { id: m.id, title: m.title, version: m.version, objectives: m.objectives, scoring: SCORING };
}

/** The verifier's view of a stored mission (not part of the leaderboard's catalog). */
export function missionInfoOf(m: { id: string; title: string; version: number; objectives: readonly unknown[] }): MissionInfo {
  return buildCatalog([definitionOf(m)])[0];
}

const SAVE_FIELDS = ['id', 'title', 'vehicle', 'description', 'note', 'hypothetical', 'plan', 'events', 'objectives'];

/** Shape check of a save request: the request, or why not. */
export function parseSave(body: unknown): SaveMissionRequest | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be a JSON object';
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!SAVE_FIELDS.includes(k)) return `unexpected field "${k.slice(0, 40)}"`;
  if (typeof o.id !== 'string' || !MISSION_ID_RE.test(o.id)) return 'id must be 1-48 characters of a-z, 0-9 and -, starting with a letter or digit';
  const text = (k: string, max: number, min = 1): string | null => (typeof o[k] === 'string' && (o[k] as string).length >= min && (o[k] as string).length <= max ? null : `${k} must be a string of ${min}-${max} characters`);
  for (const [k, max, min] of [['title', 80, 1], ['vehicle', 80, 1], ['description', MAX_TEXT, 1], ['note', MAX_TEXT, 0], ['plan', 20_000, 1]] as const) {
    const e = text(k, max, min);
    if (e) return e;
  }
  if (typeof o.hypothetical !== 'boolean') return 'hypothetical must be true or false';
  const events: StoredMissionEvent[] = [];
  if (o.events !== undefined) {
    if (!Array.isArray(o.events) || o.events.length > MAX_EVENTS) return `events must be an array of at most ${MAX_EVENTS}`;
    for (const [i, e] of o.events.entries()) {
      const x = e as Record<string, unknown>;
      if (!x || typeof x !== 'object' || Object.keys(x).some((k) => !['label', 'date', 'altitudeKm'].includes(k))) return `events[${i}] must be {label, date, altitudeKm}`;
      if (typeof x.label !== 'string' || x.label.length < 1 || x.label.length > 80) return `events[${i}].label must be 1-80 characters`;
      if (typeof x.date !== 'string' || x.date.length > 40 || !Number.isFinite(Date.parse(x.date))) return `events[${i}].date must be an ISO date`;
      if (typeof x.altitudeKm !== 'number' || !Number.isFinite(x.altitudeKm)) return `events[${i}].altitudeKm must be a number`;
      events.push({ label: x.label, date: x.date, altitudeKm: x.altitudeKm });
    }
  }
  let objectives: unknown[] = [];
  if (o.objectives !== undefined) {
    if (!Array.isArray(o.objectives) || o.objectives.length > MAX_OBJECTIVES) return `objectives must be an array of at most ${MAX_OBJECTIVES}`;
    for (const [i, x] of o.objectives.entries()) if (!x || typeof x !== 'object' || Array.isArray(x) || typeof (x as { kind?: unknown }).kind !== 'string') return `objectives[${i}] must be an objective object with a kind`;
    objectives = o.objectives;
  }
  return { id: o.id, title: o.title as string, vehicle: o.vehicle as string, description: o.description as string, note: o.note as string, hypothetical: o.hypothetical, plan: o.plan as string, events, objectives };
}

/** Stored missions on the leaderboard table. */
export class MissionStore {
  constructor(private readonly db: DynamoApi, private readonly table: string) {}

  async get(id: string): Promise<StoredMission | null> {
    const out = await this.db.send('GetItem', { TableName: this.table, Key: { pk: { S: MISSION_PK }, sk: { S: `${SK_PREFIX}${id}` } }, ConsistentRead: true });
    const item = out.Item as Item | undefined;
    return item ? (JSON.parse(String(unmarshalItem(item).m)) as StoredMission) : null;
  }

  /** Every stored mission, by id. Eventually consistent. */
  async list(): Promise<StoredMission[]> {
    const out: StoredMission[] = [];
    let start: unknown;
    do {
      const r = await this.db.send('Query', {
        TableName: this.table,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
        ExpressionAttributeNames: { '#pk': 'pk', '#sk': 'sk' },
        ExpressionAttributeValues: { ':pk': { S: MISSION_PK }, ':p': { S: SK_PREFIX } },
        ...(start ? { ExclusiveStartKey: start } : {}),
      });
      for (const i of (r.Items as Item[]) ?? []) out.push(JSON.parse(String(unmarshalItem(i).m)) as StoredMission);
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /** Write `m` if the stored version is still `m.version - 1` (absent for version 1). False on a lost race. */
  async put(m: StoredMission): Promise<boolean> {
    const cond =
      m.version === 1
        ? { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } }
        : { ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': { N: String(m.version - 1) } } };
    try {
      await this.db.send('PutItem', { TableName: this.table, Item: marshalItem({ pk: MISSION_PK, sk: `${SK_PREFIX}${m.id}`, version: m.version, m: JSON.stringify(m) }), ...cond });
      return true;
    } catch (e) {
      if (e instanceof DynamoError && e.code === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  }
}
