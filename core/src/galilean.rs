//! The degree 2 gravity of Io, Europa, Ganymede and Callisto on the craft, from physics model 6 on: J2 (flattened by the
//! spin) and C22 (drawn out toward Jupiter). Sources, choices and measurements: docs/galilean-gravity.md. The moons' own
//! motion does not feel it.
//!
//! The frame: the IAU pole, and the IAU prime meridian turned to face Jupiter. A moon that keeps one face to its planet has its
//! long axis on the planet, on average, and the IAU meridians, which follow craters, are up to 2.4 degrees off that.
//!
//! Each field, J2 included, is whole up to the distance where its largest acceleration is 1e-12 m/s^2, then fades out by the C2
//! quintic step of the other fields, over a quarter of that distance. Outside Jupiter's system all of them are 0 and cost one
//! comparison. Below the surface a field fades out by DEPTH of the radius, as the Moon's does (fine_field.rs): no flight goes
//! there, but the corrector aims through a body's center. Operations: + - * / sqrt, as everywhere in the core.

use crate::orientation::{BodyFrame, IauRotation, PrimeMeridianKind, DAYS_PER_CENTURY, POLE_NODE_SPACING};

/// One moon's field: unnormalized coefficients about the reference radius `radius`, m.
#[derive(Clone, Copy, Debug)]
pub struct Degree2 {
    pub id: &'static str,
    pub j2: f64,
    pub c22: f64,
    pub radius: f64,
    /// East longitude of Jupiter in the IAU frame, on average: degrees at J2000, and degrees a century. Fitted to this
    /// core's own ephemeris, 1950 to 2100 (the test below checks it).
    pub turn: [f64; 2],
}

impl Degree2 {
    /// The moon's rotation with the prime meridian at Jupiter's mean longitude.
    fn rotation(&self, iau: &IauRotation) -> IauRotation {
        let mut m = iau.clone();
        m.pm[0] += self.turn[0];
        m.pm[1] += self.turn[1] / DAYS_PER_CENTURY;
        m
    }
}

/// The coefficients as published. The GMs in use (jup365) differ from the sources' far less than these are known to, so they
/// are not rescaled.
pub const GALILEAN: [Degree2; 4] = [
    // Park et al. 2025 (Nature 638, 69), Galileo and Juno, the permanent tide included. J2 and C22 both measured.
    Degree2 { id: "io", j2: 1834.6e-6, c22: 549.6e-6, radius: 1_829_400.0, turn: [-0.437, -1.567] },
    // Gomez Casajus et al. 2021 (Icarus 358, 114187), solution B: C22 measured, J2 = 10/3 C22 assumed (hydrostatic).
    Degree2 { id: "europa", j2: 461.39e-6, c22: 138.42e-6, radius: 1_565_000.0, turn: [-1.538, -0.465] },
    // Gomez Casajus et al. 2022 (GRL 49, e2022GL099475; doi 10.5281/zenodo.6949645), Galileo and Juno. Both measured.
    Degree2 { id: "ganymede", j2: 133.005e-6, c22: 39.559e-6, radius: 2_631_200.0, turn: [-2.408, 0.095] },
    // Anderson et al. 2001 (Icarus 153, 157). Hydrostatic equilibrium assumed.
    Degree2 { id: "callisto", j2: 32.7e-6, c22: 10.2e-6, radius: 2_410_300.0, turn: [0.860, 0.066] },
];

/// The largest acceleration left out, m/s^2, and the width of the fade, in units of where it starts.
const CUTOFF: f64 = 1e-12;
const WIDTH: f64 = 0.25;
/// The field is zero below this share of the reference radius.
const DEPTH: f64 = 0.9;
/// No field reaches farther from Jupiter than this, m (Callisto's orbit and its reach: 2.25e9; checked in the tests).
const SYSTEM: f64 = 2.4e9;

struct Moon {
    body: usize,
    /// GM radius^2 J2 / 2 and 3 GM radius^2 C22.
    a: f64,
    b: f64,
    radius: f64,
    r_in: f64,
    r_out: f64,
    frame: BodyFrame,
}

pub struct GalileanFields {
    jupiter: usize,
    moons: Vec<Moon>,
}

/// The C2 quintic step from 1 at x = 0 to 0 at x = 1.
#[inline]
fn fade(x: f64) -> f64 {
    1.0 - x * x * x * (10.0 - x * (15.0 - 6.0 * x))
}

impl GalileanFields {
    /// `moons`: body index, its GM, its field and its IAU rotation.
    pub fn new<'a>(jupiter: usize, moons: impl IntoIterator<Item = (usize, f64, Degree2, &'a IauRotation)>) -> Self {
        let moons = moons.into_iter().map(|(body, gm, f, rotation)| {
            let k = gm * f.radius * f.radius;
            // The pull is largest on the axis toward Jupiter: k (3/2 J2 + 9 C22) / r^4.
            let r_in = (k * (1.5 * f.j2 + 9.0 * f.c22) / CUTOFF).sqrt().sqrt();
            Moon { body, a: 0.5 * k * f.j2, b: 3.0 * k * f.c22, radius: f.radius, r_in, r_out: (1.0 + WIDTH) * r_in, frame: BodyFrame::new(f.rotation(rotation), PrimeMeridianKind::Iau, POLE_NODE_SPACING) }
        });
        GalileanFields { jupiter, moons: moons.collect() }
    }

    pub fn jupiter(&self) -> usize {
        self.jupiter
    }

    /// The moons, and how far from each its field reaches, m; none is farther from Jupiter than SYSTEM.
    #[cfg(test)]
    pub fn reaches(&self) -> Vec<(usize, f64)> {
        self.moons.iter().map(|m| (m.body, m.r_out)).collect()
    }

    /// Adds the fields at the craft's position to `out`, m/s^2. `pos`: every body's position at t.
    #[inline]
    pub fn add(&mut self, t: f64, x: f64, y: f64, z: f64, pos: &[f64], out: &mut [f64; 3]) {
        let j = &pos[3 * self.jupiter..][..3];
        let (dx, dy, dz) = (x - j[0], y - j[1], z - j[2]);
        if dx * dx + dy * dy + dz * dz < SYSTEM * SYSTEM {
            self.add_near(t, x, y, z, pos, out);
        }
    }

    #[inline(never)]
    fn add_near(&mut self, t: f64, x: f64, y: f64, z: f64, pos: &[f64], out: &mut [f64; 3]) {
        for m in &mut self.moons {
            let p = &pos[3 * m.body..][..3];
            let d = [x - p[0], y - p[1], z - p[2]];
            let r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
            if r2 < m.r_out * m.r_out {
                m.add(t, d, r2, out);
            }
        }
    }
}

impl Moon {
    fn add(&mut self, t: f64, d: [f64; 3], r2: f64, out: &mut [f64; 3]) {
        let r = r2.sqrt();
        if r <= DEPTH * self.radius {
            return;
        }
        let mut w = 1.0;
        if r > self.r_in {
            w = fade((r - self.r_in) / (self.r_out - self.r_in));
        } else if r < self.radius {
            w = fade((self.radius - r) / ((1.0 - DEPTH) * self.radius));
        }
        let mut m = [0.0; 9];
        self.frame.at(t, &mut m);
        // Body-fixed: x toward Jupiter's mean place, z the north pole.
        let bx = m[0] * d[0] + m[3] * d[1] + m[6] * d[2];
        let by = m[1] * d[0] + m[4] * d[1] + m[7] * d[2];
        let bz = m[2] * d[0] + m[5] * d[1] + m[8] * d[2];
        // The potential is S / r^5 with S = a (r^2 - 3 z^2) + b (x^2 - y^2).
        let s = self.a * (r2 - 3.0 * bz * bz) + self.b * (bx * bx - by * by);
        let f = w / (r2 * r2 * r);
        let c = 5.0 * s / r2;
        let gx = f * (2.0 * (self.a + self.b) * bx - c * bx);
        let gy = f * (2.0 * (self.a - self.b) * by - c * by);
        let gz = f * (-4.0 * self.a * bz - c * bz);
        out[0] += m[0] * gx + m[1] * gy + m[2] * gz;
        out[1] += m[3] * gx + m[4] * gy + m[5] * gz;
        out[2] += m[6] * gx + m[7] * gy + m[8] * gz;
    }
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)] // the tests work out what to expect with the platform's sin, cos and atan2
mod tests {
    use super::*;
    use crate::gravity::HarmonicField;
    use crate::spacecraft::{coast_derivative, propagate, Ephemeris, FixedBodies, ForceModel, PropagateOptions, FINE_FIELD_MODEL};

    const DAY: f64 = 86400.0;

    /// A craft at `d` from each moon alone, Jupiter at the origin: the field's own pull.
    fn pull(g: &mut GalileanFields, n: usize, t: f64, d: [f64; 3]) -> [f64; 3] {
        let mut pos = vec![1e12; 3 * 29];
        let b = g.moons[n].body;
        pos[3 * g.jupiter..][..3].fill(0.0);
        pos[3 * b..][..3].copy_from_slice(&[1e9, 0.0, 0.0]);
        let mut a = [0.0; 3];
        g.add(t, 1e9 + d[0], d[1], d[2], &pos, &mut a);
        a
    }

    fn fields(w: &crate::fixture::World) -> GalileanFields {
        GalileanFields::new(w.body("jupiter"), GALILEAN.map(|f| (w.body(f.id), w.gm[w.body(f.id)], f, w.model(f.id))))
    }

    fn ephemeris(w: &crate::fixture::World) -> (crate::cheb::ChebEphemeris, ForceModel) {
        let asset = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin")).unwrap();
        crate::data::ephemeris(w, Some(&asset), None).unwrap()
    }

    /// Against gravity.rs's recursion, and against the slope of the potential written with latitude and longitude.
    #[test]
    fn as_the_general_field_and_the_potential() {
        let w = crate::data::world();
        let mut g = fields(&w);
        for (n, f) in GALILEAN.iter().enumerate() {
            let gm = w.gm[w.body(f.id)];
            let mut general = HarmonicField::new(&[f.j2], &[(2, 2, f.c22, 0.0)], f.radius);
            let mut frame = BodyFrame::new(f.rotation(w.model(f.id)), PrimeMeridianKind::Iau, POLE_NODE_SPACING);
            let mut m = [0.0; 9];
            for i in 0..500 {
                let t = i as f64 * 1.7e6;
                frame.at(t, &mut m);
                let (s, c) = (i as f64 * 0.7).sin_cos();
                let (s2, c2) = (i as f64 * 1.3).sin_cos();
                let r = f.radius * (1.0 + 0.02 * i as f64);
                let d = [r * c * c2, r * s * c2, r * s2];
                let a = pull(&mut g, n, t, d);
                let mut b = [0.0; 3];
                general.add_icrf(gm, d[0], d[1], d[2], &m, &mut b, 1.0);
                let potential = |d: [f64; 3]| {
                    let x: [f64; 3] = std::array::from_fn(|k| m[k] * d[0] + m[3 + k] * d[1] + m[6 + k] * d[2]);
                    let r = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
                    let (sin, lon) = (x[2] / r, x[1].atan2(x[0]));
                    gm / r * (f.radius / r).powi(2) * (-f.j2 * (1.5 * sin * sin - 0.5) + 3.0 * f.c22 * (1.0 - sin * sin) * (2.0 * lon).cos())
                };
                let size = gm / (r * r) * (f.radius / r).powi(2) * f.j2;
                for j in 0..3 {
                    // The craft's place is rounded to 1e-7 m or so, 1e9 m from the origin.
                    assert!((a[j] - b[j]).abs() < 1e-11 * size, "{} {i}: {a:?} {b:?}", f.id);
                    let h = 1e-4 * r;
                    let (mut p, mut q) = (d, d);
                    p[j] += h;
                    q[j] -= h;
                    assert!((a[j] - (potential(p) - potential(q)) / (2.0 * h)).abs() < 1e-6 * size, "{} {i}: slope", f.id);
                }
            }
        }
    }

    /// The long axis faces Jupiter as this ephemeris has it, and pulls more than the side: the sign and the place of C22.
    #[test]
    fn long_axis_faces_jupiter() {
        let w = crate::data::world();
        let (mut eph, _) = ephemeris(&w);
        let mut g = fields(&w);
        let jupiter = w.body("jupiter");
        for (n, f) in GALILEAN.iter().enumerate() {
            for year in [-49, 0, 27, 99] {
                let (mut mean, mut most, mut off_pole) = (0.0f64, 0.0f64, 0.0f64);
                for k in 0..400 {
                    let t = (year as f64 * 365.25 + k as f64 * 0.9134) * DAY;
                    let (mut a, mut b, mut m) = ([0.0; 6], [0.0; 6], [0.0; 9]);
                    Ephemeris::body_state(&mut eph, g.moons[n].body, t, &mut a);
                    Ephemeris::body_state(&mut eph, jupiter, t, &mut b);
                    let d: [f64; 3] = std::array::from_fn(|j| b[j] - a[j]);
                    g.moons[n].frame.at(t, &mut m);
                    let x: [f64; 3] = std::array::from_fn(|k| m[k] * d[0] + m[3 + k] * d[1] + m[6 + k] * d[2]);
                    let lon = x[1].atan2(x[0]).to_degrees();
                    mean += lon / 400.0;
                    most = most.max(lon.abs());
                    off_pole = off_pole.max((x[2] / x[0].hypot(x[1])).atan().to_degrees().abs());
                    // Twice its radius away: over the point facing Jupiter it pulls in, over the pole out.
                    let r = 2.0 * f.radius;
                    let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                    let u = d.map(|v| v / l);
                    let toward = pull(&mut g, n, t, u.map(|v| v * r));
                    let over = pull(&mut g, n, t, [m[2] * r, m[5] * r, m[8] * r]);
                    let k = w.gm[g.moons[n].body] / (r * r) / 4.0;
                    let radial = |a: [f64; 3], u: [f64; 3]| (a[0] * u[0] + a[1] * u[1] + a[2] * u[2]) / k;
                    assert!((radial(toward, u) / -(1.5 * f.j2 + 9.0 * f.c22) - 1.0).abs() < 3e-3, "{}", f.id);
                    assert!((radial(over, [m[2], m[5], m[8]]) / (3.0 * f.j2) - 1.0).abs() < 1e-9, "{}", f.id);
                }
                println!("{} {}: Jupiter at {mean:.3} deg on average, {most:.2} at most, {off_pole:.3} from the equator", f.id, 2000 + year);
                // The mean stays; the moon turns evenly on an eccentric orbit, so Jupiter swings by twice the eccentricity.
                assert!(mean.abs() < 0.07 && most < 1.3 && off_pole < 0.02, "{} {year}: {mean} {most} {off_pole}", f.id);
            }
        }
    }

    #[test]
    fn fades_out_far_away_and_inside() {
        let w = crate::data::world();
        let mut g = fields(&w);
        let size = |a: [f64; 3]| (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
        for (n, f) in GALILEAN.iter().enumerate() {
            let (r_in, r_out) = (g.moons[n].r_in, g.moons[n].r_out);
            println!("{}: whole to {:.0} km, 0 from {:.0} km", f.id, r_in / 1e3, r_out / 1e3);
            let mut most = 0.0f64;
            for i in 0..2000 {
                let (s, c) = (i as f64 * 0.01).sin_cos();
                let (s2, c2) = (i as f64 * 0.037).sin_cos();
                let mut at = |r: f64| pull(&mut g, n, 1e8, [r * c * c2, r * s * c2, r * s2]);
                most = most.max(size(at(r_in)));
                assert_eq!(at(r_out * 1.000001), [0.0; 3]);
                assert_eq!(at(DEPTH * f.radius * 0.999999), [0.0; 3]);
                // Continuous where each fade starts and ends.
                for r in [r_in, r_out, f.radius, DEPTH * f.radius] {
                    let (a, b) = (at(r * (1.0 - 1e-9)), at(r * (1.0 + 1e-9)));
                    assert!(size([a[0] - b[0], a[1] - b[1], a[2] - b[2]]) < 1e-8 * size(at(f.radius)).min(1.0).max(1e-3 * size(a)), "{} at {r}", f.id);
                }
            }
            assert!(most > 0.95e-12 && most < 1.0001e-12, "{}: {most}", f.id);
        }
        // SYSTEM holds every reach, with 3 % to spare: a year's orbits in three eras.
        let (mut eph, _) = ephemeris(&w);
        let mut far = 0.0f64;
        for k in 0..3000 {
            let t = ([-49.0, 27.0, 99.0][k % 3] * 365.25 + k as f64 * 0.137) * DAY;
            let mut p = vec![0.0; 3 * w.gm.len()];
            Ephemeris::positions(&mut eph, t, &mut p);
            for m in &g.moons {
                far = far.max(size(std::array::from_fn(|j| p[3 * m.body + j] - p[3 * g.jupiter + j])) + m.r_out);
            }
        }
        println!("farthest reach from Jupiter: {far:.4e} m");
        assert!(far < 0.97 * SYSTEM);
    }

    /// Plans of older models, and flights away from Jupiter, get the very same acceleration as without the fields.
    #[test]
    fn older_models_and_other_places_keep_their_bits() {
        let w = crate::data::world();
        let (mut eph, mut fm) = ephemeris(&w);
        let (_, mut without) = ephemeris(&w);
        without.set_galilean(GalileanFields::new(w.body("jupiter"), []));
        let mut differ = 0;
        for i in 0..600 {
            let t = i as f64 * 2.2e5;
            let id = ["earth", "moon", "mars", "saturn", "jupiter", "europa"][i % 6];
            let r = [6.7e6, 1.9e6, 3.8e6, 7e7, 2.41e9, 1.7e6][i % 6];
            let mut c = [0.0; 6];
            Ephemeris::body_state(&mut eph, w.body(id), t, &mut c);
            let y = [c[0] + 0.6 * r, c[1] + 0.8 * r, c[2], c[3], c[4], c[5], 1000.0];
            for model in [3, 4, 5, FINE_FIELD_MODEL] {
                fm.fly_model(model);
                without.fly_model(model);
                let (mut a, mut b) = ([0.0; 7], [0.0; 7]);
                coast_derivative(&mut eph, &mut fm, t, &y, &mut a);
                coast_derivative(&mut eph, &mut without, t, &y, &mut b);
                let same = a.map(f64::to_bits) == b.map(f64::to_bits);
                if model == FINE_FIELD_MODEL && id == "europa" {
                    differ += usize::from(!same);
                } else {
                    assert!(same, "{id}, model {model}");
                }
            }
        }
        assert_eq!(differ, 100);
    }

    /// J2 turns the node of a low orbit at -3/2 n J2 (R/a)^2 cos i.
    #[test]
    fn node_turns_as_j2_says() {
        let w = crate::data::world();
        for f in GALILEAN {
            let gm = w.gm[w.body(f.id)];
            let mut eph = FixedBodies { gm: vec![gm, 0.0], pos: vec![0.0, 0.0, 0.0, 1e9, 0.0, 0.0] };
            let mut fm = ForceModel::point_masses(&eph.gm);
            fm.set_galilean(GalileanFields::new(1, [(0, gm, Degree2 { c22: 0.0, ..f }, w.model(f.id))]));
            fm.fly_galilean_only();
            let mut m = [0.0; 9];
            BodyFrame::new(w.model(f.id).clone(), PrimeMeridianKind::Iau, POLE_NODE_SPACING).at(0.0, &mut m);
            let r = f.radius + 100e3;
            let v = (gm / r).sqrt();
            let (si, ci) = 50f64.to_radians().sin_cos();
            let axis = |k: usize| [m[k], m[3 + k], m[6 + k]];
            let (x, y, z) = (axis(0), axis(1), axis(2));
            let mut s = [0.0; 7];
            for j in 0..3 {
                s[j] = r * x[j];
                s[3 + j] = v * (ci * y[j] + si * z[j]);
            }
            s[6] = 1.0;
            let n = v / r;
            let span = 200.0 * 2.0 * std::f64::consts::PI / n;
            let e = propagate(&mut eph, &mut fm, &s, 0.0, span, &[], &PropagateOptions::default(), None).unwrap().y;
            let h = [e[1] * e[5] - e[2] * e[4], e[2] * e[3] - e[0] * e[5], e[0] * e[4] - e[1] * e[3]];
            let dot = |a: [f64; 3]| a[0] * h[0] + a[1] * h[1] + a[2] * h[2];
            let turned = dot(x).atan2(-dot(y));
            let expected = -1.5 * n * f.j2 * (f.radius / r).powi(2) * ci * span;
            println!("{}: node turned {:.4} deg in 200 orbits, {:.4} expected", f.id, turned.to_degrees(), expected.to_degrees());
            assert!((turned / expected - 1.0).abs() < 0.01, "{}", f.id);
        }
    }
}
