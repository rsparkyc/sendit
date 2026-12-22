/** The mission JSON loader (src/mission/mission-file.ts): exact units, and errors that name the file and the field. */
import { describe, expect, it } from 'vitest';
import { CAMPAIGN } from '../src/mission/campaign';
import flyby from '../src/mission/data/missions/lunar-flyby.json' with { type: 'json' };
import orbit from '../src/mission/data/missions/plane-change.json' with { type: 'json' };
import { MissionFileError, resolveMission, resolveMissions, resolveSpacecraftCatalog } from '../src/mission/mission-file';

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

it('every file in data/missions is in the campaign', async () => {
  const FS = 'node:fs'; // not a literal: the tsconfig has no Node types
  const { readdirSync } = (await import(/* @vite-ignore */ FS)) as { readdirSync(p: URL): string[] };
  const files = readdirSync(new URL('../src/mission/data/missions/', import.meta.url));
  expect(files.sort()).toEqual(CAMPAIGN.map((m) => `${m.id}.json`).sort());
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
    ['unknown key', (m) => { m.lancher = 'x'; }, /^lunar-flyby\.json: lancher: unknown field \(known here: id, title/],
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
    ['version', (m) => { m.version = 1.5; }, /^lunar-flyby\.json: version: expected a whole number/],
    ['no goals', (m) => { m.objectives = []; }, /^lunar-flyby\.json: objectives: expected a non-empty list/],
    ['placeholder without a distance', (m) => { m.briefing += ' {other}'; }, 'lunar-flyby.json: briefingDistances.other: missing'],
    ['distance without a placeholder', (m) => { m.briefing = 'Go.'; }, /^lunar-flyby\.json: briefingDistances\.pass: unknown field/],
    ['id and file name', (m) => { m.id = 'lunar-fly'; }, 'lunar-flyby.json: id: "lunar-fly" does not match the file name'],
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

  it('a mission without generated sites', () => {
    expect(problem(() => resolveMission('new.json', edited(flyby, (m) => { m.id = 'new'; })))).toBe('new.json: id: no generated launch sites for "new" in campaign-sites.ts');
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
