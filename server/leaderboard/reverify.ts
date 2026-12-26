/**
 * Re-verification: re-fly stored plans with the CURRENT build and rewrite the
 * entries, so boards (which only show entries verified under the server's
 * current physics version and the current mission version) fill again after
 * a physics or mission change.
 *
 * For each player's group (store.ts) of the source mission version:
 *  - every distinct stored plan (from the site entries and the all-sites
 *    entry, including entries written before launch sites existed) is
 *    decoded, checked against the current mission rules and replayed
 *    (allowing the plan's old model / data stamp: that is the point) and
 *    evaluated against the current mission definition;
 *  - each site entry then keeps, per board, the best of the plans from that
 *    site that still succeed, with their original submission time (so tie
 *    order is preserved), or is marked invalid (with the reason) and leaves
 *    the board if none does; the all-sites entry is recomputed from the site
 *    entries (group.ts allFromSites);
 *  - with a source version different from the current one, results are
 *    merged into the player's group for the current version (an existing
 *    better result there wins); the source entries are left untouched. A
 *    player none of whose plans succeeds under the current version (e.g. a
 *    plan from before the mission had its launch vehicle, refused with the
 *    conformance reason) is not written there; each refusal is logged.
 * The whole group is written in one conditional transaction.
 *
 * A verdict that says nothing about the plan (the verifier timed out, was
 * unreachable or crashed, the step budget ran out, or it refused the request
 * for a reason that is not the plan's) never counts as "plan failed": the
 * player's whole group is skipped and left exactly as it is, counted in
 * `skipped`, and a later run picks it up. After `maxConsecutiveSkips` skipped
 * groups in a row (an outage) the run stops early with `stopped` set. */
import { SCORE_HIGHER_IS_BETTER, type Engine, type MissionInfo } from './engine';
import { allFromSites, isHidden, live, slotOf } from './group';
import { sha256Hex } from './hash';
import { better, BOARDS, type BoardId, type Values } from './keys';
import { ALL, newEntry, type Entry, type Slot, type Store } from './store';

export interface ReverifyOptions {
  readonly engine: Engine;
  readonly store: Store;
  readonly mission: MissionInfo;
  /** Source mission version (default: the current one). */
  readonly from?: string;
  /** Re-fly even slots already verified under the current physics version. */
  readonly force?: boolean;
  readonly dryRun?: boolean;
  /** Integrator step budget per plan (default REVERIFY_MAX_STEPS). */
  readonly maxSteps?: number;
  /** Stop after this many groups in a row were skipped (default 3). */
  readonly maxConsecutiveSkips?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

export interface ReverifySummary {
  entries: number;
  plansFlown: number;
  slotsValid: number;
  slotsInvalid: number;
  unchanged: number;
  written: number;
  /** Groups left unchanged because the verifier gave no verdict on one of their plans. */
  skipped: number;
  /** Set when the run stopped early (too many skipped groups in a row): why. */
  stopped?: string;
}

/**
 * The default step budget per plan: the submit path's MAX_STEPS
 * (infra/leaderboard.yaml), so a plan accepted at submission fits. The
 * verifier Lambda (45 s timeout) runs a full 100 000-step budget plus a cold
 * worst-case chunk build in about 39 s (low over the Moon, 28 s elsewhere); a much larger budget would time out
 * instead of giving a verdict.
 */
export const REVERIFY_MAX_STEPS = 100_000;

/** Rejections that are a verdict on the plan itself; any other refusal (bad-request, unknown-mission, mission-version, ...) is not. */
const PLAN_REJECTIONS: ReadonlySet<string> = new Set(['invalid-plan', 'rule-violation', 'not-flown', 'site-mismatch']);

class Skip {
  constructor(readonly reason: string) {}
}

interface Candidate {
  readonly plan: string;
  /** Launch site of the plan ('' if it no longer decodes). */
  readonly site: string;
  readonly planHash: string;
  readonly at: number;
  readonly ok: boolean;
  readonly values: Values;
  readonly digest: string;
  readonly reason: string;
}

export async function reverify(o: ReverifyOptions): Promise<ReverifySummary> {
  const { engine, store, mission } = o;
  const from = o.from ?? mission.version;
  const physics = engine.physicsVersion;
  const hi = SCORE_HIGHER_IS_BETTER;
  const log = o.log ?? (() => {});
  const now = o.now ?? Date.now;
  const sum: ReverifySummary = { entries: 0, plansFlown: 0, slotsValid: 0, slotsInvalid: 0, unchanged: 0, written: 0, skipped: 0 };
  const maxSkips = o.maxConsecutiveSkips ?? 3;
  let skipRun = 0;

  for await (const src of store.groups(mission.id, from)) {
    sum.entries++;
    const current = from === mission.version;
    const items = [src.all, ...src.sites.values()].filter((e): e is Entry => !!e);
    const upToDate = items.every((e) => BOARDS.every((b) => {
      const s = e.slots[b];
      return !s || (live(s, physics) && s.site !== undefined) || s.status === 'invalid';
    }));
    if (current && upToDate && src.all && !o.force) {
      sum.unchanged++;
      continue;
    }

    // Fly each distinct plan once. No verdict on any of them: leave the whole group as it is.
    const cands = new Map<string, Candidate>();
    let skip: Skip | undefined;
    for (const e of items) {
      for (const b of BOARDS) {
        const plan = e.plans[b];
        const slot = e.slots[b];
        if (!plan || !slot || skip) continue;
        const planHash = slot.planHash || (await sha256Hex(plan));
        if (cands.has(planHash)) continue;
        const c = await fly(engine, mission, plan, planHash, slot.at, o);
        sum.plansFlown++;
        if (c instanceof Skip) skip = c;
        else cands.set(planHash, c);
      }
    }
    if (skip) {
      sum.skipped++;
      log(`${items[0].pid} ${items[0].name}#${items[0].tag}: SKIPPED, left unchanged (no verdict: ${skip.reason}); run again to retry it`);
      if (++skipRun >= maxSkips) {
        sum.stopped = `${skipRun} players in a row skipped (verifier timing out or unavailable?); stopped`;
        log(sum.stopped);
        break;
      }
      continue;
    }
    skipRun = 0;
    const ok = [...cands.values()].filter((c) => c.ok);
    for (const c of cands.values()) if (!c.ok) log(`${items[0].pid} ${items[0].name}#${items[0].tag}: plan ${c.planHash.slice(0, 12)} ${c.site ? `@${c.site} ` : ''}refused: ${c.reason}`);
    if (!current && ok.length === 0) {
      // Carrying into a new version: nothing still succeeds there, so there is nothing to write (the source stays as it is).
      sum.slotsInvalid += cands.size;
      continue;
    }

    const target = current ? src : await store.getGroup(mission.id, mission.version, src.playerHash);
    const first = items[0];
    const ident = { pid: first.pid, name: current ? (target.all?.name ?? first.name) : first.name, tag: first.tag };
    const hidden = isHidden(src) || isHidden(target);
    const created = target.all?.created ?? first.created;
    const base = { ...ident, hidden, created };
    const siteIds = new Set<string>([...target.sites.keys(), ...ok.map((c) => c.site)]);
    if (current) for (const s of src.sites.keys()) siteIds.add(s);
    const sites: Entry[] = [];
    for (const site of siteIds) {
      const old = target.sites.get(site) ?? newEntry(target, site, base);
      const slots: Partial<Record<BoardId, Slot>> = { ...old.slots };
      const plans: Partial<Record<BoardId, string>> = { ...old.plans };
      for (const b of BOARDS) {
        let best: Candidate | undefined;
        for (const c of ok) {
          if (c.site !== site) continue;
          if (!best || better(b, c.values, best.values, hi) || (!better(b, best.values, c.values, hi) && c.at < best.at)) best = c;
        }
        const existing = current ? undefined : old.slots[b];
        if (live(existing, physics) && existing.site !== undefined && (!best || !better(b, best.values, existing, hi))) continue;
        if (best) {
          slots[b] = slotOf(b, { ...best, site }, physics, src.playerHash, hi);
          plans[b] = best.plan;
          sum.slotsValid++;
        } else if (current && old.slots[b]) {
          const prev = old.slots[b]!;
          slots[b] = { ...prev, status: 'invalid', reason: `re-verified under ${physics}: ${cands.get(prev.planHash)?.reason ?? 'no stored plan'}` };
          sum.slotsInvalid++;
        }
      }
      sites.push({ ...old, ...ident, hidden, updated: now(), slots, plans });
    }
    const allBase = target.all ?? newEntry(target, ALL, base);
    const all = { ...allFromSites(allBase, sites, physics, hi, `re-verified under ${physics}: no result still succeeds`), ...ident, hidden, updated: now() };
    log(`${first.pid} ${first.name}#${first.tag}: all ${BOARDS.map((b) => `${b}=${all.slots[b]?.status ?? '-'}${all.slots[b]?.site ? `@${all.slots[b]!.site}` : ''}`).join(' ')}; sites ${sites.map((e) => e.site).join(',') || '-'}`);
    if (o.dryRun) continue;
    if (await store.putEntries([all, ...sites])) sum.written++;
    else log(`${first.pid}: changed while re-verifying (a new submission arrived); run again to pick it up`);
  }
  return sum;
}

async function fly(engine: Engine, mission: MissionInfo, encoded: string, planHash: string, at: number, o: ReverifyOptions): Promise<Candidate | Skip> {
  const base0 = { plan: encoded, planHash, at, values: { score: 0, deltaV: 0, missionTime: 0 } as Values, digest: '' };
  const maxSteps = o.maxSteps ?? REVERIFY_MAX_STEPS;
  const r = await engine.verify(encoded, mission, { maxSteps, allowVersionMismatch: true });
  if (!r.ok) {
    if (!PLAN_REJECTIONS.has(r.error)) return new Skip(`verifier refused the request: ${r.error}: ${r.message}`);
    if (r.error === 'rule-violation') return { ...base0, site: '', ok: false, reason: `breaks the mission rules: ${r.message}` };
    return { ...base0, site: '', ok: false, reason: `plan no longer decodes: ${r.message}` };
  }
  const base = { ...base0, site: r.site };
  const v = r.verdict;
  if (v.status === 'timeout') return new Skip(v.reason);
  // Out of steps is the budget's verdict, not the plan's (a larger --max-steps may finish it).
  if (v.status === 'limit') return new Skip(`step budget of ${maxSteps} ran out (${v.reason})`);
  if (!v.success) return { ...base, ok: false, digest: v.digest, reason: v.status === 'ok' ? `objectives not met (${v.objectives.filter((x) => !x.ok).map((x) => x.detail).join('; ')})` : `${v.status}: ${v.reason}` };
  return { ...base, ok: true, values: { score: v.score, deltaV: v.deltaV, missionTime: v.missionTime }, digest: v.digest, reason: '' };
}
