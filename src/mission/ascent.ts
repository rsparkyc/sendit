/**
 * Ascent model: what a launch costs. For a vehicle launch (plan.ts, a
 * 'launch' start with ascent: 'vehicle') the stages below the spacecraft (and
 * the spacecraft, if they fall short) fly the ascent to the parking orbit ANALYTICALLY: nothing is flown through the
 * atmosphere in the N-body integrator. The model computes how much
 * propellant that takes and so what the stage that reaches orbit has left at
 * insertion, which is where the flight begins.
 *
 * IMPLEMENTATION. The model is the Rust core's (core/src/mission/ascent.rs):
 * the replay flies it, and the editor's preview, the launch charts and the
 * tests call the same code through the wasm export `ascent`
 * (src/app/core-ascent.ts computeAscent / computeDirectAscent). This file
 * keeps the model's description, its result types and its per-body
 * constants (ASCENT_BODIES, which core/data/mission-data.json is generated
 * from). DETERMINISM: exactly-defined operations, the core's dmath and
 * exact-math, fixed iteration and step counts; the same bits in every
 * engine (test/ascent.test.ts pins them). The constants are model, like
 * code: changing them changes replay results and needs a PHYSICS_MODEL bump
 * (the golden ascent test fails first).
 *
 * MODEL (planar point mass over a spherical, non-rotating-atmosphere body):
 *  - Speed v is measured from the pad (so it starts at 0 and the vehicle
 *    starts vertical); the rotation is accounted for in the target:
 *    vGoal = |vIns d - vPad| = sqrt((vIns - u)^2 + c^2), u and c the pad
 *    velocity's components along the launch direction and across the orbit
 *    plane (launchGeometry). East from the equator is cheapest; a polar or
 *    retrograde launch pays for cancelling the rotation. The centrifugal
 *    relief uses the inertial horizontal speed u + v cos(gamma).
 *  - Trajectory: vertical rise to 50 m/s, a pitch-over kick, then a
 *    gravity turn (thrust along the velocity, so no steering loss):
 *      dv/dt = aT - g sin(gamma) - aD,   v dgamma/dt = -(g - vh^2/r) cos(gamma),
 *      dh/dt = v sin(gamma),
 *    with thrust aT = (F/m)(1 - eps rho/rho0) (nozzle back-pressure loss),
 *    drag aD = rho v^2 CdA / (2 m), CdA = dragArea (liftoff mass / 1 t)^(2/3)
 *    (geometrically similar vehicles), rho = rho0 exp(-h/H), vh = u + v cos
 *    gamma the inertial horizontal speed (centrifugal relief). Where the turn
 *    would carry a low thrust-to-weight upper stage below the horizontal, it
 *    holds level flight by pitching the thrust up (sin alpha = (g - vh^2/r)
 *    / aT), paying aT (1 - cos alpha): the steering loss. The kick (50
 *    bisection steps) is solved so the vehicle reaches vGoal at the powered
 *    insertion altitude hP = min(target, poweredInsertionAltitudeM). Losses
 *    therefore follow from thrust-to-weight (burn time, how long gravity
 *    acts), from the target altitude and from the vehicle's size (drag).
 *    Fixed-step midpoint rule, `steps` per stage; the crossing of vGoal is
 *    interpolated linearly inside its step.
 *  - Lower stages burn to depletion with all their engines and separate (the
 *    dry mass drops); the stage burning when vGoal is reached is the UPPER
 *    stage. If the target is above hP the vehicle coasts on the transfer
 *    ellipse (perigee hP, apogee target) and the upper stage (then the next,
 *    if it runs dry, up to the spacecraft) circularises impulsively at apogee.
 *  - The lower stages fly the ascent first. If they run dry short of vGoal,
 *    the SPACECRAFT (the last stage) continues as the last ascent stage: the
 *    same gravity turn and level-flight hold, on its own propellant, with its
 *    own kick search over all the stages. It is then the upper stage and the
 *    flight starts with what it has left. A vehicle whose lower stages reach
 *    orbit computes exactly as it did before the spacecraft could fly the
 *    ascent (the lower-stage-only search runs first and is kept). Only if
 *    the spacecraft runs dry too is the launch invalid.
 *  - Reported: the delta-v the stages delivered (vacuum rocket equation over
 *    each stage's real mass change, everything above it as payload): the
 *    "ascent delta-v" that the scoring quantity (replay.ts totalDeltaV)
 *    includes; its breakdown; per stage the propellant used and burnout
 *    time; the upper stage and its propellant left at insertion.
 *
 * ASSUMPTIONS AND EXPECTED ERROR. No winds, a smooth pitch program rather
 * than an optimal one, a single exponential atmosphere, one back-pressure
 * fraction and one drag scale for all vehicles, engines at full thrust
 * (no throttling, no max-Q bucket), parallel boosters given as their serial
 * equivalent (catalogue in vehicles.ts), fairing counted with the first
 * stage. Calibrated against published payloads of real vehicles
 * (test/ascent-validation.test.ts and its fixture, which states the fit):
 * expect payload errors of order +-10-20 % per vehicle in absolute terms and
 * a few percent in the trends (altitude, inclination, site), which is what
 * the model is for. The losses come out at the textbook 1.3-2 km/s.
 */
import type { Stage } from './plan';

/** Per-body ascent constants (data, so the Moon or Mars can be added with their own numbers). */
export interface AscentBody {
  readonly id: string;
  /** Exponential atmosphere, or null for none (no drag, no back-pressure). */
  readonly atmosphere: { readonly rho0: number; readonly scaleHeightM: number } | null;
  /** Fraction of vacuum thrust lost at surface pressure (scaled by rho/rho0). */
  readonly backPressureLoss: number;
  /** CdA per (liftoff mass in t)^(2/3), m^2. */
  readonly dragArea: number;
  /** Highest altitude of the powered ascent; higher targets coast and circularise. m. */
  readonly poweredInsertionAltitudeM: number;
  /** Integration steps per stage. */
  readonly steps: number;
}

/**
 * Calibrated constants (test/ascent-validation.test.ts). Earth: sea-level
 * density 1.225 kg/m^3 and 7.2 km scale height (US Standard Atmosphere 1976,
 * lower atmosphere fit); back-pressure loss 12 % (published sea-level /
 * vacuum thrust: Merlin 1D 845/914 kN, RD-180 3827/4152 kN, RD-107A
 * 839/1021 kN: 8-18 %); drag area 0.25 m^2 per t^(2/3) (Falcon 9: CdA ~17
 * m^2, Cd ~2 on 10.5 m^2 including base and fins: high, it also absorbs
 * what else is not modelled); both fitted to the payloads of the fixture;
 * powered insertion at 185 km, the reference LEO of user's guides.
 * Moon: no atmosphere, low insertion (lunar ascents insert at ~15-20 km).
 */
export const ASCENT_BODIES: Readonly<Record<string, AscentBody>> = {
  earth: { id: 'earth', atmosphere: { rho0: 1.225, scaleHeightM: 7200 }, backPressureLoss: 0.12, dragArea: 0.25, poweredInsertionAltitudeM: 185e3, steps: 200 },
  moon: { id: 'moon', atmosphere: null, backPressureLoss: 0, dragArea: 0, poweredInsertionAltitudeM: 18e3, steps: 200 },
};

/** Pad velocity relative to the launch plane (launchGeometry in launch.ts gives it for a site). */
export interface AscentGeometry {
  /** Component of the pad's inertial velocity along the launch direction, m/s. */
  readonly alongTrack: number;
  /** Component across the orbit plane (must be cancelled), m/s. */
  readonly crossTrack: number;
}

export interface AscentTarget {
  /** GM of the body, m^3/s^2. */
  readonly gm: number;
  /** Radius altitudes are measured from (and liftoff altitude 0), m. */
  readonly radius: number;
  /** Circular parking-orbit altitude, m. */
  readonly altitudeM: number;
}

export interface AscentLosses {
  /** Circular (or transfer-perigee) inertial speed at powered insertion, m/s. */
  readonly orbitalSpeed: number;
  /** vGoal - orbitalSpeed: negative where the rotation helps, m/s. */
  readonly rotation: number;
  /** Integral of g sin(gamma): the climb plus the gravity loss, m/s. */
  readonly gravity: number;
  /** Energy-equivalent climb cost to the insertion altitude (part of `gravity`), m/s. */
  readonly climb: number;
  readonly drag: number;
  readonly steering: number;
  readonly backPressure: number;
  /** Impulsive circularisation at apogee (targets above the powered insertion altitude). */
  readonly circularization: number;
}

export interface AscentStageUse {
  readonly stage: number;
  readonly propellantUsed: number;
  readonly propellantLeft: number;
  /** Vacuum rocket-equation delta-v of this stage's burn (everything above as payload), m/s. */
  readonly deltaV: number;
  /** Model time of burnout (lower stages) or of insertion (upper), s after liftoff. Not tied to the plan's fixed ascent time. */
  readonly time: number;
  /** Dropped during the ascent. */
  readonly separated: boolean;
}

export type AscentResult =
  | {
      readonly ok: true;
      /** Stage active at insertion (it keeps its remaining propellant). */
      readonly upperStage: number;
      /** Propellant left in the upper stage at insertion, kg. */
      readonly upperPropellant: number;
      /** Total vehicle mass at insertion, kg. */
      readonly massAtInsertion: number;
      /** Delta-v the stages delivered during the ascent, m/s (sum of stages[].deltaV). */
      readonly deltaV: number;
      readonly losses: AscentLosses;
      readonly stages: readonly AscentStageUse[];
      /** Liftoff thrust-to-weight (vacuum thrust). */
      readonly liftoffTW: number;
      /** Pitch-over kick found, rad (from vertical, at VERTICAL_RISE_SPEED). */
      readonly kick: number;
    }
  | { readonly ok: false; readonly reason: string; readonly liftoffTW: number };

/** Mass of stages k+1.. (all unfired), summed from the top: exact for one stage. */
export function massAbove(stages: readonly Stage[], k: number): number {
  let m = 0;
  for (let j = stages.length - 1; j > k; j--) m = m + stages[j].wetMass;
  return m;
}

/**
 * DIRECT INJECTION (plan start 'launch' with ascent: 'direct'). No parking
 * orbit: the stages burn in order from liftoff straight into the departure
 * conic. Same vehicle model, integrator, atmosphere and pitch program as the
 * parking ascent above (vertical rise, kick, gravity turn, level hold below
 * circular speed), with three differences:
 *  - The goal is an orbital ENERGY, not a speed at an altitude. The player
 *    gives the target C3 = v^2 - 2 mu / r (m^2/s^2; negative: an ellipse,
 *    about -2 km^2/s^2 for an apogee at lunar distance; positive: a
 *    hyperbola with v_inf = sqrt(C3)) and the INJECTION ALTITUDE hI at which
 *    powered flight ends. The model solves for the pitch-over kick (50
 *    bisection steps, as above) so that powered flight ends at hI.
 *  - Powered flight ends when the energy reaches the target AND the burning
 *    stage can shut down (no engine with throttleable: false). A stage that
 *    cannot (a solid) burns to depletion once lit: the energy overshoots,
 *    achievedC3 > c3, and no later stage is lit. If every lower stage burns
 *    out first, the flight starts from what was reached: achievedC3 < c3 and
 *    `shortfall` says by how much. Either way the result is a state, not a
 *    refusal; refused is only what cannot fly (no lift-off, falling back, or
 *    an injection altitude the pitch program cannot reach within 1 km).
 *  - Above circular speed the gravity turn lifts the nose (v dgamma/dt =
 *    -(g - vh^2/r) cos gamma > 0), so the vehicle injects climbing: the
 *    flight-path angle at burnout is reported, and burnout is in general NOT
 *    the perigee of the departure conic.
 * The burnout state is inertial: in-plane pad-relative speed vp = sqrt(v^2 -
 * c^2) (the cross-track pad velocity c is cancelled first, as vGoal above
 * assumes), horizontal speed u + vp cos(gamma), radial speed vp sin(gamma).
 * The downrange angle is integrated, dtheta/dt = (u + v cos gamma) / r, and
 * the time is the burnout time: both follow from the ascent (the parking
 * orbit's fixed 540 s and 13.5 deg do not apply). launch.ts
 * directInjectionState maps the burnout into ICRF through the same
 * Earth-orientation model and launch plane as the parking orbit.
 *
 * ASSUMPTIONS AND EXPECTED ERROR (beyond the parking model's): staging is
 * instantaneous, with no coast between stages (fixed coasts are not
 * modelled); the pitch program is the same one-parameter gravity turn, so an
 * optimised real direct ascent does better (expect the losses to be high by
 * of order 100-300 m/s for high-energy injections, which climb while they
 * burn); the cross-track cancellation and the non-rotating launch plane are
 * the parking model's approximations. The burnout direction (downrange
 * angle, flight-path angle) is the model's, of order a degree from a real
 * trajectory.
 */
export interface DirectTarget {
  readonly gm: number;
  readonly radius: number;
  /** Target C3 = v^2 - 2 mu / r at burnout, m^2/s^2. */
  readonly c3: number;
  /** Altitude at which powered flight ends, m. */
  readonly injectionAltitudeM: number;
}

export interface DirectBurnout {
  /** Seconds after liftoff. */
  readonly time: number;
  /** Altitude above the body radius, m. */
  readonly altitudeM: number;
  /** Inertial speed, m/s. */
  readonly speed: number;
  /** Inertial horizontal (in the launch plane) and radial speed, m/s. */
  readonly horizontalSpeed: number;
  readonly radialSpeed: number;
  /** Inertial flight-path angle above the local horizontal, rad. */
  readonly flightPathAngle: number;
  /** Angle travelled from the liftoff site direction in the inertial launch plane, rad. */
  readonly downrange: number;
  /** C3 = v^2 - 2 mu / r, m^2/s^2. */
  readonly c3: number;
}

export interface DirectLosses {
  /** Inertial speed at burnout, m/s. */
  readonly injectionSpeed: number;
  /** Pad-relative speed gained minus injectionSpeed: negative where the rotation helps. */
  readonly rotation: number;
  readonly gravity: number;
  /** Energy-equivalent climb cost to the burnout altitude (part of `gravity`). */
  readonly climb: number;
  readonly drag: number;
  readonly steering: number;
  readonly backPressure: number;
}

export interface DirectAscentOk {
  readonly ok: true;
  readonly kind: 'direct';
  /** Stage burning (or burned out) at injection; it stays attached. */
  readonly upperStage: number;
  readonly upperPropellant: number;
  readonly massAtInsertion: number;
  /** Delta-v the stages delivered, m/s (sum of stages[].deltaV). */
  readonly deltaV: number;
  readonly losses: DirectLosses;
  readonly stages: readonly AscentStageUse[];
  readonly liftoffTW: number;
  readonly kick: number;
  readonly burnout: DirectBurnout;
  readonly targetC3: number;
  readonly achievedC3: number;
  /** max(0, targetC3 - achievedC3): the vehicle ran dry short of the target. */
  readonly shortfall: number;
  /** 'target': shut down at the target energy; 'depletion': the last lit stage burned out (solid overshoot, or shortfall). */
  readonly cutoff: 'target' | 'depletion';
}

export type DirectAscentResult = DirectAscentOk | { readonly ok: false; readonly reason: string; readonly liftoffTW: number };
