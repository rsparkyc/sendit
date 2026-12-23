/** The mission JSON loader (src/mission/mission-file.ts, mission-solver.ts): exact units, and errors that name the file and the field. */
import { describe, expect, it } from 'vitest';
import missionData from '../core/data/mission-data.json' with { type: 'json' };
import { CAMPAIGN } from '../src/mission/campaign';
import { CAMPAIGN_SITES } from '../src/mission/campaign-sites';
import chain from '../src/mission/data/missions/jupiter-saturn.json' with { type: 'json' };
import flyby from '../src/mission/data/missions/lunar-flyby.json' with { type: 'json' };
import marsOrbit from '../src/mission/data/missions/mars-orbit.json' with { type: 'json' };
import orbit from '../src/mission/data/missions/plane-change.json' with { type: 'json' };
import { MissionFileError, resolveMission, resolveMissions, resolveSpacecraftCatalog, solverSettings } from '../src/mission/mission-file';
import { MISSION_FILES } from '../src/mission/mission-index';

type Json = Record<string, any>;
const FLYBY = 'lunar-flyby.json';
const ORBIT = 'plane-change.json';
const edited = (raw: unknown, edit: (m: Json) => void): Json => {
  const m = structuredClone(raw) as Json;
  edit(m);
  return m;
};
const load = (edit: (m: Json) => void) => resolveMission(FLYBY, edited(flyby, edit));
const problem = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(MissionFileError);
    return (e as Error).message;
  }
  throw new Error('accepted');
};

describe('the generated files match the mission files', () => {
  it('mission-index.ts has every file, in play order (else run node scripts/gen-mission-index.mjs)', async () => {
    const FS = 'node:fs'; // not a literal: the tsconfig has no Node types
    const { readdirSync, readFileSync } = (await import(/* @vite-ignore */ FS)) as { readdirSync(p: URL): string[]; readFileSync(p: URL, e: 'utf8'): string };
    const dir = new URL('../src/mission/data/missions/', import.meta.url);
    const files = readdirSync(dir).map((f) => [f, JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as Json] as const);
    expect(MISSION_FILES).toEqual(files.sort((a, b) => a[1].order - b[1].order));
  });

  it('campaign-sites.ts has every mission and no others', () => {
    expect(Object.keys(CAMPAIGN_SITES)).toEqual(CAMPAIGN.map((m) => m.id));
  });

  it('nothing about the solver reaches the missions or the core data', () => {
    const fields = new Set([...CAMPAIGN, ...missionData.campaign].flatMap((m) => [...Object.keys(m), ...Object.keys(m.rules)]));
    for (const f of ['solver', 'limits', 'order', 'chapter', 'view', 'variants', 'notOffered', 'notes']) expect(fields).not.toContain(f);
  });
});

describe('values', () => {
  const duration = (d: string) => load((m) => { m.maxDuration = d; }).maxDuration;
  const wet = (w: string) => load((m) => { m.spacecraft = { wetMass: w, dryMass: '1 kg', engines: [{ thrust: '440 N', isp: '320 s' }] }; }).spacecraft.wetMass;

  it('converts units to the double written in SI', () => {
    // 4.1 * 1000 and 1.001 * 1000 are not 4100 and 1001 in floating point.
    expect(wet('4.1 t')).toBe(4100);
    expect(wet('1.001 t')).toBe(1001);
    expect(wet('3136.5 kg')).toBe(3136.5);
    expect(wet('1,234,567 kg')).toBe(1234567);
    expect([duration('90 min'), duration('1.5 days'), duration('1 year'), duration('36 h'), duration('10 s')]).toEqual([5400, 129600, 365.25 * 86400, 129600, 10]);
  });

  it('reads dates as TDB seconds from J2000', () => {
    expect(load(() => {}).epoch).toBe((Date.UTC(2027, 0, 10, 12) - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184);
    const m = load((x) => { x.epoch = '2027-02-01'; });
    expect(m.epoch).toBe((Date.UTC(2027, 1, 1) - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184);
  });

  it('accepts an inline spacecraft and gives each mission its own copy of a catalog one', () => {
    expect(load((m) => { m.spacecraft = { wetMass: '3,136 kg', dryMass: '1.4 t', engines: [{ thrust: '440 N', isp: '320 s' }] }; }).spacecraft).toEqual({ wetMass: 3136, dryMass: 1400, engines: [{ thrust: 440, isp: 320 }] });
    expect(load(() => {}).spacecraft).not.toBe(load(() => {}).spacecraft);
  });

  it('weighs delta-v and time as the file says, equally if it does not', () => {
    const { deltaVRef, timeRef } = load(() => {}).scoring;
    expect(load(() => {}).scoring).toEqual({ deltaVRef, deltaVWeight: 1, timeRef, timeWeight: 1 });
    expect(load((m) => { m.scoring = { deltaVWeight: 1, timeWeight: 0 }; }).scoring).toEqual({ deltaVRef, deltaVWeight: 1, timeRef, timeWeight: 0 });
  });

  it('reads every kind of goal, and puts the generated limits after them', () => {
    const goals = [
      { kind: 'visit', body: 'moon', within: '5,000 km' },
      { kind: 'return', body: 'earth', maxAltitude: '100 km' },
      { kind: 'escape', body: 'sun', minSpeed: '7.5 km/s' },
      { kind: 'sequence', steps: [{ kind: 'flyby', body: 'moon' }, { kind: 'reentry', body: 'earth' }] },
      { kind: 'orbit', body: 'moon', periapsis: { radius: ['1,800 km', '1,900 km'] }, apoapsis: { radius: ['1,800 km', '2,000 km'] }, revolutions: 2 },
    ];
    const { objectives } = load((m) => { m.objectives = goals; });
    expect(objectives.slice(0, -2)).toEqual([
      { kind: 'visit', body: 'moon', within: 5e6 },
      { kind: 'return', body: 'earth', maxAltitude: 1e5 },
      { kind: 'escape', body: 'sun', minSpeed: 7500 },
      { kind: 'sequence', steps: [{ kind: 'flyby', body: 'moon' }, { kind: 'reentry', body: 'earth' }] },
      { kind: 'orbit', body: 'moon', periapsis: [1.8e6, 1.9e6], apoapsis: [1.8e6, 2e6], revolutions: 2 },
    ]);
    expect(objectives.slice(-2).map((o) => o.kind)).toEqual(['max-delta-v', 'max-time']);
  });
});

describe('errors name the file and the field', () => {
  const cases: [string, (m: Json) => void, string | RegExp][] = [
    ['unknown key', (m) => { m.lancher = 'x'; }, /^lunar-flyby\.json: lancher: unknown field \(known here: id, order, chapter, title/],
    ['unknown nested key', (m) => { m.launch.launchPad = 'x'; }, /^lunar-flyby\.json: launch\.launchPad: unknown field/],
    ['unknown key of a goal', (m) => { m.objectives[0].altitude = '1 km'; }, /^lunar-flyby\.json: objectives\[0\]\.altitude: unknown field/],
    ['missing field', (m) => { delete m.title; }, 'lunar-flyby.json: title: missing'],
    ['missing nested field', (m) => { delete m.launch.launcher; }, 'lunar-flyby.json: launch.launcher: missing'],
    ['missing field of a goal', (m) => { delete m.objectives[0].body; }, 'lunar-flyby.json: objectives[0].body: missing'],
    ['missing kind', (m) => { delete m.objectives[0].kind; }, 'lunar-flyby.json: objectives[0].kind: missing'],
    ['unknown launcher', (m) => { m.launch.launcher = 'falcon-10'; }, /^lunar-flyby\.json: launch\.launcher: unknown launcher "falcon-10" \(known: falcon-9, /],
    ['unknown spacecraft', (m) => { m.spacecraft = 'lunar-prob'; }, /^lunar-flyby\.json: spacecraft: unknown spacecraft "lunar-prob" \(known: .*lunar-probe/],
    ['unknown body', (m) => { m.objectives[0].body = 'luna'; }, /^lunar-flyby\.json: objectives\[0\]\.body: unknown body "luna" \(known: sun, /],
    ['unknown body in the briefing', (m) => { m.briefingDistances.pass.body = 'luna'; }, /^lunar-flyby\.json: briefingDistances\.pass\.body: unknown body/],
    ['unknown site', (m) => { m.launch.parSite = 'cape'; }, /^lunar-flyby\.json: launch\.parSite: unknown launch site "cape" \(known: cape-canaveral, /],
    ['hand-written sites', (m) => { m.launch.sites = ['kourou']; }, /^lunar-flyby\.json: launch\.sites: expected "offered"/],
    ['unknown goal', (m) => { m.objectives[0].kind = 'land'; }, /^lunar-flyby\.json: objectives\[0\]\.kind: unknown objective "land"/],
    ['hand-written limit', (m) => { m.objectives.push({ kind: 'max-delta-v', max: 1 }); }, /^lunar-flyby\.json: objectives\[1\]\.kind: "max-delta-v" is generated/],
    ['unknown unit', (m) => { m.launch.altitude = '200 miles'; }, /^lunar-flyby\.json: launch\.altitude: unknown unit "miles": expected a distance .*units: m, km/],
    ['unit of another dimension', (m) => { m.maxDuration = '7 km'; }, /^lunar-flyby\.json: maxDuration: unknown unit "km": expected a duration/],
    ['inherited property as a unit', (m) => { m.maxDuration = '7 toString'; }, /^lunar-flyby\.json: maxDuration: unknown unit "toString"/],
    ['number without a unit', (m) => { m.launch.altitude = 200000; }, /^lunar-flyby\.json: launch\.altitude: expected a distance .*got 200000$/],
    ['misplaced thousands comma', (m) => { m.launch.altitude = '2,00 km'; }, /^lunar-flyby\.json: launch\.altitude: expected a distance/],
    ['too many digits', (m) => { m.launch.altitude = '200.0000000000000001 km'; }, /^lunar-flyby\.json: launch\.altitude: .*too many digits/],
    ['bad date', (m) => { m.epoch = '10 Jan 2027'; }, /^lunar-flyby\.json: epoch: expected a UTC date/],
    ['impossible date', (m) => { m.launch.window[1] = '2027-02-30'; }, 'lunar-flyby.json: launch.window[1]: no such date: "2027-02-30"'],
    ['date before 2017', (m) => { m.epoch = '1974-02-05'; }, /^lunar-flyby\.json: epoch: dates before 2017/],
    ['epoch outside the window', (m) => { m.epoch = '2028-01-01'; }, 'lunar-flyby.json: epoch: outside launch.window'],
    ['window backwards', (m) => { m.launch.window.reverse(); }, /^lunar-flyby\.json: launch\.window: the first value must be below the second/],
    ['altitudes backwards', (m) => { m.objectives[0].maxAltitude = '50 km'; }, 'lunar-flyby.json: objectives[0].maxAltitude: must be above minAltitude'],
    ['parking orbit too high', (m) => { m.launch.altitude = '2,000 km'; }, 'lunar-flyby.json: launch.altitude: outside the parking band, 180-1000 km'],
    ['no propellant', (m) => { m.spacecraft = { wetMass: '1 t', dryMass: '1 t', engines: [{ thrust: '1 N', isp: '300 s' }] }; }, 'lunar-flyby.json: spacecraft.dryMass: must be below wetMass'],
    ['bad engine', (m) => { m.spacecraft = { wetMass: '2 t', dryMass: '1 t', engines: [{ thrust: '1 lbf', isp: '300 s' }] }; }, /^lunar-flyby\.json: spacecraft\.engines\[0\]\.thrust: unknown unit "lbf"/],
    ['one weight', (m) => { m.scoring = { deltaVWeight: 1 }; }, 'lunar-flyby.json: scoring.timeWeight: missing'],
    ['negative weight', (m) => { m.scoring = { deltaVWeight: 1, timeWeight: -1 }; }, 'lunar-flyby.json: scoring.timeWeight: expected a number of at least 0, got -1'],
    ['nothing scored', (m) => { m.scoring = { deltaVWeight: 0, timeWeight: 0 }; }, 'lunar-flyby.json: scoring: one of the weights must be above zero'],
    ['version', (m) => { m.version = 1.5; }, /^lunar-flyby\.json: version: expected a whole number/],
    ['no goals', (m) => { m.objectives = []; }, /^lunar-flyby\.json: objectives: expected a non-empty list/],
    ['placeholder without a distance', (m) => { m.briefing += ' {other}'; }, 'lunar-flyby.json: briefingDistances.other: missing'],
    ['distance without a placeholder', (m) => { m.briefing = 'Go.'; }, /^lunar-flyby\.json: briefingDistances\.pass: unknown field/],
    ['id and file name', (m) => { m.id = 'lunar-fly'; }, 'lunar-flyby.json: id: "lunar-fly" does not match the file name'],
    ['order', (m) => { m.order = 'first'; }, /^lunar-flyby\.json: order: expected a whole number of at least 1, got "first"/],
    ['no order', (m) => { delete m.order; }, 'lunar-flyby.json: order: missing'],
    ['no solver', (m) => { delete m.solver; }, 'lunar-flyby.json: solver: missing'],
    ['solver that is not an object', (m) => { m.solver = 'lunar-flyby'; }, 'lunar-flyby.json: solver: expected an object, got "lunar-flyby"'],
    ['no strategy', (m) => { delete m.solver.strategy; }, 'lunar-flyby.json: solver.strategy: missing'],
    ['unknown strategy', (m) => { m.solver.strategy = 'lunar'; }, /^lunar-flyby\.json: solver\.strategy: unknown solver strategy "lunar" \(known: plane-change, geostationary, /],
    ['missing solver parameter', (m) => { delete m.solver.passAltitude; }, 'lunar-flyby.json: solver.passAltitude: missing'],
    ['parameter of another strategy', (m) => { m.solver.kicks = 2; }, /^lunar-flyby\.json: solver\.kicks: unknown field \(known here: strategy, injectionDeltaV, passAltitude\)/],
    ['solver parameter with the wrong unit', (m) => { m.solver.passAltitude = '3000 m/s'; }, /^lunar-flyby\.json: solver\.passAltitude: unknown unit "m\/s"/],
    ['no limits', (m) => { delete m.limits; }, 'lunar-flyby.json: limits: missing'],
    ['unknown time limit rule', (m) => { m.limits.time = '7 days'; }, 'lunar-flyby.json: limits.time: unknown time limit rule "7 days" (known: near-earth, interplanetary, max-duration)'],
    ['delta-v limit below its reference', (m) => { m.limits.flightDeltaV.limit = '3000 m/s'; }, 'lunar-flyby.json: limits.flightDeltaV.limit: must not be below reference'],
    ['unknown site not offered', (m) => { m.launch.notOffered = [{ sites: ['cape'], reason: 'x' }]; }, /^lunar-flyby\.json: launch\.notOffered\[0\]\.sites\[0\]: unknown launch site "cape"/],
    ['site not offered without a reason', (m) => { m.launch.notOffered = [{ sites: ['kourou'] }]; }, 'lunar-flyby.json: launch.notOffered[0].reason: missing'],
    ['site not offered twice', (m) => { m.launch.notOffered = [{ sites: ['kourou', 'kourou'], reason: 'x' }]; }, 'lunar-flyby.json: launch.notOffered[0].sites[1]: "kourou" is listed twice'],
  ];
  it.each(cases)('%s', (_name, edit, expected) => {
    const message = problem(() => load(edit));
    if (typeof expected === 'string') expect(message).toBe(expected);
    else expect(message).toMatch(expected);
  });

  it('an orbit band needs exactly one of altitude and radius', () => {
    expect(problem(() => resolveMission(ORBIT, edited(orbit, (m) => { m.objectives[0].periapsis.radius = ['1 km', '2 km']; })))).toBe('plane-change.json: objectives[0].periapsis: give either altitude or radius');
  });

  it('a par site the mission is not offered from', () => {
    expect(problem(() => resolveMission(ORBIT, edited(orbit, (m) => { m.launch.parSite = 'kourou'; })))).toBe('plane-change.json: launch.parSite: "kourou" is not offered for this mission');
  });

  it.each(['new_mission', 'New', 'new.comsat', 'sandbox', 'historical-x', 'x'.repeat(65)])('an id that would not work everywhere: %s', (id) => {
    expect(problem(() => resolveMission(`${id}.json`, edited(flyby, (m) => { m.id = id; })))).toMatch(/: id: expected at most 64 lower-case letters, digits and single hyphens/);
  });

  it('parameters of the other strategies', () => {
    const load = (raw: { id: string }, edit: (solver: Json) => void) => problem(() => resolveMission(`${raw.id}.json`, edited(raw, (m) => edit(m.solver))));
    expect(load(marsOrbit, (s) => { s.captureOrbit.eccentricity = 1; })).toBe('mars-orbit.json: solver.captureOrbit.eccentricity: must be below 1');
    expect(load(marsOrbit, (s) => { s.porkchop.departures.reverse(); })).toMatch(/^mars-orbit\.json: solver\.porkchop\.departures: the first value must be below the second/);
    expect(load(marsOrbit, (s) => { s.porkchop.departureSteps = 0; })).toMatch(/^mars-orbit\.json: solver\.porkchop\.departureSteps: expected a whole number/);
    expect(load(chain, (s) => { s.bodies = ['earth', 'saturn']; })).toMatch(/^jupiter-saturn\.json: solver\.bodies: expected \["earth", <flyby body>, <target>\]/);
    expect(load(chain, (s) => { s.windows.pop(); })).toBe('jupiter-saturn.json: solver.windows: expected one [earliest, latest] for each of the 3 bodies, got 2');
  });

  it('two missions with one order, or out of order', () => {
    const at = (order: number) => edited(orbit, (m) => { m.order = order; });
    expect(problem(() => resolveMissions([[FLYBY, flyby], [ORBIT, at(flyby.order)]]))).toBe(`plane-change.json: order: ${flyby.order} is also the order of lunar-flyby.json`);
    expect(problem(() => resolveMissions([[FLYBY, flyby], [ORBIT, orbit]]))).toBe(`plane-change.json: order: ${orbit.order} comes before lunar-flyby.json (${flyby.order}): run node scripts/gen-mission-index.mjs`);
  });

  it('something other than an object', () => {
    expect(problem(() => resolveMission(FLYBY, []))).toBe('lunar-flyby.json: expected an object, got []');
  });

  it('duplicate ids', () => {
    expect(problem(() => resolveMissions([[FLYBY, flyby], ['copy.json', flyby]]))).toBe('copy.json: id: duplicate mission id "lunar-flyby", also in lunar-flyby.json');
    const craft = { id: 'a', wetMass: '2 t', dryMass: '1 t', engines: [{ thrust: '1 kN', isp: '300 s' }] };
    expect(problem(() => resolveSpacecraftCatalog('spacecraft.json', { spacecraft: [craft, craft] }))).toBe('spacecraft.json: spacecraft[1].id: duplicate spacecraft id "a"');
  });
});

describe('a mission the solver has not solved', () => {
  const unsolved = edited(flyby, (m) => {
    m.id = 'new';
    m.launch.notOffered = [{ sites: ['cape-canaveral', 'mahia'], reason: 'too far' }];
  });

  it('is refused, with the command that solves it', () => {
    expect(problem(() => resolveMission('new.json', unsolved))).toBe('new.json: id: "new" is not solved: it has no launch sites in campaign-sites.ts; run scripts/solve-campaign.sh new');
    expect(problem(() => resolveMissions([['new.json', unsolved]]))).toMatch(/is not solved/);
  });

  it('is refused when its sites are no longer those it was solved for', () => {
    expect(problem(() => load((m) => { m.launch.notOffered = [{ sites: ['mahia'], reason: 'too far' }]; }))).toBe('lunar-flyby.json: launch.notOffered: the launch sites in campaign-sites.ts are not the ones this file offers; run scripts/solve-campaign.sh lunar-flyby');
    expect(problem(() => resolveMission(ORBIT, edited(orbit, (m) => { m.launch.notOffered[0].reason = 'changed'; })))).toMatch(/^plane-change\.json: launch\.notOffered: .*; run scripts\/solve-campaign\.sh plane-change$/);
  });

  it('loads for the solver, from the sites it is to be offered from and with limits that refuse nothing', () => {
    const [m] = resolveMissions([['new.json', unsolved]], { unsolved: 'provisional' });
    expect(m.rules.sites).toEqual(['vandenberg', 'kourou', 'baikonur', 'tanegashima', 'equator']);
    expect(m.start).toMatchObject({ kind: 'launch', site: 'vandenberg' });
    expect(m.launchSites).toContainEqual({ site: 'mahia', offered: false, reason: 'too far' });
    expect(m.objectives.slice(-2)).toEqual([{ kind: 'max-delta-v', max: 99999 }, { kind: 'max-time', max: m.maxDuration }]);
  });

  it('does not change a solved mission', () => {
    expect(resolveMissions(MISSION_FILES, { unsolved: 'provisional' })).toEqual(CAMPAIGN);
  });
});

describe('solver settings', () => {
  it('are read in SI units', () => {
    expect(solverSettings(FLYBY, flyby)).toEqual({
      order: 40,
      solver: { strategy: 'lunar-flyby', parameters: { injectionDeltaV: 3130, passAltitude: 3e6 } },
      limits: { flightDeltaVRatio: 3500 / 3167.2, time: 'max-duration' },
      notOffered: new Map(),
    });
    const s = solverSettings(ORBIT, orbit);
    expect(s.limits).toEqual({ flightDeltaVRatio: 1.08, time: 'near-earth' });
    expect([...s.notOffered.keys()]).toEqual(['vandenberg', 'kourou', 'baikonur', 'tanegashima', 'mahia', 'equator']);
  });
});
