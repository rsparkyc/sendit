/**
 * What a flyby chain takes against what a ship has: which part is short, and what would fly it: a launch vehicle or a
 * spacecraft preset for the chain as it is, or a looser orbit at its end, if need be with another ship. In the sandbox a
 * launcher's upper stage can fly the departure, so that a small spacecraft needs only its corrections and the capture.
 * Pure; it looks at propellant and at how long the burns get, and flies nothing.
 */
import { captureBurn, looserOrbits, orbitText, type CaptureOrbit } from './capture-orbit';
import { departurePlan, departureStage, finishing, FIRST_COAST, type CaptureNeed, type ChainFlight, type Shortage } from './chain-flight';
import { planAscent, simulationStartOffset, VEHICLES, type MissionPlan, type Spacecraft } from './mission-layer';
import { SPACECRAFT_PRESETS } from './missions';
import { G0, setStages, stageAt } from './nodes';
import { BODIES, BODY_DATA } from './physics';
import { catalogMatch, stagePlan, stageRows, type StageRow } from './vehicle';

export interface Needs {
  departure: number;
  /** After it; without the capture, where that is given on its own. */
  after: number;
  capture?: CaptureNeed;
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
  /** The ship that is. */
  lower: readonly Spacecraft[] | null;
  craft: Spacecraft;
  /** The orbit to capture into instead of the one asked for; null: none, it flies past. */
  capture?: CaptureOrbit | null;
  /** What the burn into it may take with what its length loses, m/s. */
  takes?: number;
}

/** Longest burns that still do about what they would at once, s: near the Earth, and after the departure. */
const LONGEST = { departure: 40 * 60, after: 3 * 3600 };

/**
 * What a capture burn loses by its length, beside one done at once: this times the square of its length in units of the
 * time scale of the pass, the root of rp³/GM. Flown at Mars and Jupiter with the small probe: 0.014 to 0.034, in 1.8 to 4.9 of them (Mars,
 * 1,134 m/s in 79 min: 1,457; Jupiter, 982 m/s in an hour: 1,108). Longer ones are not counted on.
 */
const CAPTURE_LOSS = 0.04;
const LONGEST_CAPTURE = 4;
/** Room on top of it. */
const CAPTURE_ROOM = 1.05;

/** How long a stage of a mass burns for `dv`, s. */
const burnTime = (q: StageRow, mass: number, dv: number) => ((mass * q.isp * G0) / q.thrust) * (1 - Math.exp(-dv / (q.isp * G0)));

/** What all after the departure takes the last stage, m/s, with what a small engine loses at the capture; null: its engine is too weak. */
function restTakes(needs: Needs, row: StageRow): number | null {
  if (burnTime(row, row.wetMass, needs.after) > LONGEST.after) return null;
  const c = needs.capture;
  if (!c) return needs.after;
  const b = BODY_DATA.find((q) => q.id === c.body)!;
  const mass = Math.max(row.dryMass, row.wetMass * Math.exp(-needs.after / (row.isp * G0)));
  const scale = Math.sqrt((b.referenceRadius + c.orbit.periapsis) ** 3 / b.gm);
  const x = burnTime(row, mass, c.dv) / scale;
  return x > LONGEST_CAPTURE ? null : needs.after + CAPTURE_ROOM * c.dv * (1 + CAPTURE_LOSS * x * x);
}

/** What a plan's ship has for a departure and for what comes after it, or null when it does not reach orbit or could not do it in time. */
export function shipFor(plan: MissionPlan, needs: Needs): Ship | null {
  const ascent = planAscent(plan, BODY_DATA);
  if (ascent && !ascent.ok) return null;
  const after = restTakes(needs, stageRows(plan).at(-1)!);
  if (after === null) return null;
  const p = departureStage(plan, needs.departure, after);
  const k = stageAt(p, simulationStartOffset(p.start) + FIRST_COAST);
  const rows = stageRows(p);
  const stages = stagePlan(p, ascent);
  const last = rows.length - 1;
  if (burnTime(rows[k], rows[k].dryMass + stages[k].left + rows[k].above, needs.departure) > LONGEST.departure) return null;
  const total = stages[last].dvLeft;
  return k === last ? { stage: rows[k].name, departure: total - after, after } : { stage: rows[k].name, departure: stages[k].dvLeft, after: total };
}

/** What the finish of a departure can take, against what is missing, by how long it burns, s, on the way out (flown: 1.3 to 1.8 times in most of an hour, 1.02 in 11 minutes). */
const finishLoss = (length: number) => 1 + 0.8 * Math.min(1, length / 2700) ** 2;

/** As shipFor, with a departure that two stages share; null also when one of them has enough. */
export function sharedShipFor(plan: MissionPlan, needs: Needs): Ship | null {
  const ascent = planAscent(plan, BODY_DATA);
  if (ascent && !ascent.ok) return null;
  const rest = restTakes(needs, stageRows(plan).at(-1)!);
  if (rest === null) return null;
  const p = departurePlan(plan, needs.departure, rest);
  const k = stageAt(p, simulationStartOffset(p.start) + FIRST_COAST);
  const rows = stageRows(p);
  const stages = stagePlan(p, planAscent(p, BODY_DATA));
  const last = rows.length - 1;
  const first = stages[k].dvLeft;
  const f = first < needs.departure ? finishing(p, k, needs.departure, rest) : null;
  if (!f?.ok) return null;
  if (burnTime(rows[k], rows[k].dryMass + stages[k].left + rows[k].above, first) > LONGEST.departure) return null;
  const dv = finishLoss(f.length) * f.rest;
  if (f.has < dv) return null;
  return { stage: rows[k].name, departure: first, after: stages[last].dvLeft - (f.stage === last ? dv : 0), finish: { stage: rows[f.stage].name, dv } };
}

/** The plan with nothing but its ship and its start. */
function bare(plan: MissionPlan): MissionPlan {
  const { separations: _s, ...rest } = plan;
  void _s;
  return { ...rest, burns: [] };
}

/** A ship that has enough, by one stage or by two that share the departure. */
function fits(base: MissionPlan, lower: readonly Spacecraft[] | null, craft: Spacecraft, needs: Needs, how: 'one' | 'two'): Ship | null {
  const plan = setStages(base, lower, craft);
  if (how === 'two' && !lower) return null;
  const s = how === 'one' ? shipFor(plan, needs) : sharedShipFor(plan, needs);
  const after = restTakes(needs, stageRows(plan).at(-1)!);
  return s && after !== null && s.after >= after && (how === 'two' || s.departure >= 1.02 * needs.departure) ? s : null;
}

/**
 * The smallest change of ship that can fly it: another launch vehicle, else another spacecraft (the lightest first), else
 * both. With each, first by one stage, then by two that share the departure. The ship as it is comes before all when its
 * stages can share the departure; and with `asIs`, when the chain is not the one it just failed at, also by one stage. Null: none here can. `choose`: the ship can be changed.
 */
export function remedyFor(plan: MissionPlan, needs: Needs, asIs = false, choose = true): Remedy | null {
  const base = bare(plan);
  const lower = base.lowerStages?.length ? base.lowerStages : null;
  const crafts = [...SPACECRAFT_PRESETS].sort((a, b) => a.craft.wetMass - b.craft.wetMass);
  type Under = { name: string | null; stages: readonly Spacecraft[] | null };
  type Top = { label: string | null; craft: Spacecraft };
  const own: Under = { name: null, stages: lower };
  const ship: Top = { label: null, craft: base.spacecraft };
  const attempt = (u: Under, t: Top, ways: readonly ('one' | 'two')[] = ['one', 'two']): Remedy | null => {
    for (const how of ways) {
      const s = fits(base, u.stages, t.craft, needs, how);
      if (s) return { ...s, vehicle: u.name, preset: t.label, lower: u.stages, craft: t.craft };
    }
    return null;
  };
  const first = attempt(own, ship, asIs ? ['one', 'two'] : ['two']);
  if (first || !choose) return first;
  const vehicles: Under[] = base.start.kind === 'launch' ? VEHICLES.filter((v) => v.id !== catalogMatch(base.lowerStages)?.id).map((v) => ({ name: v.name.replace(/\s*\(.*\)\s*$/, ''), stages: v.stages })) : [];
  // (Delivered to its orbit without a launcher, which the sandbox allows, comes after every launcher.)
  if (vehicles.length && lower) vehicles.push({ name: 'Spacecraft only', stages: null });
  const tops: Top[] = crafts.map((c) => ({ label: c.label, craft: c.craft }));
  for (const how of ['one', 'two'] as const) for (const u of vehicles) { const r = attempt(u, ship, [how]); if (r) return r; }
  for (const t of tops) { const r = attempt(own, t); if (r) return r; }
  for (const t of tops) for (const how of ['one', 'two'] as const) for (const u of vehicles) { const r = attempt(u, t, [how]); if (r) return r; }
  return null;
}

/** With a looser orbit at the end: the smallest change of ship that can fly some of them, and the one nearest to what was asked that it can. */
function looserFor(plan: MissionPlan, needs: Needs, choose: boolean): Remedy | null {
  const c = needs.capture!;
  const into = (orbit: CaptureOrbit): Needs => ({ ...needs, capture: { ...c, orbit, dv: captureBurn(c.body, orbit, c.vInf) } });
  const orbits = looserOrbits(c.body, c.orbit, c.soi);
  if (!orbits.length) return null;
  const r = remedyFor(plan, into(orbits[orbits.length - 1]), true, choose);
  if (!r) return null;
  const how = r.finish ? 'two' : 'one';
  for (const orbit of orbits) {
    const s = fits(bare(plan), r.lower, r.craft, into(orbit), how);
    if (s) return { ...s, vehicle: r.vehicle, preset: r.preset, lower: r.lower, craft: r.craft, capture: orbit, takes: restTakes(into(orbit), stageRows(setStages(bare(plan), r.lower, r.craft)).at(-1)!)! - needs.after };
  }
  return null;
}

/** All of the ship at the start, kg. */
const massOf = (r: Remedy): number => [...(r.lower ?? []), r.craft].reduce((s, q) => s + q.wetMass, 0);

/**
 * What would fly it, the smallest changes: of the ship for the chain as it is, and of the orbit at its end where another
 * ship, or this one, can then do it. The lighter ship comes first: the looser orbit takes less of the burns too, and the other
 * is for who wants to keep the tight one. Only when neither helps: without the capture. Empty: nothing here does.
 */
export function remediesFor(plan: MissionPlan, needs: Needs, choose = true): Remedy[] {
  const whole = remedyFor(plan, needs, false, choose);
  if (!needs.capture) return whole ? [whole] : [];
  const loose = whole && !whole.vehicle && !whole.preset ? null : looserFor(plan, needs, choose);
  const same = whole && loose && whole.vehicle === loose.vehicle && whole.preset === loose.preset;
  const found = [whole, same ? null : loose].filter((r) => r !== null);
  if (found.length === 2 && massOf(found[1]) <= massOf(found[0])) found.reverse();
  if (found.length) return found;
  const past = remedyFor(plan, { departure: needs.departure, after: needs.after }, true, choose);
  return past ? [{ ...past, capture: null }] : [];
}

/** What a chain that fell short takes: what the flight took so far, if that is more than planned, and what the corrections add. */
export function needsOf(f: ChainFlight): Needs {
  const { departure, after, capture } = f.needs;
  const last = f.rows.at(-1);
  const short = last?.short;
  const flown = f.rows.filter((r) => typeof r.leg === 'number' && r.leg > 1).reduce((s, r) => s + (r.burn?.dv ?? 0), 0);
  const told = short?.part === 'after' ? short.needs - (short.finished?.dv ?? 0) : 0;
  const legs = 1.2 * (after - (capture?.dv ?? 0)) + 50;
  return {
    departure: Math.max(departure, short?.part === 'departure' ? short.needs : 0),
    after: Math.max(legs, last?.leg === 'capture' ? flown : told),
    ...(capture ? { capture } : {}),
  };
}

/** What would fly a chain that did not go, in the order it is said (chain-flight-view.ts). `choose`: the ship is the player's to choose. */
export function chainRemedies(f: ChainFlight, choose: boolean): Remedy[] {
  const last = f.rows.at(-1);
  if (f.state !== 'failed' || !(last?.short || last?.weak)) return [];
  return remediesFor(f.plan, needsOf(f), choose);
}

/** What the ship has left for a capture after the departure and `flybys`, the burns between, m/s; null: it does not reach orbit, or its flight has begun. */
export function leftForCapture(plan: MissionPlan, departure: number, flybys: number): number | null {
  if (plan.now !== undefined || !Number.isFinite(departure + flybys)) return null;
  const base = bare(plan);
  const ascent = planAscent(base, BODY_DATA);
  if (ascent && !ascent.ok) return null;
  const p = departurePlan(base, departure, flybys);
  const k = stageAt(p, simulationStartOffset(p.start) + FIRST_COAST);
  const stages = stagePlan(p, ascent);
  const last = stages.length - 1;
  const has = stages[last].dvLeft - flybys;
  if (k === last) return Math.max(0, has - departure);
  if (stages[k].dvLeft >= departure) return Math.max(0, has);
  const f = finishing(p, k, departure, flybys);
  return f?.ok ? Math.max(0, has - (f.stage === last ? finishLoss(f.length) * f.rest : 0)) : 0;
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

/** Why a launcher's upper stage does not fly the departure: nothing of it is left by then. '' if it does. */
function burnedOut(plan: MissionPlan): string {
  const ascent = planAscent(plan, BODY_DATA);
  const rows = stageRows(plan);
  const last = rows.length - 1;
  if (!ascent?.ok || last < 1 || ascent.upperStage < last) return '';
  const spent = rows[last].deltaV - stagePlan(bare(plan), ascent)[last].dvLeft;
  return ` The ${rows[last - 1].name} burned out getting this spacecraft to orbit${spent > 1 ? `, and the spacecraft spent ${ms(spent)} finishing the climb` : ''}.`;
}

const who = (name: string) => (name === 'Spacecraft' ? 'the spacecraft' : `the ${name}`);

/** "The departure takes 3,748 m/s and the Spacecraft has 2,506 m/s.", and why the upper stage does not fly it. */
export function shortText(plan: MissionPlan, s: Shortage, needs: Needs): string {
  const rows = stageRows(plan);
  const single = rows.length === 1 && s.part === 'after';
  const what = s.part === 'departure' ? `The departure takes ${ms(s.needs)}` : `The corrections${needs.after > 0 || needs.capture ? ' and burns' : ''} after the departure take at least ${ms(s.needs)}`;
  const said = two(s, who, rows.map((r) => r.name)) ?? `${what}, and ${who(rows[s.stage].name)} has ${ms(s.has)}${single ? ' left for them' : ''}.`;
  return said + (s.part === 'departure' ? burnedOut(plan) : '');
}

/** What the ship of a remedy has for it. */
function shipText(r: Remedy): string {
  if (r.stage === 'Spacecraft') return `it has about ${ms(r.departure + r.after)} in all`;
  const { finish } = r;
  if (finish) return `its stages share the departure, and the spacecraft then has about ${ms(r.after)} for the rest`;
  return `the ${r.stage} has about ${ms(r.departure)} in orbit for the departure, and the spacecraft ${ms(r.after)} for the rest`;
}

/** The remedies in words, one each. `choose`: as for chainRemedies. `past`: the plan flies past the last stop as it is. */
export function remedyTexts(remedies: readonly Remedy[], needs: Needs, choose = true, past = false): string[] {
  const c = needs.capture;
  const at = c && (BODIES.find((b) => b.id === c.body)?.name ?? c.body);
  return remedies.map((r, i) => {
    const pick = [r.preset && `the spacecraft preset “${r.preset.replace(/ \(.*$/, '')}”`, r.vehicle && `the vehicle preset ${r.vehicle}`].filter(Boolean).join(' and ');
    if (r.capture === undefined && i > 0) return `To keep the orbit of ${orbitText(c!.body, c!.orbit)}, choose ${pick}: ${shipText(r)}.`;
    if (r.capture === undefined) return pick ? `To fly it, choose ${pick} in the Vehicle window: ${shipText(r)}.` : 'The ship has about enough when its stages share the departure.';
    // Whatever ship: it is the capture that none here can do.
    const problem = remedies.length > 1 ? '' : `The capture is the problem: into ${orbitText(c!.body, c!.orbit)} it takes ${ms(c!.dv)}, and ${choose ? 'no ship here can' : 'this ship cannot'} do that after the rest${r.capture ? '' : ', nor capture into a looser orbit'}. `;
    const ship = pick ? `${i > 0 ? 'Or choose' : 'Choose'} ${pick}` : i > 0 ? 'Or keep this ship' : 'Keep this ship';
    if (!r.capture && past && !pick) return problem.trim();
    if (!r.capture) return `${problem}${ship} and only fly past ${at}.`;
    const dv = captureBurn(c!.body, r.capture, c!.vInf);
    const long = r.takes !== undefined && r.takes > 1.05 * dv ? ` (up to ${ms(r.takes)} with so small an engine)` : '';
    // Before a ship that can keep the orbit: why this one cannot.
    const left = r.after - needs.after;
    const why = i > 0 || problem ? '' : ` The orbit asked for takes ${ms(c!.dv)}, ${left < c!.dv ? `and ${pick ? 'that' : 'this'} ship has ${ms(left)} left for it after the departure` : `too much for the engine of ${pick ? 'that' : 'this'} ship`}.`;
    return `${problem}${ship} and capture into ${orbitText(c!.body, r.capture)}: ${ms(dv)}${i > 0 ? ` instead of ${ms(c!.dv)}` : ''}${long}.${why}`;
  });
}

/** When nothing here can. */
export const noneText = (needs: Needs): string => `No launch vehicle or spacecraft preset here can fly this chain${needs.capture ? ', even without the capture' : ''}.`;

/** What a click on a remedy changes. */
export const remedyButton = (r: Remedy): string => [r.vehicle || r.preset ? 'ship' : '', r.capture !== undefined ? 'capture' : ''].filter(Boolean).join(' and ').replace(/^/, 'Change ');
