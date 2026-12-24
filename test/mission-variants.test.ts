/** Variants of a mission (src/mission/mission-variants.ts, docs/mission-format.md), on a fixture the game does not ship. */
import { describe, expect, it } from 'vitest';
import { campaignMission } from '../src/mission/campaign';
import geo from '../src/mission/data/missions/geo-from-leo.json' with { type: 'json' };
import { MissionFileError, allSolverSettings, listMissions, resolveMissions } from '../src/mission/mission-file';
import variants from './fixtures/mission-variants.json' with { type: 'json' };

type Json = Record<string, any>;
const FILE = 'geo-from-leo.json';
const PROVISIONAL = { unsolved: 'provisional' } as const;
/** geo-from-leo with the fixture's variants, `edit`ed: the second one, and the whole file. */
const source = (edit: (light: Json, file: Json) => void = () => {}): Json => {
  const file: Json = { ...structuredClone(geo), variants: structuredClone(variants) };
  edit(file.variants[1], file);
  return file;
};
const load = (edit?: (light: Json, file: Json) => void) => resolveMissions([[FILE, source(edit)]], PROVISIONAL);
const light = (edit?: (light: Json, file: Json) => void) => load(edit)[1];
const settings = (edit?: (light: Json, file: Json) => void) => allSolverSettings([[FILE, source(edit)]]).get('geo-from-leo.light')!;
const problem = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(MissionFileError);
    return (e as Error).message;
  }
  throw new Error('accepted');
};

describe('a mission file with variants', () => {
  it('gives one complete mission each; the default one is the mission as it was, solved and all', () => {
    const [heavy, other] = load();
    expect(heavy).toEqual(campaignMission('geo-from-leo'));
    expect(other).toMatchObject({
      id: 'geo-from-leo.light', version: 1, title: 'Geostationary: Light satellite', briefing: 'Take a light satellite to {geo} on a Falcon 9.',
      maxDuration: 10 * 86400, spacecraft: { wetMass: 3136, dryMass: 1400, engines: [{ thrust: 440, isp: 320 }] },
      start: { altitudeM: 250e3, azimuthDeg: 90 },
    });
    // Not given: the mission's.
    expect(other.epoch).toBe(heavy.epoch);
    expect(other.briefingDistances).toEqual(heavy.briefingDistances);
    expect(other.objectives.slice(0, -2)).toEqual(heavy.objectives.slice(0, -2));
    expect(other.launchSites!.filter((s) => !s.offered)).toEqual(heavy.launchSites!.filter((s) => !s.offered));
    expect(other.rules.vehicle!.lowerStages).not.toEqual(heavy.rules.vehicle!.lowerStages);
    // Nothing about variants reaches the core's data.
    for (const m of [heavy, other]) for (const k of ['variants', 'default', 'chapter', 'view', 'notes']) expect(m).not.toHaveProperty(k);
  });

  it('is listed once, with the mission’s chapter and view, whatever the ids', () => {
    expect(listMissions([[FILE, source()]])).toEqual([{
      id: 'geo-from-leo', chapter: 'Earth orbit', surfaceView: 'earth',
      variants: [{ id: 'geo-from-leo', title: 'Heavy satellite', launcher: 'ariane-5-eca' }, { id: 'geo-from-leo.light', title: 'Light satellite', launcher: 'falcon-9' }],
    }]);
  });

  it('keeps the file’s order, with the default anywhere in it', () => {
    expect(load((_l, f) => { f.variants.reverse(); }).map((m) => m.id)).toEqual(['geo-from-leo.light', 'geo-from-leo']);
  });

  it('is refused in the game until the solver has solved the variant', () => {
    expect(problem(() => resolveMissions([[FILE, source()]]))).toBe('geo-from-leo.json, variant light: id: "geo-from-leo.light" is not solved: it has no launch sites in campaign-sites.ts; run scripts/solve-campaign.sh geo-from-leo.light');
  });
});

describe('what a variant’s fields do', () => {
  it('launch, limits, briefingDistances: field by field, in the mission’s order', () => {
    expect(settings((l) => { l.limits = { time: 'near-earth' }; }).limits).toEqual({ flightDeltaVRatio: 4500 / 3931.5, time: 'near-earth' });
    expect(light((l) => { l.launch = { window: ['2027-01-01', '2027-02-01'], launcher: 'atlas-v-401' }; }).start).toEqual({ kind: 'launch', site: 'cape-canaveral', azimuthDeg: 90, altitudeM: 200e3 });
    expect(Object.keys(light().rules)).toEqual(Object.keys(campaignMission('geo-from-leo')!.rules));
    const m = light((l) => { l.briefing = '{geo} by way of {low}'; l.briefingDistances = { low: { body: 'earth', altitude: '250 km' } }; });
    expect(m.briefingDistances).toEqual({ geo: { kind: 'radius', body: 'earth', value: 42164e3 }, low: { kind: 'altitude', body: 'earth', value: 250e3 } });
  });

  it('solver: parameter by parameter, or whole when it names a strategy', () => {
    expect(settings((l) => { l.solver = { stay: '5 days' }; }).solver).toEqual({ strategy: 'geostationary', parameters: { radius: 42164e3, stay: 5 * 86400, highApogee: { radius: 80_000_000, sites: ['baikonur'] } } });
    expect(settings((l) => { l.solver = { strategy: 'perigee-kicks', kicks: 2, kickDuration: '10 min' }; }).solver).toEqual({ strategy: 'perigee-kicks', parameters: { kicks: 2, kickDuration: 600 } });
    expect(problem(() => load((l) => { l.solver = { strategy: 'geostationary', stay: '5 days' }; }))).toBe('geo-from-leo.json, variant light: solver.radius: missing');
  });

  it('everything else whole: lists and the parts of a section too', () => {
    const escape = [{ kind: 'escape', body: 'earth', minSpeed: '1 km/s' }];
    expect(light((l) => { l.objectives = escape; }).objectives.map((o) => o.kind)).toEqual(['escape', 'max-delta-v', 'max-time']);
    expect([...settings((l) => { l.launch.notOffered = [{ sites: ['mahia'], reason: 'too far' }]; }).notOffered]).toEqual([['mahia', 'too far']]);
    expect(problem(() => load((l) => { l.spacecraft = { wetMass: '3 t' }; }))).toBe('geo-from-leo.json, variant light: spacecraft.dryMass: missing');
    expect(problem(() => load((l) => { l.limits = { flightDeltaV: { limit: '4600 m/s' } }; }))).toBe('geo-from-leo.json, variant light: limits.flightDeltaV.reference: missing');
  });

  it('null leaves an optional field out', () => {
    const s = settings((l) => { l.launch.notOffered = null; l.limits = { flightDeltaV: null }; });
    expect(s.notOffered.size).toBe(0);
    expect(s.limits.flightDeltaVRatio).toBe(1.08);
    expect(light((l, f) => { f.spheres = [{ body: 'moon', radius: '66,100 km' }]; l.spheres = null; })).not.toHaveProperty('spheres');
  });

  it('changes neither the mission nor another variant', () => {
    const file = source();
    const before = structuredClone(file);
    const [a, b] = resolveMissions([[FILE, file]], PROVISIONAL);
    expect(file).toEqual(before);
    expect(b.objectives[0]).not.toBe(a.objectives[0]);
  });
});

describe('errors name the file, the variant and the field', () => {
  const LIGHT = 'geo-from-leo.json, variant light: ';
  const cases: [string, (light: Json, file: Json) => void, string | RegExp][] = [
    ['a value', (l) => { l.launch.launcher = 'falcon-10'; }, /^geo-from-leo\.json, variant light: launch\.launcher: unknown launcher "falcon-10"/],
    ['a value inside a list', (l) => { l.spacecraft.engines[0].thrust = '440 lbf'; }, /^geo-from-leo\.json, variant light: spacecraft\.engines\[0\]\.thrust: unknown unit "lbf"/],
    ['unknown field', (l) => { l.lancher = 'x'; }, /^geo-from-leo\.json, variant light: lancher: unknown field/],
    ['unknown field of a section', (l) => { l.launch.pad = 'x'; }, /^geo-from-leo\.json, variant light: launch\.pad: unknown field/],
    ['a distance its briefing does not use', (l) => { l.briefing = 'Go.'; }, /^geo-from-leo\.json, variant light: briefingDistances\.geo: unknown field/],
    ['a required field left out', (l) => { l.epoch = null; }, `${LIGHT}epoch: missing`],
    ['nothing to leave out', (l) => { l.launch.windw = null; }, `${LIGHT}launch.windw: nothing to leave out: the mission does not have it`],
    ['no version', (l) => { delete l.version; }, `${LIGHT}version: missing (a variant has a version of its own)`],
    ['no title', (l) => { delete l.title; }, `${LIGHT}title: missing`],
    ['the default’s title', (l) => { l.title = 'Heavy satellite'; }, `${LIGHT}title: another variant is also called "Heavy satellite"`],
    ['order', (l) => { l.order = 25; }, `${LIGHT}order: belongs to the mission: a variant cannot change it`],
    ['chapter', (l) => { l.chapter = 'The Moon'; }, `${LIGHT}chapter: belongs to the mission: a variant cannot change it`],
    ['no id', (l) => { delete l.id; }, 'geo-from-leo.json: variants[1].id: missing (or "default": true for the mission as the file gives it)'],
    ['an id with a dot', (l) => { l.id = 'a.b'; }, /^geo-from-leo\.json: variants\[1\]\.id: expected lower-case letters, digits and single hyphens, at most 64 .* got "a\.b"$/],
    ['an id too long', (l) => { l.id = 'x'.repeat(52); }, /^geo-from-leo\.json: variants\[1\]\.id: expected/],
    ['one id twice', (l, f) => { f.variants.push({ ...l, title: 'Again' }); }, 'geo-from-leo.json: variants[2].id: duplicate variant id "light"'],
    ['no default', (_l, f) => { f.variants.shift(); }, 'geo-from-leo.json: variants: expected exactly one variant with "default": true, got 0'],
    ['two defaults', (_l, f) => { f.variants[1] = { default: true, title: 'Other' }; }, 'geo-from-leo.json: variants: expected exactly one variant with "default": true, got 2'],
    ['a default that changes the mission', (_l, f) => { f.variants[0].version = 6; }, 'geo-from-leo.json: variants[0].version: the default variant is the mission as the file gives it, so it takes only a title and notes'],
    ['an empty list', (_l, f) => { f.variants = []; }, /^geo-from-leo\.json: variants: expected a non-empty list/],
    ['a name instead of a variant', (_l, f) => { f.variants[1] = 'light'; }, 'geo-from-leo.json: variants[1]: expected an object, got "light"'],
    ['a mistake in the mission itself', (_l, f) => { f.epoch = 'soon'; }, /^geo-from-leo\.json: epoch: expected a UTC date/],
    ['an unknown chapter', (_l, f) => { f.chapter = 'Mars'; }, 'geo-from-leo.json: chapter: unknown chapter "Mars" (known: Earth orbit, The Moon, Interplanetary)'],
    ['an unknown view', (_l, f) => { f.view = { frame: 'surface', body: 'terra' }; }, /^geo-from-leo\.json: view\.body: unknown body "terra"/],
  ];
  it.each(cases)('%s', (_name, edit, expected) => {
    const message = problem(() => load(edit));
    if (typeof expected === 'string') expect(message).toBe(expected);
    else expect(message).toMatch(expected);
  });
});

describe('the generators', () => {
  it('gen-mission-index.mjs --ids names variants as the loader does', async () => {
    const [FS, OS, CP] = ['node:fs', 'node:os', 'node:child_process']; // not literals: the tsconfig has no Node types
    const { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } = (await import(/* @vite-ignore */ FS)) as Record<string, (...a: any[]) => any>;
    const { tmpdir } = (await import(/* @vite-ignore */ OS)) as { tmpdir(): string };
    const { execFileSync } = (await import(/* @vite-ignore */ CP)) as { execFileSync(c: string, a: string[], o: object): string };
    const dir = mkdtempSync(`${tmpdir()}/sendit-variants-`);
    try {
      mkdirSync(`${dir}/scripts`);
      mkdirSync(`${dir}/src/mission/data/missions`, { recursive: true });
      cpSync(new URL('../scripts/gen-mission-index.mjs', import.meta.url), `${dir}/scripts/gen-mission-index.mjs`);
      writeFileSync(`${dir}/src/mission/data/missions/${FILE}`, JSON.stringify(source()));
      const ids = execFileSync('node', [`${dir}/scripts/gen-mission-index.mjs`, '--ids'], { encoding: 'utf8' });
      expect(ids.trim().split('\n')).toEqual(load().map((m) => m.id));
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
