/**
 * Generates the Rust core's mission data from the TypeScript mission layer, so
 * the tables cannot drift from it (nothing is copied by hand):
 *   core/data/mission-data.json launch sites, ascent constants, WGS84, the
 *                               Earth rotation model, the campaign definitions
 *                               and vehicles, the leaderboard's rules.
 * The physics fields (physicsModel, fingerprint, checkpointVersion, the bodies'
 * rotation models) and core/data/world.txt (bodies, IAU rotation models,
 * ephemeris layout, force model, initial states) belong to the core since the
 * TypeScript physics was retired: they are kept as checked in, and a change to
 * them is a physics release. Checked in (the Rust embeds both with
 * include_str!); core/scripts/test.sh fails if regenerating changes them.
 *
 * DRAFT=1 (scripts/solve-campaign.sh only) also accepts missions the campaign
 * solver has not solved yet, with provisional sites, par and limits: the core
 * the solver flies them on has to know them. Never commit its output.
 *
 * JSON numbers are JavaScript's shortest round-trip form, which Rust parses
 * back to the same bits; -0 is written as "-0", and a non-finite number is
 * refused (none occurs in the data).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { it, vi } from 'vitest';
import { exactJson } from './exact-json';
import { EARTH_ROTATION } from '../../src/physics/earth-rotation';
import { J2000_BODIES } from '../../src/physics/solar-system';
import { ATMOSPHERE_HEIGHT, BISECT_MAX, NODES, PHYSICS_MODEL } from '../../src/mission/world';
import { LAUNCH_SITES, DEFAULT_ASCENT_TIME_S, DEFAULT_DOWNRANGE_DEG } from '../../src/mission/launch';
import { ASCENT_BODIES } from '../../src/mission/ascent';
import { WGS84 } from '../../src/mission/earth-orientation';
import { CAMPAIGN } from '../../src/mission/campaign';
import { VEHICLES, SOLID_VEHICLES, PARKING_BAND } from '../../src/mission/vehicles';
import { LIMITS, MAX_PARKING_ALTITUDE, DIRECT_C3_RANGE, DIRECT_ALTITUDE_RANGE, DIRECT_PARAMS, BURN_DISPERSION, BURN_ERRORS } from '../../src/mission/plan';
import { SERVER_RULES } from '../../server/leaderboard/check-engine';
import { configFromEnv } from '../../server/leaderboard/config';
import { deriveMeta } from '../../src/app/body-meta';

vi.mock('../../src/mission/campaign', async (original) =>
  (process.env.DRAFT === '1' ? (await import('../../test/helpers/solver-campaign')).solverCampaign : original()));

const FILE = new URL('../data/mission-data.json', import.meta.url).pathname;

it('generate core/data', () => {
  const old = JSON.parse(readFileSync(FILE, 'utf8')) as { physicsModel: number; fingerprint: string; checkpointVersion: string; bodies: { id: string; rotation: string | null }[] };
  if (old.physicsModel !== PHYSICS_MODEL) throw new Error(`PHYSICS_MODEL ${PHYSICS_MODEL} but core/data/mission-data.json has ${old.physicsModel}: a physics release changes the core's data first`);
  const rotationOf = new Map(old.bodies.map((b) => [b.id, b.rotation]));
  // Parent body (src/app/body-meta.ts deriveMeta, as the sandbox's sphere list uses it). deriveMeta
  // compares Math.hypot / Math.cbrt values, which only decide a comparison: the index is data here.
  const meta = deriveMeta(J2000_BODIES.map((b) => ({ id: b.id, gm: b.gm, radius: b.radius, state0: b.state })));
  const data = {
    physicsModel: PHYSICS_MODEL,
    fingerprint: old.fingerprint,
    checkpointVersion: old.checkpointVersion,
    bodies: J2000_BODIES.map((b, i) => ({
      id: b.id, parent: meta[i].parent, gm: b.gm, radius: b.radius, referenceRadius: b.referenceRadius, atmosphere: ATMOSPHERE_HEIGHT[b.id] ?? 0,
      pole: b.pole ? [b.pole[0], b.pole[1], b.pole[2]] : null, rotation: rotationOf.get(b.id) ?? null, j2: b.j2 ?? null, j2Radius: b.j2Radius ?? null,
      // A small moon on a given path (core/src/small_moons.rs), after the massive bodies.
      ...(b.onPath ? { onPath: true } : {}),
    })),
    earthRotation: { ra0: EARTH_ROTATION.ra0, ra1: EARTH_ROTATION.ra1, dec0: EARTH_ROTATION.dec0, dec1: EARTH_ROTATION.dec1, w0: EARTH_ROTATION.w0, wDot: EARTH_ROTATION.wDot, w1: EARTH_ROTATION.w1 ?? 0 },
    wgs84: { a: WGS84.a, f: WGS84.f },
    launch: { defaultAscentTimeS: DEFAULT_ASCENT_TIME_S, defaultDownrangeDeg: DEFAULT_DOWNRANGE_DEG, maxParkingAltitude: MAX_PARKING_ALTITUDE },
    sites: LAUNCH_SITES.map((s) => ({ id: s.id, name: s.name, latDeg: s.latDeg, lonDeg: s.lonDeg, heightM: s.heightM, azimuthMinDeg: s.azimuthMinDeg, azimuthMaxDeg: s.azimuthMaxDeg })),
    ascentBodies: ASCENT_BODIES,
    planLimits: { ...LIMITS, directC3Range: DIRECT_C3_RANGE, directAltitudeRange: DIRECT_ALTITUDE_RANGE, directParams: DIRECT_PARAMS },
    events: { nodes: NODES, bisectMax: BISECT_MAX },
    // Burn execution errors (plan.ts): of model 5, and of models 3 and 4, whose last class has no upper bound (null).
    burnErrors: BURN_ERRORS,
    burnDispersion: BURN_DISPERSION.map((c) => ({ maxThrust: Number.isFinite(c.maxThrust) ? c.maxThrust : null, cutoffSigmaS: c.cutoffSigmaS, pointingSigmaRad: c.pointingSigmaRad })),
    parkingBand: PARKING_BAND,
    vehicles: [...VEHICLES, ...SOLID_VEHICLES].map((v) => ({ id: v.id, stages: v.stages })),
    campaign: CAMPAIGN,
    // The leaderboard's server rules (server/leaderboard/check-engine.ts) and default step budget (config.ts).
    leaderboard: { ...SERVER_RULES, maxSteps: configFromEnv({ TABLE_NAME: "x", IP_HASH_SALT: "0123456789abcdef" }).maxSteps },
  };
  writeFileSync(FILE, exactJson(data) + '\n');
});
