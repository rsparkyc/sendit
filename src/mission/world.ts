/**
 * The physics model version and the world's fingerprint: what a plan records
 * (MissionPlan.model, .data) so a plan made against another model or other data
 * is refused. The world itself (bodies, ephemeris, force model) lives in the Rust
 * core; its fingerprint is computed there from the same data (core/src/mission,
 * core/data/mission-data.json "fingerprint").
 */
import missionData from '../../core/data/mission-data.json' with { type: 'json' };

/**
 * Version of the physics MODEL (force model, integrator, event finder) that a
 * plan is replayed with. Bump by hand whenever code changes could change replay
 * results; data changes are caught by the fingerprint automatically.
 */
export const PHYSICS_MODEL = 7;
/**
 * Event-finder constants of the Rust core (core/src/mission/events.rs), recorded
 * in core/data/mission-data.json ("events") so the core can check them: nodes
 * per step and the bisection cap.
 */
export const NODES = 4;
export const BISECT_MAX = 80;

// Model history:
//  1: fixed J2000 poles for every zonal field.
//  2: time-dependent IAU poles (core/src/orientation.rs) in the massive-body
//     integrator and the spacecraft; Miranda modeled; Moon parented to Earth;
//     outer moons no longer lumped into their planet's GM (Pluto, Saturn).
//     Mission layer (stage 3): altitude is measured above each body's
//     reference (equatorial) radius, BodyData.referenceRadius, everywhere;
//     inclination objectives use the time-dependent pole the physics uses.
//  3: burn execution errors (issue #165): every flight-plan burn is flown
//     with a deterministic cutoff-timing and pointing error derived from a
//     hash of the burn (core/src/mission/dispersion.rs, plan.ts
//     BURN_DISPERSION). Force model, integrator and event finder unchanged.
//  4: the running clock (issues #202, #205): a burn's error comes from the
//     random seed stored with it when it was flown, not from a hash; a burn not
//     flown yet flies as commanded. Nothing else changed, and the core still
//     replays model-3 plans bit for bit, with their hashes (replay.rs replays).
//  5: the sizes of the burn errors follow published injection accuracies and
//     flown maneuvers (plan.ts BURN_ERRORS, docs/burn-errors.md), and solids get
//     one of their own (issue #243). Nothing else changed: plans of models 3
//     and 4 replay bit for bit with the errors they had.
//  6: the Moon's gravity to degree 50 instead of 4, its degree falling with
//     distance (issue #281; core/src/fine_field.rs, docs/lunar-gravity.md). It
//     is the same field from 170 lunar radii out, so flights that stay beyond
//     are unchanged. Earth, Mars and Venus to degree 18 (before: 4, zonal
//     terms, none) and Mercury to 16 (before: none), in the same way
//     (docs/planet-gravity.md). Jupiter's four large moons have their shape (J2, C22;
//     core/src/galilean.rs, docs/galilean-gravity.md) instead of being points.
//     Plans of models 3 to 5 replay bit for bit with the fields they had.
//  7: Mars's moons, Phobos and Deimos (issue #420; core/src/small_moons.rs,
//     docs/mars-moons.md), on paths fitted to JPL's ephemeris: they pull on a
//     craft within 270,000 km of Mars, and can be passed and hit. A flight that
//     never comes that near to Mars is bit for bit the one model 6 flew. Plans
//     of models 3 to 6 replay bit for bit, without the two.

/**
 * Atmosphere-top altitudes above the body's reference radius
 * (BodyData.referenceRadius: the equatorial radius of its gravity field), in
 * meters. Crossing this altitude counts as atmospheric entry (there is no
 * aerodynamic model, so entry ends the flight). Values are the conventional
 * "entry interface" altitudes of real missions (values as commonly published
 * for those missions; check before relying on them for anything but gameplay):
 *  - earth 122 km: the 400 000 ft entry interface used by Apollo and the Shuttle.
 *  - mars 125 km: Mars Science Laboratory entry interface radius 3522.2 km less
 *    the 3396 km reference radius, rounded.
 *  - venus 200 km: Pioneer Venus multiprobe entry altitude.
 *  - jupiter 450 km above the 1-bar level: Galileo probe entry interface.
 *  - titan 1270 km: Huygens entry interface.
 * Saturn, Uranus and Neptune have deep atmospheres too, but no flown entry
 * interface to cite; they are left at 0 (surface radius only) for now.
 */
export const ATMOSPHERE_HEIGHT: Readonly<Record<string, number>> = {
  venus: 200e3,
  earth: 122e3,
  mars: 125e3,
  jupiter: 450e3,
  titan: 1270e3,
};

/** 8 hex digits: the world fingerprint (hash of PHYSICS_MODEL, the body table and the data the physics depends on). */
export const WORLD_FINGERPRINT: string = missionData.fingerprint;
