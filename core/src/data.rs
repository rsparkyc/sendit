//! The built-in data, generated from the TypeScript sources by
//! core/ts/gen-data.vec.ts (never edited by hand): the world description
//! (data/world.txt) and the mission-layer tables (data/mission-data.json).
//! data/lunar-gravity.txt is scripts/make-lunar-gravity.py's, from GRAIL's field (docs/lunar-gravity.md).

use crate::cheb::ChebEphemeris;
use crate::chunk::{decode_checkpoint_asset, initial_checkpoint, ChunkBuilder};
use crate::fine_field::{FineField, FineSpec, FineTerm};
use crate::fixture::World;
use crate::galilean::{GalileanFields, GALILEAN};
use crate::spacecraft::ForceModel;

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
    let mut l = LUNAR_GRAVITY_TXT.lines().filter(|l| !l.starts_with('#'));
    let mut head = |k: &str| -> f64 { l.next().and_then(|x| x.strip_prefix(k)).and_then(|x| x.trim().parse().ok()).unwrap_or_else(|| panic!("lunar-gravity.txt: no {k}")) };
    let (radius, unit) = (head("radius"), head("unit"));
    let (mut terms, mut tapers) = (Vec::new(), Vec::new());
    for (i, x) in l.enumerate() {
        let v: Vec<i64> = x.split(' ').map(|x| x.parse().expect("lunar-gravity.txt: not a whole number")).collect();
        let n = i as u32 + 2;
        assert!(v[0] == n as i64 && v.len() == 2 * n as usize + 4, "lunar-gravity.txt: degree {n}");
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

/// An ephemeris that builds its own chunks (from the epoch, or from the
/// checkpoint asset's checkpoints when `asset` is given), and the spacecraft
/// force model, of a world.
pub fn ephemeris(world: &World, asset: Option<&[u8]>, expected_version: Option<&str>) -> Result<(ChebEphemeris, ForceModel), String> {
    let mut eph = ChebEphemeris::new(world.layout.clone(), world.gm.clone(), world.t0);
    let mut b = ChunkBuilder::new(world.layout.clone(), world.gm.clone(), world.nbody.clone(), world.t0, initial_checkpoint(&world.initial));
    if let Some(bytes) = asset {
        let a = decode_checkpoint_asset(bytes)?;
        if let Some(v) = expected_version {
            if a.version != v {
                return Err(format!("checkpoint asset version {} does not match this ephemeris ({v})", a.version));
            }
        }
        if a.bodies != world.body_ids {
            return Err("checkpoint asset body list does not match".into());
        }
        for cp in a.checkpoints {
            b.add_checkpoint(cp);
        }
    }
    eph.builder = Some(b);
    let mut fm = ForceModel::new(&world.gm, &world.fields, world.relativity);
    let moon = world.body("moon");
    fm.set_fine(moon, world.body("earth"), FineField::new(&lunar_gravity(world.fields[moon].as_ref().expect("the Moon has a field").j2)));
    fm.set_galilean(GalileanFields::new(world.body("jupiter"), GALILEAN.map(|f| {
        let i = world.body(f.id);
        (i, world.gm[i], f, world.model(f.id))
    })));
    Ok((eph, fm))
}
