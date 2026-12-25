/**
 * How a mission's references are made: the parts of a mission file (data/missions/<id>.json) that only the
 * campaign solver reads. `solver` names a strategy and its parameters, `limits` the rules that turn each
 * site's reference into its limits, and `launch.notOffered` the sites left out. The loader (mission-file.ts)
 * checks them with the rest of the file; they are not part of the resolved mission, so nothing here reaches
 * the game's missions or core/data/mission-data.json. The strategies themselves are in
 * test/helpers/campaign-solvers.ts; the parameters are described in docs/mission-format.md.
 */
import { LAUNCH_SITES } from './launch';
import type { Field } from './mission-field';
import type { SiteOption } from './objectives';

const span = (f: Field): [number, number] => f.range((x) => x.date());

/** Departure dates by flight times, the grid searched for the cheapest transfer. */
function porkchop(f: Field) {
  f.object(['departures', 'departureSteps', 'flightTimes', 'flightTimeSteps']);
  return {
    departures: span(f.get('departures')),
    departureSteps: f.get('departureSteps').count(),
    flightTimes: f.get('flightTimes').range((x) => x.positive('duration')),
    flightTimeSteps: f.get('flightTimeSteps').count(),
  };
}

/** The bodies of a flyby chain, Earth first: exactly one flyby, then the target. */
function chainBodies(f: Field): [string, string, string] {
  const bodies = f.list().map((x) => x.body());
  if (bodies.length !== 3 || bodies[0] !== 'earth') f.fail(`expected ["earth", <flyby body>, <target>], got ${JSON.stringify(f.value)}`);
  return bodies as [string, string, string];
}

/** Each strategy's parameters, in SI units. A key here needs a strategy of the same name in campaign-solvers.ts. */
const STRATEGIES = {
  'plane-change': (f: Field) => {
    f.object(['strategy', 'parkingAltitude', 'altitude', 'inclination']);
    return { parkingAltitude: f.get('parkingAltitude').positive('distance'), altitude: f.get('altitude').positive('distance'), inclinationDeg: f.get('inclination').quantity('angle') };
  },
  geostationary: (f: Field) => {
    f.object(['strategy', 'radius', 'stay'], ['highApogee']);
    const high = f.has('highApogee') ? f.get('highApogee').object(['radius', 'sites']) : null;
    return {
      radius: f.get('radius').positive('distance'), stay: f.get('stay').positive('duration'),
      ...(high && { highApogee: { radius: high.get('radius').positive('distance'), sites: high.get('sites').list().map((x) => x.oneOf('launch site', LAUNCH_SITES.map((s) => s.id))) } }),
    };
  },
  'geostationary-passes': (f: Field) => {
    f.object(['strategy', 'radius', 'longestBurn', 'stay']);
    return { radius: f.get('radius').positive('distance'), longestBurn: f.get('longestBurn').positive('duration'), stay: f.get('stay').positive('duration') };
  },
  'perigee-kicks': (f: Field) => {
    f.object(['strategy', 'kicks', 'kickDuration']);
    return { kicks: f.get('kicks').count(), kickDuration: f.get('kickDuration').positive('duration') };
  },
  'lunar-flyby': (f: Field) => {
    f.object(['strategy', 'injectionDeltaV', 'passAltitude']);
    return { injectionDeltaV: f.get('injectionDeltaV').positive('speed'), passAltitude: f.get('passAltitude').positive('distance') };
  },
  'lunar-free-return': (f: Field) => {
    f.object(['strategy', 'injectionDeltaV', 'passAltitude', 'passBand', 'returnAltitude', 'maxReentrySpeed']);
    return {
      injectionDeltaV: f.get('injectionDeltaV').positive('speed'),
      passAltitude: f.get('passAltitude').positive('distance'),
      passBand: f.get('passBand').range((x) => x.quantity('distance')),
      returnAltitude: f.get('returnAltitude').positive('distance'),
      maxReentrySpeed: f.get('maxReentrySpeed').positive('speed'),
    };
  },
  'lunar-orbit': (f: Field) => {
    f.object(['strategy', 'injectionDeltaV', 'passAltitude', 'apoapsis']);
    return { injectionDeltaV: f.get('injectionDeltaV').positive('speed'), passAltitude: f.get('passAltitude').positive('distance'), apoapsis: f.get('apoapsis').positive('distance') };
  },
  'planetary-flyby': (f: Field) => {
    f.object(['strategy', 'body', 'porkchop', 'passAltitude']);
    return { body: f.get('body').body(), porkchop: porkchop(f.get('porkchop')), passAltitude: f.get('passAltitude').positive('distance') };
  },
  'planetary-orbit': (f: Field) => {
    f.object(['strategy', 'body', 'porkchop', 'captureOrbit', 'departureAim', 'correction', 'apoapsis', 'stay']);
    const orbit = f.get('captureOrbit').object(['altitude', 'eccentricity']);
    const eccentricity = orbit.get('eccentricity').ratio();
    if (eccentricity >= 1) orbit.get('eccentricity').fail('must be below 1');
    const correction = f.get('correction').object(['before', 'altitude']);
    return {
      body: f.get('body').body(),
      porkchop: porkchop(f.get('porkchop')),
      captureOrbit: { altitude: orbit.get('altitude').positive('distance'), eccentricity },
      departureAim: f.get('departureAim').positive('distance'),
      correction: { before: correction.get('before').positive('duration'), altitude: correction.get('altitude').positive('distance') },
      apoapsis: f.get('apoapsis').positive('distance'),
      stay: f.get('stay').positive('duration'),
    };
  },
  'flyby-to-escape': (f: Field) => {
    f.object(['strategy', 'body', 'porkchop', 'minPassAltitude', 'coast']);
    return { body: f.get('body').body(), porkchop: porkchop(f.get('porkchop')), minPassAltitude: f.get('minPassAltitude').positive('distance'), coast: f.get('coast').positive('duration') };
  },
  'flyby-chain': (f: Field) => {
    f.object(['strategy', 'bodies', 'windows', 'samples', 'correction']);
    const bodies = chainBodies(f.get('bodies'));
    const windows = f.get('windows').list().map(span);
    if (windows.length !== bodies.length) f.get('windows').fail(`expected one [earliest, latest] for each of the ${bodies.length} bodies, got ${windows.length}`);
    const correction = f.get('correction').object(['after', 'altitude']);
    return { bodies, windows, samples: f.get('samples').count(), correction: { after: correction.get('after').positive('duration'), altitude: correction.get('altitude').positive('distance') } };
  },
  'flyby-chain-near-dates': (f: Field) => {
    f.object(['strategy', 'bodies', 'dates', 'dateRange', 'parkingAltitude', 'passAltitude', 'trimAfter']);
    const bodies = chainBodies(f.get('bodies'));
    const dates = f.get('dates').list().map((x) => x.date());
    if (dates.length !== bodies.length) f.get('dates').fail(`expected a date for each of the ${bodies.length} bodies, got ${dates.length}`);
    if (dates.some((t, i) => i > 0 && t <= dates[i - 1])) f.get('dates').fail('each date must be after the one before');
    return {
      bodies, dates,
      dateRange: f.get('dateRange').positive('duration'),
      parkingAltitude: f.get('parkingAltitude').positive('distance'),
      passAltitude: f.get('passAltitude').positive('distance'),
      trimAfter: f.get('trimAfter').positive('duration'),
    };
  },
} satisfies Record<string, (f: Field) => object>;

export type StrategyName = keyof typeof STRATEGIES;
/** The parameters of strategy K. */
export type StrategyParameters<K extends StrategyName> = ReturnType<(typeof STRATEGIES)[K]>;
export type SolverSpec = { [K in StrategyName]: { strategy: K; parameters: StrategyParameters<K> } }[StrategyName];

function solverSpec(f: Field): SolverSpec {
  f.object(['strategy'], Object.keys((f.value ?? {}) as object));
  const strategy = f.get('strategy').oneOf('solver strategy', Object.keys(STRATEGIES) as StrategyName[]);
  return { strategy, parameters: STRATEGIES[strategy](f) } as SolverSpec;
}

/** How a site's time limit follows from its reference's time (the arithmetic is in scripts/gen-campaign-sites.py). */
export const TIME_RULES = ['near-earth', 'interplanetary', 'max-duration'] as const;
export type TimeRule = (typeof TIME_RULES)[number];

/** Limit over reference for the flight's delta-v (after the ascent), unless the file gives its own. */
export const FLIGHT_DELTA_V_RATIO = 1.08;

export interface SolverSettings {
  /** Play order: missions are listed by it, lowest first. */
  readonly order: number;
  readonly solver: SolverSpec;
  readonly limits: { readonly flightDeltaVRatio: number; readonly time: TimeRule };
  /** Reason per launch site the mission is not offered from. */
  readonly notOffered: ReadonlyMap<string, string>;
}

/** The solver's part of a mission file whose top-level and `launch` keys have been checked. */
export function readSolverSettings(root: Field): SolverSettings {
  const launch = root.get('launch');
  const notOffered = new Map<string, string>();
  if (launch.has('notOffered')) {
    for (const f of launch.get('notOffered').list()) {
      const reason = f.object(['sites', 'reason']).get('reason').text();
      for (const s of f.get('sites').list()) {
        const site = s.oneOf('launch site', LAUNCH_SITES.map((x) => x.id));
        if (notOffered.has(site)) s.fail(`"${site}" is listed twice`);
        notOffered.set(site, reason);
      }
    }
    if (notOffered.size === LAUNCH_SITES.length) launch.get('notOffered').fail('leaves no launch site');
  }
  const limits = root.get('limits').object(['time'], ['flightDeltaV']);
  let flightDeltaVRatio = FLIGHT_DELTA_V_RATIO;
  if (limits.has('flightDeltaV')) {
    const f = limits.get('flightDeltaV').object(['limit', 'reference']);
    flightDeltaVRatio = f.get('limit').positive('speed') / f.get('reference').positive('speed');
    if (flightDeltaVRatio < 1) f.get('limit').fail('must not be below reference');
  }
  return { order: root.get('order').count(), solver: solverSpec(root.get('solver')), limits: { flightDeltaVRatio, time: limits.get('time').oneOf('time limit rule', TIME_RULES) }, notOffered };
}

/**
 * Stand-in rows for a mission the solver has not solved yet: every site it is to be offered from, with limits
 * that refuse nothing. Only the solver's tools load missions with these (mission-file.ts LoadOptions).
 */
export function provisionalRows(notOffered: ReadonlyMap<string, string>, maxDuration: number): SiteOption[] {
  return LAUNCH_SITES.map(({ id: site }) => {
    const reason = notOffered.get(site);
    return reason === undefined ? { site, offered: true, deltaV: 99999, ascentDeltaV: 0, time: maxDuration, maxDeltaV: 99999, maxTime: maxDuration } : { site, offered: false, reason };
  });
}

/** Whether generated rows cover every launch site, offered or not as the mission file says. */
export function rowsMatch(rows: readonly SiteOption[], notOffered: ReadonlyMap<string, string>): boolean {
  return rows.length === LAUNCH_SITES.length && LAUNCH_SITES.every(({ id }) => {
    const row = rows.find((r) => r.site === id);
    return row !== undefined && (row.offered ? !notOffered.has(id) : row.reason === notOffered.get(id));
  });
}
