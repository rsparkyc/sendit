//! The built-in data, generated from the TypeScript sources by
//! core/ts/gen-data.vec.ts (never edited by hand): the world description
//! (data/world.txt) and the mission-layer tables (data/mission-data.json).
//! data/lunar-gravity.txt is scripts/make-lunar-gravity.py's, from GRAIL's field (docs/lunar-gravity.md); the planets'
//! data/*-gravity.txt are scripts/make-planet-gravity.py's (docs/planet-gravity.md).

use crate::cheb::ChebEphemeris;
use crate::chunk::{decode_checkpoint_asset, initial_checkpoint, ChunkBuilder};
use crate::fine_field::{FineField, FineSpec, FineTerm};
use crate::fixture::World;
use crate::galilean::{GalileanFields, GALILEAN};
use crate::orientation::{BodyFrame, PrimeMeridianKind, POLE_NODE_SPACING};
use crate::small_moons::{self, SmallMoons};
use crate::spacecraft::{FarSpec, ForceModel};

pub const WORLD_TXT: &str = include_str!("../data/world.txt");
pub const MISSION_JSON: &str = include_str!("../data/mission-data.json");
pub const LUNAR_GRAVITY_TXT: &str = include_str!("../data/lunar-gravity.txt");

pub fn world() -> World {
    World::parse(WORLD_TXT)
}

/// Physics model 6's lunar field. `j2` is the one the force model flies on its own at any distance, so the field holds
/// only what GRAIL's differs from it by.
///
/// The file: comments (#), "radius <m>", "unit <n>", then per degree "n r_in r_out C(n,0) C(n,1) S(n,1) C(n,2) ...", the
/// taper's radii in m and the fully normalized coefficients in units of 1/n.
pub fn lunar_gravity(j2: f64) -> FineSpec {
    gravity(LUNAR_GRAVITY_TXT, j2)
}

/// A finer field from its file, less the J2 (`j2`) that the force model flies on its own (0: the field holds all of it).
pub fn gravity(text: &str, j2: f64) -> FineSpec {
    let mut l = text.lines().filter(|l| !l.starts_with('#'));
    let mut head = |k: &str| -> f64 { l.next().and_then(|x| x.strip_prefix(k)).and_then(|x| x.trim().parse().ok()).unwrap_or_else(|| panic!("gravity file: no {k}")) };
    let (radius, unit) = (head("radius"), head("unit"));
    let (mut terms, mut tapers) = (Vec::new(), Vec::new());
    for (i, x) in l.enumerate() {
        let v: Vec<i64> = x.split(' ').map(|x| x.parse().expect("gravity file: not a whole number")).collect();
        let n = i as u32 + 2;
        assert!(v[0] == n as i64 && v.len() == 2 * n as usize + 4, "gravity file: degree {n}");
        tapers.push((v[1] as f64, v[2] as f64));
        for m in 0..=n {
            let k = 2 * m as usize + 2;
            let (c, s) = if m == 0 { (v[3], 0) } else { (v[k], v[k + 1]) };
            terms.push(FineTerm { n, m, c: c as f64 / unit, s: s as f64 / unit });
        }
    }
    terms[0].c += j2 / 5.0f64.sqrt(); // C(2,0) = -J2 / sqrt 5
    FineSpec { radius, terms, tapers }
}

/// Where physics model 6 takes the far bodies together (spacecraft.rs FarPull): around the Moon, and around every planet, whose
/// moons, big ones too, stay on their own.
fn far_places(world: &World) -> Vec<FarSpec> {
    let l = &world.layout;
    let system = |p: usize| match l.sys_planet.iter().position(|&x| x == p) {
        Some(s) => std::iter::once(p).chain(l.sys_moons[l.sys_start[s]..l.sys_start[s + 1]].iter().copied()).collect(),
        None => vec![p],
    };
    let mut places = vec![FarSpec { center: world.body("moon"), system: system(world.body("earth")), reach: 20.0 * 1738e3, span: 10800.0 }];
    places.extend(FAR_REACH.iter().map(|&(id, reach)| {
        let center = world.body(id);
        FarSpec { center, system: system(center), reach, span: 86400.0 }
    }));
    places
}

/// Around each planet, m: as far as what a fit leaves out, 3 GM d^2 / r^4 of every other body, stays under 1e-11 m/s^2 at the
/// closest they come from 1950 to 2100, or as far as anyone needs (docs/lunar-gravity.md).
pub const FAR_REACH: [(&str, f64); 9] = [
    ("mercury", 1.5e8),
    ("venus", 1.4e8),
    ("earth", 1.5e8),
    ("mars", 2.7e8),
    ("jupiter", 3.4e9),
    ("saturn", 1.9e9),
    ("uranus", 4e9),
    ("neptune", 4e9),
    ("pluto", 4e9),
];

/// Give a builder the checkpoints of an asset: the one from 1950 to 2100, or the later one (src/data/checkpoints-*.bin).
pub fn add_checkpoints(b: &mut ChunkBuilder, bodies: &[String], bytes: &[u8], expected_version: Option<&str>) -> Result<(), String> {
    let a = decode_checkpoint_asset(bytes)?;
    if let Some(v) = expected_version {
        if a.version != v {
            return Err(format!("checkpoint asset version {} does not match this ephemeris ({v})", a.version));
        }
    }
    if a.bodies != bodies {
        return Err("checkpoint asset body list does not match".into());
    }
    for cp in a.checkpoints {
        b.add_checkpoint(cp);
    }
    Ok(())
}

/// An ephemeris that builds its own chunks (from the epoch, or from the
/// checkpoint asset's checkpoints when `asset` is given), and the spacecraft
/// force model, of a world.
pub fn ephemeris(world: &World, asset: Option<&[u8]>, expected_version: Option<&str>) -> Result<(ChebEphemeris, ForceModel), String> {
    ephemeris_with(world, asset, expected_version, &FINE_FILES)
}

/// The finer fields of physics model 6: a body, its file.
pub const FINE_FILES: [(&str, &str); 5] = [
    ("moon", LUNAR_GRAVITY_TXT),
    ("mercury", include_str!("../data/mercury-gravity.txt")),
    ("venus", include_str!("../data/venus-gravity.txt")),
    ("earth", include_str!("../data/earth-gravity.txt")),
    ("mars", include_str!("../data/mars-gravity.txt")),
];

/// `ephemeris` with the finer fields of `files`.
pub fn ephemeris_with(world: &World, asset: Option<&[u8]>, expected_version: Option<&str>, files: &[(&str, &str)]) -> Result<(ChebEphemeris, ForceModel), String> {
    let mut eph = ChebEphemeris::new(world.layout.clone(), world.gm.clone(), world.t0);
    let mut b = ChunkBuilder::new(world.layout.clone(), world.gm.clone(), world.nbody.clone(), world.t0, initial_checkpoint(&world.initial));
    if let Some(bytes) = asset {
        add_checkpoints(&mut b, &world.body_ids, bytes, expected_version)?;
    }
    eph.builder = Some(b);
    let small = SmallMoons::new(small_moons::parse(small_moons::MARS_MOONS_TXT), &world.layout, |id| world.body(id));
    let mut fm = ForceModel::new(&world.gm, &world.fields, world.relativity);
    for (id, text) in files {
        let i = world.body(id);
        let (j2, meridian) = world.fields[i].as_ref().map_or((0.0, PrimeMeridianKind::Iau), |f| (f.j2, f.prime_meridian));
        fm.set_fine(i, FineField::new(&gravity(text, j2)), BodyFrame::new(world.model(id).clone(), meridian, POLE_NODE_SPACING));
    }
    fm.set_far(far_places(world));
    fm.set_galilean(GalileanFields::new(world.body("jupiter"), GALILEAN.map(|f| {
        let i = world.body(f.id);
        (i, world.gm[i], f, world.model(f.id))
    })));
    fm.set_small(small.paths.iter().zip(&small.planet).map(|(p, &planet)| (planet, p.gm)).collect());
    eph.small = Some(small);
    Ok((eph, fm))
}
