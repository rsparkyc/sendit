/**
 * What a flyby chain takes against what a ship has: which part is short, and a launch vehicle or a spacecraft preset
 * that can fly it. In the sandbox a launcher's upper stage can fly the departure, so that a small spacecraft needs only
 * its corrections and the capture. Pure; it looks at propellant and at how long the burns get, and flies nothing.
 */
import { departureStage, FIRST_COAST, type Shortage } from './chain-flight';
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

/** The smallest change of ship that can fly it: a launch vehicle under the same spacecraft, else under another one, else another spacecraft alone. Null: none here can. */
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
  const vehicles = base.start.kind === 'launch' ? VEHICLES.map((v) => ({ name: v.name.replace(/\s*\(.*\)\s*$/, ''), stages: v.stages })) : [];
  for (const v of vehicles) { const r = attempt(v.stages, base.spacecraft, v.name, null); if (r) return r; }
  for (const c of crafts) for (const v of vehicles) { const r = attempt(v.stages, c.craft, v.name, c.label); if (r) return r; }
  for (const c of crafts) { const r = attempt(lower, c.craft, null, c.label); if (r) return r; }
  return null;
}

const ms = (v: number) => `${Math.round(v).toLocaleString('en-US')} m/s`;

/** "The departure takes 3,748 m/s and the Spacecraft has 2,506 m/s.", and what fixes it (`choose`: the ship is the player's to choose). */
export function shortText(plan: MissionPlan, s: Shortage, needs: Needs, choose: boolean): string {
  const rows = stageRows(plan);
  const who = (name: string) => (name === 'Spacecraft' ? 'the spacecraft' : `the ${name}`);
  const single = rows.length === 1 && s.part === 'after';
  const what = s.part === 'departure' ? `The departure takes ${ms(s.needs)}` : `The corrections${needs.after > 0 ? ' and burns' : ''} after the departure take at least ${ms(s.needs)}`;
  const said = `${what}, and ${who(rows[s.stage].name)} has ${ms(s.has)}${single ? ' left for them' : ''}.`;
  if (!choose) return said;
  const r = remedyFor(plan, needs);
  if (!r) return `${said} No launch vehicle or spacecraft preset here can fly this chain.`;
  const pick = [r.preset && `the spacecraft preset “${r.preset}”`, r.vehicle && `the vehicle preset ${r.vehicle}`].filter(Boolean).join(' and ');
  return `${said} To fly it, choose ${pick} in the Vehicle window: ${r.stage === 'Spacecraft' ? `it has about ${ms(r.departure + r.after)} in all` : `the ${r.stage} has about ${ms(r.departure)} in orbit for the departure, and the spacecraft ${ms(r.after)} for the rest`}.`;
}
