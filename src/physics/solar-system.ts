/**
 * Solar-system bodies: the checked-in data (src/data/solar-system-j2000.json) and its constants.
 *
 * The body list is data-driven (src/data/solar-system-j2000.json,
 * produced by scripts/fetch-horizons.py).
 *
 * BODIES (J2000_BODIES): Sun, Mercury, Venus, Earth, Moon, the Mars system
 * barycenter, the planets Jupiter, Saturn, Uranus, Neptune and Pluto THEMSELVES
 * (not their system barycenters), then 18 major moons, each with `parent`
 * (the Moon's parent is Earth). Indices 0..10 keep the ids of the older
 * 11-body set. A planet's GM is the system GM minus its modeled moons and
 * minus any moon OUTSIDE the innermost modeled moon's orbit (an exterior mass
 * lumped into the planet adds a central pull the real system does not have:
 * Pluto's small moons made Charon drift 39.5 km/yr); the generator then shifts
 * the modeled bodies so their center of mass is the system barycenter
 * (Saturn 173 m, Pluto 92 m). Unmodeled moons inside the orbits stay lumped in.
 *
 * MOON SELECTION. Required: Io, Europa, Ganymede, Callisto, Titan, Triton,
 * Charon. For the rest two numbers were used (GM from the JPL satellite
 * ephemeris headers, a = semi-major axis): the planet's displacement from its
 * system barycenter that the moon causes, GM_moon/GM_system * a (how wrong the
 * planet's position is if the moon is not modeled), and the moon's escape
 * speed sqrt(2 GM/R) (the largest deflection a flyby of it can give):
 *   Saturn: Iapetus 11.3 km / 0.57 km/s, Rhea 2.1 / 0.64, Dione 0.73 / 0.51,
 *     Tethys 0.32 / 0.39: included. Enceladus 0.045 / 0.24, Mimas 0.012 /
 *     0.16: included from stage 2 of model 2 under the third rule below:
 *     without them Tethys was 859 km and Dione 107 km off Horizons after a
 *     year (Tethys-Mimas 4:2, Dione-Enceladus 2:1 resonances); with them (and
 *     Saturn's J3..J8) 94 and 3 km. Mimas' 0.94 d period is shorter than
 *     Io's: at the 1/32 d step its own error is 214 m per year (1/32 vs 1/64
 *     d), against 157 km of physics error. Their ids follow Iapetus, so
 *     Ariel..Charon moved two places up (bodies are looked up by id).
 *     Hyperion, Phoebe, Helene: left out and, being exterior, not lumped in.
 *   Uranus: Oberon 20.6 / 0.73, Titania 17.1 / 0.76, Umbriel 3.9 / 0.54,
 *     Ariel 2.7 / 0.54: included. Miranda 0.10 km / 0.19 km/s, period 1.41 d:
 *     included from physics model 2, as an exception to the rule below:
 *     without it Ariel was 184 km and Umbriel 90 km off Horizons after one
 *     year (with it: 1.2 and 0.7 km). Its period is shorter than Io's, but at
 *     the 1/32 d step its own error is 2.4 m per year.
 *   Mars: Phobos 1.6e-4 km / 0.011 km/s, Deimos 5e-5 km / 0.006 km/s, and a
 *     7.7 h period that alone would need ~4x the sub-steps of Io: not
 *     integrated; Mars stays a system barycenter. From physics model 7 on both
 *     follow a path fitted to JPL's instead (`onPath`, src/data/mars-moons.json,
 *     core/src/small_moons.rs, docs/mars-moons.md) and pull on the craft only.
 *     They come last in the list, after every massive body.
 *   Pluto: Nix, Hydra, Kerberos, Styx (GM < 0.003): left out, and (exterior
 *     to Charon) not lumped into Pluto.
 * Rule: include a moon if it moves its planet by > 0.25 km or can deflect a
 * spacecraft by > 0.35 km/s, or if leaving it out costs a modeled moon more
 * than its neighbors' error; and its period is not much shorter than Io's.
 *
 * POLES: every zonal field turns with its body's IAU pole (see orientation.ts
 * and the TIME-DEPENDENT FORCES note in nbody.ts); `pole` in the data is that
 * model at J2000. solarSystemPhysics(..., { fixedPoles: true }) gives the
 * model-1 behavior (pole frozen at J2000) for comparisons.
 *
 * GRAVITY FIELDS (data: jn, tesseral, fieldTaper; sources in
 * scripts/fetch-horizons.py; evaluation in gravity-field.ts):
 *   Sun: J2 (DE440).
 *   Earth: J2..J4 (DE440) and C/S through degree 4 (EGM2008 tide-free,
 *     rescaled to DE440's GM and radius), body-fixed frame from the IAU pole
 *     and the Earth Rotation Angle with Delta-T (earth-rotation.ts, the same
 *     definition the launch code uses).
 *   Moon: J2..J4 and C/S through degree 4 (DE440, principal-axis frame),
 *     turned with the IAU lunar pole and prime meridian (libration terms).
 *     Since physics model 6 the core flies a finer one instead, to degree 50
 *     (GRAIL; core/data/lunar-gravity.txt, docs/lunar-gravity.md); this one
 *     is for plans of models 2 to 5.
 *   Mercury, Venus: none here. Since physics model 6 the core gives the craft
 *     finer fields of Earth, Mars and Venus, to degree 18, and Mercury, to 16
 *     (core/data/*-gravity.txt, docs/planet-gravity.md), as it does the Moon's.
 *   Io, Europa, Ganymede, Callisto: none here. Since physics model 6 the core
 *     gives the craft their J2 and C22 (core/src/galilean.rs,
 *     docs/galilean-gravity.md); in older models, and to each other, they are points.
 *   Mars, Jupiter, Saturn: J2..J9 as the satellite ephemerides list them
 *     (mar099, jup365, sat441); Uranus, Neptune: J2, J4, J6 (ura184,
 *     nep098). Uranus rotates retrograde: even zonals only.
 * Where the line was before that: degree 4 for Earth. Degree 4 leaves 100-140
 * km after 30 days in LEO against degree 8 (the
 * truncation error accepted); each further degree costs evaluation time on
 * every LEO step. Higher planetary tesserals are not in the sources used
 * (Mars has them in mar099, unused: Mars missions are not resolved to that
 * level). Odd zonals and tesserals need the rotational north pole: the IAU
 * north pole for prograde bodies (checked, spacecraft.ts).
 * SPACECRAFT: J2 of every body everywhere; the terms above J2 tapered to zero
 * between fieldTaper radii (Earth 114-143, Moon 136-170, Mars 55-69,
 * Jupiter 66-83, Saturn 62-78, Uranus 35-44, Neptune 36-45 body radii; inner
 * where the largest discarded acceleration falls to 1e-12 m/s^2, ~3 m in 30
 * days). The taper is a C2 quintic step, a smooth function of position.
 * MASSIVE BODIES: J2 (J4) as in MASSIVE_BODY_J2_PAIRS, plus MASSIVE_BODY_FIELDS
 * (Saturn J3..J8 and Jupiter J3..J6 on their moons). Left out, with the
 * measurements in MASSIVE_BODY_FIELDS: Earth J3/J4 and tesserals on the Moon,
 * Moon J3/J4 on Earth (all < 50 m per century), and the Moon's C22 and higher
 * tesserals (100-200 km per century, but the IAU libration model is not
 * accurate enough to apply them: they made the Moon worse against DE441).
 *
 * BARYCENTER_BODIES is the older 11-body set (Jupiter..Pluto as system
 * barycenters with the system GM), kept for the baseline tests and as a cheap
 * planetary-only option.
 *
 * DETERMINISM: exactly-defined operations only (+ - * /, Math.sqrt, abs,
 * min/max, floor, comparisons); the pole model's sin/cos come from dmath.
 */
import data from '../data/solar-system-j2000.json' with { type: 'json' };
import marsMoons from '../data/mars-moons.json' with { type: 'json' };

export interface BodyData {
  readonly id: string;
  /** Technical name, e.g. "Mars system barycenter". */
  readonly name: string;
  /** Name for labels, e.g. "Mars". */
  readonly displayName?: string;
  /** GM, m^3/s^2. */
  readonly gm: number;
  /** Mean radius, m: drawing size only. */
  readonly radius: number;
  /**
   * Reference radius, m: the equatorial radius the gravity field is referred
   * to (j2Radius) where there is a field, else the mean radius. Altitude above
   * a body is distance from its center minus this radius, everywhere (launch,
   * events, impact and atmosphere thresholds, objectives, planner, UI).
   */
  readonly referenceRadius: number;
  /** Barycentric ICRF [x,y,z,vx,vy,vz] at J2000 TDB, m and m/s. */
  readonly state: readonly number[];
  /**
   * Spin-axis unit vector in ICRF at J2000: the IAU WGCCRE 2015 north pole
   * (pck00011, periodic terms included). The dynamics orient the zonal field
   * by the time-dependent pole of the same model (rotationOf, orientation.ts).
   */
  readonly pole?: readonly number[];
  /** Unnormalized zonal harmonic J2, referred to j2Radius. */
  readonly j2?: number;
  /** J2 reference radius, m. */
  readonly j2Radius?: number;
  /** Unnormalized zonal harmonic J4, referred to j2Radius. */
  readonly j4?: number;
  /**
   * Unnormalized zonal series J_n for n = 2, 3, ... (jn[0] = J2, equal to j2;
   * jn[2] = J4, equal to j4), referred to j2Radius. See "GRAVITY FIELDS".
   */
  readonly jn?: readonly number[];
  /** Sectoral and tesseral terms [n, m, C_nm, S_nm] (unnormalized, j2Radius, IAU body-fixed frame). */
  readonly tesseral?: readonly (readonly number[])[];
  /** Provenance of jn and tesseral. */
  readonly fieldSource?: string;
  /** Spacecraft taper of the terms above J2: [inner, outer] radius in units of j2Radius (BodyOblateness.taper). */
  readonly fieldTaper?: readonly number[];
  /** For a moon: id of its planet. */
  readonly parent?: string;
  /**
   * A moon too small to be one of the massive bodies: it follows a given path about its planet, whose GM includes its own, and
   * only a craft feels it (core/src/small_moons.rs).
   */
  readonly onPath?: boolean;
}

/** The bodies the core integrates: planets, the Moon and the major moons of the giant planets and Pluto (see header). */
export const MASSIVE_BODIES: readonly BodyData[] = data.bodies;
/** All bodies: the massive ones, then the small moons on given paths. */
export const J2000_BODIES: readonly BodyData[] = [...data.bodies, ...marsMoons.bodies];

/** The older 11-body set: as J2000_BODIES without moons and with system barycenters for Jupiter..Pluto. */
export const BARYCENTER_BODIES: readonly BodyData[] = data.bodies
  .slice(0, 11)
  .map((b): BodyData => data.systemBarycenters.find((s) => s.id === b.id) ?? b);
export const DAY = 86400;
export const JULIAN_YEAR = 365.25 * DAY;

/**
 * Step for the planetary set (BARYCENTER_BODIES): 0.5 day. From the
 * step-halving study in test/nbody-solar-system.test.ts: halving it moves the
 * Moon by ~2 m and every planet by < 4 cm after 50 years, ~5 orders of
 * magnitude below the error from missing physics (GR, Earth J2). The scheme is
 * still in its h^8 regime at 2 d, so this leaves a 4x margin.
 */
export const PLANETARY_STEP = 0.5 * DAY;

/**
 * Default step, for the full set with moons: 1/32 day (45 min). Io (1.77 d)
 * and Tethys (1.89 d) set it. Measured in test/nbody-moons.test.ts against
 * 1/64 d over one year: Io 370 m at 1/16 d, 14 m at 1/24 d, 3 m at 1/32 d
 * (ratio 1/16 -> 1/24 is 26 = 1.5^8: the h^8 regime, so 1/32 d leaves a 2x
 * margin in step), every other moon <= 2 m, planets < 1 mm. That is far
 * below the moons' missing-physics error against Horizons (tens of km and
 * more, see that test). A multirate scheme was measured and not adopted
 * (see nbody.ts, "STEP AND MOONS").
 */
export const DEFAULT_STEP = DAY / 32;

export function bodyIndex(id: string, bodies: readonly BodyData[] = J2000_BODIES): number {
  const i = bodies.findIndex((b) => b.id === id);
  if (i < 0) throw new Error(`unknown body ${id}`);
  return i;
}
