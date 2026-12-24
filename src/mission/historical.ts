/**
 * Historical missions: pre-built, view-only reconstructions of real
 * gravity-assist tours, flown by the game's own (unchanged) physics. The
 * plans were solved offline (test/historical-solve.test.ts the designs,
 * test/historical-repair.test.ts the flights with burn errors) and ship as
 * encoded plan strings in data/historical-plans.json; nothing is solved at
 * runtime. They are not missions with objectives and are never scored.
 *
 * Hypothetical missions (`hypothetical: true`, so far the Earth–Moon L1 station) use the same
 * mechanism for plans that were never flown: a pre-built showcase, solved offline the same way
 * (test/l1-solve.test.ts), view-only, unscored, listed apart from the historical ones.
 */
import solved from './data/historical-plans.json' with { type: 'json' };
import { decodePlan, type MissionPlan, type Spacecraft } from './plan';
import { vehicleSpec } from './vehicles';

/** Spacecraft as flown (approximate public figures). */
export const HISTORICAL_SPACECRAFT: Readonly<Record<'messenger' | 'parker' | 'l1-station', Spacecraft>> = {
  // 1107.9 kg at launch; LVA (LEROS 1b) 645 N, 317 s. The real craft carried 607.8 kg of
  // propellant (dry ~500 kg); the reconstruction's manoeuvres cost more than the flown ones, so its
  // dry mass is lowered to 440 kg to leave room for the orbit insertion (see the mission note).
  messenger: { wetMass: 1107.9, dryMass: 440, engines: [{ thrust: 645, isp: 317 }] },
  // 685 kg at launch, 555 kg dry; twelve 4.4 N hydrazine thrusters (~220 s) taken together. The
  // reconstruction's corrections cost more than the flown ones: dry mass lowered to 500 kg.
  parker: { wetMass: 685, dryMass: 500, engines: [{ thrust: 52.8, isp: 220 }] },
  // Hypothetical: the campaign's 6.5 t lunar probe (10 kN, 320 s) with a 220 N, 290 s thruster for the trims.
  'l1-station': { wetMass: 6500, dryMass: 3250, engines: [{ thrust: 10e3, isp: 320 }, { thrust: 220, isp: 290 }] },
};

export interface HistoricalEvent {
  label: string;
  body: string;
  /** Historical date (UTC, ISO) and altitude, km. */
  historicalDate: string;
  historicalAltitudeKm: number;
  /** In the reconstruction (filled from the solved replay). */
  t: number;
  altitudeKm: number;
}

export interface HistoricalMission {
  id: string;
  title: string;
  vehicle: string;
  description: string;
  /** How faithful the reconstruction is. */
  note: string;
  plan: MissionPlan;
  /** Never flown: a hypothetical showcase plan (listed and labelled apart from the historical ones). */
  hypothetical: boolean;
  events: readonly HistoricalEvent[];
  /** Delta-v of the spacecraft's own burns in the reconstruction, m/s. */
  spacecraftDeltaV: number;
}

interface SolvedEntry {
  plan: string;
  digest: string;
  deltaV: number;
  achieved: { label: string; body: string; t: number; altitudeKm: number }[];
}

const DATA = solved as unknown as Record<string, SolvedEntry>;

export const HISTORICAL_FACTS: Record<string, { title: string; vehicle: string; description: string; caveat: string; hypothetical?: boolean; events: { label: string; date: string; altitudeKm: number }[] }> = {
  messenger: {
    title: 'MESSENGER (2004-2011)',
    vehicle: 'delta-ii-7925h',
    caveat: 'Deep-space manoeuvres are re-solved, not the flown ones (those were about 1.04 km/s in all, plus a 0.86 km/s insertion), and cost more here, so the model spacecraft is given about 60 kg more propellant than MESSENGER carried. Launch time of day differs (geometry of this launch model). Small trajectory-correction trims before each flyby take out the burns\' execution errors, as the real mission\'s TCMs did.',
    description: 'NASA/JHUAPL MESSENGER reached Mercury orbit by losing speed through six planetary flybys: Earth once, Venus twice and Mercury three times, with five deep-space manoeuvres between them, before a 15-minute insertion burn in March 2011.',
    events: [
      { label: 'Earth flyby', date: '2005-08-02T19:13Z', altitudeKm: 2347 },
      { label: 'Venus flyby 1', date: '2006-10-24T08:34Z', altitudeKm: 2990 },
      { label: 'Venus flyby 2', date: '2007-06-05T23:08Z', altitudeKm: 338 },
      { label: 'Mercury flyby 1', date: '2008-01-14T19:04Z', altitudeKm: 200 },
      { label: 'Mercury flyby 2', date: '2008-10-06T08:40Z', altitudeKm: 200 },
      { label: 'Mercury flyby 3', date: '2009-09-29T21:55Z', altitudeKm: 228 },
      { label: 'Mercury orbit insertion', date: '2011-03-18T00:45Z', altitudeKm: 200 },
    ],
  },
  parker: {
    title: 'Parker Solar Probe (2018-2024)',
    vehicle: 'delta-iv-heavy-star48bv',
    caveat: 'Parker flew its tour with only small trajectory corrections; this reconstruction needs larger ones between flybys because its flyby geometry was solved approximately. Flyby altitudes are free to differ from the flown ones where that saves propellant, and the model spacecraft carries about 55 kg more propellant than Parker did. Small trims before each flyby take out the burns\' execution errors.',
    description: 'NASA/JHUAPL Parker Solar Probe left Earth with the highest launch energy of its time and then used seven Venus flybys, with no large engine burns, to lower its perihelion step by step to about 9.9 solar radii (6.9 million km from the Sun\'s centre) in December 2024.',
    events: [
      { label: 'Venus flyby 1', date: '2018-10-03T08:44Z', altitudeKm: 2548 },
      { label: 'Venus flyby 2', date: '2019-12-26T18:14Z', altitudeKm: 3023 },
      { label: 'Venus flyby 3', date: '2020-07-11T03:22Z', altitudeKm: 834 },
      { label: 'Venus flyby 4', date: '2021-02-20T20:05Z', altitudeKm: 2392 },
      { label: 'Venus flyby 5', date: '2021-10-16T09:37Z', altitudeKm: 3786 },
      { label: 'Venus flyby 6', date: '2023-08-21T18:28Z', altitudeKm: 3939 },
      { label: 'Venus flyby 7', date: '2024-11-06T17:28Z', altitudeKm: 317 },
      // 6.9 million km from the Sun's centre (9.86 solar radii), 6.2 million km above its surface.
      { label: 'Closest perihelion', date: '2024-12-24T11:53Z', altitudeKm: 6_200_000 },
    ],
  },
  'l1-station': {
    title: 'Earth–Moon L1 station (hypothetical)',
    vehicle: 'falcon-9',
    hypothetical: true,
    caveat: 'The Falcon 9 upper stage flies the translunar injection, timed so the coast passes through L1, with a course correction on the way; the probe matches L1\'s velocity there in one main-engine burn, then trims once a day with a 220 N thruster to stay on the point.',
    description: 'A hypothetical mission, never flown: a probe launched from Cape Canaveral parks at the Earth–Moon L1 point, about 58 000 km short of the Moon on the Earth–Moon line, and holds there for 60 days with small daily trim burns.',
    events: [],
  },
};

/** TDB seconds from J2000 for an ISO UTC date (TT - UTC = 32.184 s + 32 or 37 leap seconds in the 2004-2024 span; good to seconds). */
function utcIsoToTdb(iso: string): number {
  const ms = Date.parse(iso);
  const leap = ms < Date.UTC(2006, 0, 1) ? 32 : ms < Date.UTC(2009, 0, 1) ? 33 : ms < Date.UTC(2012, 6, 1) ? 34 : ms < Date.UTC(2015, 6, 1) ? 35 : ms < Date.UTC(2017, 0, 1) ? 36 : 37;
  return (ms - Date.UTC(2000, 0, 1, 12)) / 1000 + 32.184 + leap;
}

function build(id: string): HistoricalMission | null {
  const f = HISTORICAL_FACTS[id];
  const s = DATA[id];
  if (!f || !s) return null;
  const events = f.events.map((e, i): HistoricalEvent => ({ label: e.label, body: s.achieved[i]?.body ?? '', historicalDate: e.date, historicalAltitudeKm: e.altitudeKm, t: s.achieved[i]?.t ?? NaN, altitudeKm: s.achieved[i]?.altitudeKm ?? NaN }));
  let worst = 0;
  for (const e of events) if (e.body !== 'sun') worst = Math.max(worst, Math.abs(e.t - utcIsoToTdb(e.historicalDate)));
  const within = worst < 3600 ? 'within an hour' : worst < 86400 ? `within ${Math.ceil(worst / 3600)} hours` : `within ${Math.ceil(worst / 86400)} days`;
  if (f.hypothetical) {
    const note = `Hypothetical: never flown. A plan solved in the game's own physics, launch vehicle model and solved manoeuvres. ${f.caveat}`;
    return { id, title: f.title, vehicle: vehicleSpec(f.vehicle).name, description: f.description, note, plan: decodePlan(s.plan), hypothetical: true, events, spacecraftDeltaV: s.deltaV };
  }
  const note = `Reconstruction, not flight data: the game's own physics, launch vehicle model and solved manoeuvres. Flybys ${within} of the historical times${events.some((e) => e.body !== 'sun' && Math.abs(e.altitudeKm - e.historicalAltitudeKm) > 100) ? ' (some altitudes differ, see below)' : ', at about the flown altitudes'}. ${f.caveat}`;
  return { id, title: f.title, vehicle: vehicleSpec(f.vehicle).name, description: f.description, note, plan: decodePlan(s.plan), hypothetical: false, events, spacecraftDeltaV: s.deltaV };
}

export const HISTORICAL: readonly HistoricalMission[] = ['messenger', 'parker', 'l1-station'].map(build).filter((x): x is HistoricalMission => x !== null);
