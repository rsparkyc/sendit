/**
 * What a flyby chain takes against what a ship has: which part is short, and a launch vehicle or a spacecraft preset
 * that can fly it. In the sandbox a launcher's upper stage can fly the departure, so that a small spacecraft needs only
 * its corrections and the capture. Pure; it looks at propellant and at how long the burns get, and flies nothing.
 */
import { departurePlan, departureStage, finishing, FIRST_COAST, type Shortage } from './chain-flight';
import { planAscent, simulationStartOffset, VEHICLES, type MissionPlan, type Spacecraft } from './mission-layer';
import { SPACECRAFT_PRESETS } from './missions';
import { G0, setStages, stageAt } from './nodes';
import { BODY_DATA } from './physics';
import { stagePlan, stageRows } from './vehicle';

export interface Needs {
  departure: number;
  after: number;
}

export interface Ship {
  /** Stage that flies the departure, by name, and what it has for it, m/s. */
  stage: string;
  departure: number;
  /** What the spacecraft has for the rest, m/s. */
  after: number;
  /** The stages share the departure (chain-flight.ts finishing): that stage burns out, and the next, by name, does this much of it, m/s. */
  finish?: { stage: string; dv: number };
}

export interface Remedy extends Ship {
  /** What to choose: a launch vehicle, a spacecraft preset, or both; null: as it is. */
  vehicle: string | null;
  preset: string | null;
}

/** Longest burns that still do about what they would at once, s: near the Earth, and at a capture. */
const LONGEST = { departure: 40 * 60, after: 3 * 3600 };

/** What a plan's ship has for a departure and for what comes after it, or null when it does not reach orbit or could not do it in time. */
export function shipFor(plan: MissionPlan, needs: Needs): Ship | null {
  const ascent = planAscent(plan, BODY_DATA);
  if (ascent && !ascent.ok) return null;
  const p = departureStage(plan, needs.departure);
  const k = stageAt(p, simulationStartOffset(p.start) + FIRST_COAST);
  const rows = stageRows(p);
  const stages = stagePlan(p, ascent);
  const last = rows.length - 1;
  const length = (q: number, mass: number, dv: number) => ((mass * rows[q].isp * G0) / rows[q].thrust) * (1 - Math.exp(-dv / (rows[q].isp * G0)));
  if (length(k, rows[k].dryMass + stages[k].left + rows[k].above, needs.departure) > LONGEST.departure) return null;
  if (length(last, rows[last].wetMass, needs.after) > LONGEST.after) return null;
  const total = stages[last].dvLeft;
  return k === last ? { stage: rows[k].name, departure: total - needs.after, after: needs.after } : { stage: rows[k].name, departure: stages[k].dvLeft, after: total };
}

/** What the finish of a departure can take, against what is missing: it burns long, on the way out (flown: 1.3 to 1.8 times). */
const FINISH_LOSS = 1.8;

/** As shipFor, with a departure that two stages share; null also when one of them has enough. */
export function sharedShipFor(plan: MissionPlan, needs: Needs): Ship | null {
  const ascent = planAscent(plan, BODY_DATA);
  if (ascent && !ascent.ok) return null;
  const p = departurePlan(plan, needs.departure, needs.after);
  const k = stageAt(p, simulationStartOffset(p.start) + FIRST_COAST);
  const rows = stageRows(p);
  const stages = stagePlan(p, planAscent(p, BODY_DATA));
  const last = rows.length - 1;
  const first = stages[k].dvLeft;
  const f = first < needs.departure ? finishing(p, k, needs.departure, needs.after) : null;
  if (!f?.ok) return null;
  const length = (((rows[k].dryMass + stages[k].left + rows[k].above) * rows[k].isp * G0) / rows[k].thrust) * (1 - Math.exp(-first / (rows[k].isp * G0)));
  if (length > LONGEST.departure || ((rows[last].wetMass * rows[last].isp * G0) / rows[last].thrust) * (1 - Math.exp(-needs.after / (rows[last].isp * G0))) > LONGEST.after) return null;
  const dv = FINISH_LOSS * f.rest;
  if (f.has < dv) return null;
  return { stage: rows[k].name, departure: first, after: stages[last].dvLeft - (f.stage === last ? dv : 0), finish: { stage: rows[f.stage].name, dv } };
}

/** The smallest change of ship that can fly it: a launch vehicle under the same spacecraft, else under another one, else another spacecraft alone. Under each spacecraft, first one whose departure takes a single stage, then one whose stages share it. The ship as it is, when its stages can share it, comes before all. Null: none here can. */
export function remedyFor(plan: MissionPlan, needs: Needs): Remedy | null {
  const { separations: _s, ...bare } = plan;
  void _s;
  const base: MissionPlan = { ...bare, burns: [] };
  const lower = base.lowerStages?.length ? base.lowerStages : null;
  const crafts = [...SPACECRAFT_PRESETS].sort((a, b) => a.craft.wetMass - b.craft.wetMass);
  const attempt = (under: readonly Spacecraft[] | null, craft: Spacecraft, vehicle: string | null, preset: string | null): Remedy | null => {
    const s = shipFor(setStages(base, under, craft), needs);
    return s && s.departure >= 1.02 * needs.departure && s.after >= needs.after ? { ...s, vehicle, preset } : null;
  };
  const share = (under: readonly Spacecraft[] | null, craft: Spacecraft, vehicle: string | null, preset: string | null): Remedy | null => {
    const s = under ? sharedShipFor(setStages(base, under, craft), needs) : null;
    return s && s.after >= needs.after ? { ...s, vehicle, preset } : null;
  };
  const asItIs = share(lower, base.spacecraft, null, null);
  if (asItIs) return asItIs;
  const vehicles = base.start.kind === 'launch' ? VEHICLES.map((v) => ({ name: v.name.replace(/\s*\(.*\)\s*$/, ''), stages: v.stages })) : [];
  for (const fly of [attempt, share]) for (const v of vehicles) { const r = fly(v.stages, base.spacecraft, v.name, null); if (r) return r; }
  for (const c of crafts) for (const fly of [attempt, share]) for (const v of vehicles) { const r = fly(v.stages, c.craft, v.name, c.label); if (r) return r; }
  for (const c of crafts) for (const fly of [attempt, share]) { const r = fly(lower, c.craft, null, c.label); if (r) return r; }
  return null;
}

const ms = (v: number) => `${Math.round(v).toLocaleString('en-US')} m/s`;

/** The same where two stages share the departure, or could: what both have together, against all they have to do. Null: only one flies it. */
function two(s: Shortage, who: (name: string) => string, names: readonly string[]): string | null {
  if (s.finished) {
    const { finished: f } = s;
    return `The departure takes ${ms(f.has + f.dv)}, shared by two stages, and the corrections and burns after it at least ${ms(s.needs - f.dv)}: ${ms(f.has + s.needs)} together. ${who(names[f.stage]).replace(/^t/, 'T')} has ${ms(f.has)} and ${who(names[s.stage])} ${ms(s.has)}: ${ms(f.has + s.has)} together.`;
  }
  if (s.part !== 'departure' || !s.next) return null;
  const { next } = s;
  const needs = s.needs + next.after;
  const has = s.has + next.has;
  const what = `The departure takes ${ms(s.needs)}${next.after > 0 ? `, and the burns after it ${ms(next.after)}: ${ms(needs)} together` : ''}. ${who(names[s.stage]).replace(/^t/, 'T')} has ${ms(s.has)} and ${who(names[next.stage])} ${ms(next.has)}: ${ms(has)} together.`;
  return has < needs ? what : `${what} But finishing the departure would take ${who(names[next.stage])} a burn of about ${Math.round(next.length / 60)} min on the way out, and with that the flight does not reach its first stop.`;
}

/** "The departure takes 3,748 m/s and the Spacecraft has 2,506 m/s.", and what fixes it (`choose`: the ship is the player's to choose). */
export function shortText(plan: MissionPlan, s: Shortage, needs: Needs, choose: boolean): string {
  const rows = stageRows(plan);
  const who = (name: string) => (name === 'Spacecraft' ? 'the spacecraft' : `the ${name}`);
  const single = rows.length === 1 && s.part === 'after';
  const what = s.part === 'departure' ? `The departure takes ${ms(s.needs)}` : `The corrections${needs.after > 0 ? ' and burns' : ''} after the departure take at least ${ms(s.needs)}`;
  const said = two(s, who, rows.map((r) => r.name)) ?? `${what}, and ${who(rows[s.stage].name)} has ${ms(s.has)}${single ? ' left for them' : ''}.`;
  if (!choose) return said;
  const r = remedyFor(plan, needs);
  if (!r) return `${said} No launch vehicle or spacecraft preset here can fly this chain.`;
  if (!r.preset && !r.vehicle) return `${said} The ship has about enough when its stages share the departure.`;
  const pick = [r.preset && `the spacecraft preset “${r.preset}”`, r.vehicle && `the vehicle preset ${r.vehicle}`].filter(Boolean).join(' and ');
  return `${said} To fly it, choose ${pick} in the Vehicle window: ${r.stage === 'Spacecraft' ? `it has about ${ms(r.departure + r.after)} in all` : r.finish ? `the ${r.stage} has about ${ms(r.departure)} in orbit and burns out in the departure, and ${who(r.finish.stage)} finishes it with up to ${ms(r.finish.dv)}${r.finish.stage === 'Spacecraft' ? ' and has' : '; the spacecraft has'} ${ms(r.after)} for the rest` : `the ${r.stage} has about ${ms(r.departure)} in orbit for the departure, and the spacecraft ${ms(r.after)} for the rest`}.`;
}
