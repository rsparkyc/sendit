//! The finer fields of Earth, Mars, Venus and Mercury (physics model 6, docs/planet-gravity.md): against the potential
//! written out in latitude and longitude in a frame made another way, where each field points, how it ends, and what it
//! does to an orbit's node.

use sendit_core::cheb::ChebEphemeris;
use sendit_core::data::{ephemeris, gravity, world, FINE_FILES};
use sendit_core::dmath::{atan2, rad, sincos};
use sendit_core::fine_field::{FineField, FineSpec};
use sendit_core::fixture::World;
use sendit_core::orientation::{body_to_icrf, earth_prime_meridian_deg, prime_meridian};
use sendit_core::spacecraft::{coast_derivative, propagate, Ephemeris, ForceModel, PropagateOptions, StepView};

const PLANETS: [&str; 4] = ["mercury", "venus", "earth", "mars"];
const DAY: f64 = 86400.0;
/// 2027-01-10 12:00.
const T0: f64 = 852984000.0;

fn engine(w: &World, model: u32) -> (ChebEphemeris, ForceModel) {
    let asset = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (e, mut f) = ephemeris(w, Some(&asset), None).unwrap();
    f.fly_model(model);
    (e, f)
}

fn spec(planet: &str) -> FineSpec {
    gravity(FINE_FILES.iter().find(|f| f.0 == planet).unwrap().1, 0.0)
}

/// Body-fixed to ICRF from the IAU's three angles, and the Earth's rotation angle: not the frame the force model makes.
fn frame(w: &World, planet: &str, t: f64) -> [f64; 9] {
    let mut m = w.model(planet).clone();
    if planet == "earth" {
        m.pm = [earth_prime_meridian_deg(t), 0.0, 0.0];
        assert!(prime_meridian(&m, t) == m.pm[0]);
    }
    let mut a = [0.0; 9];
    body_to_icrf(&m, t, &mut a);
    a
}

fn turn(m: &[f64; 9], v: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| m[3 * i] * v[0] + m[3 * i + 1] * v[1] + m[3 * i + 2] * v[2])
}

/// At latitude and east longitude (degrees) and r (m), body-fixed.
fn place(lat: f64, lon: f64, r: f64) -> [f64; 3] {
    let ((sp, cp), (sl, cl)) = (sincos(rad(lat)), sincos(rad(lon)));
    [r * cp * cl, r * cp * sl, r * sp]
}

/// Craft acceleration (m/s^2, ICRF) at a place (ICRF offset) from a planet, moving with it.
fn pull(w: &World, e: &mut (ChebEphemeris, ForceModel), planet: &str, t: f64, d: [f64; 3]) -> [f64; 3] {
    let mut s = [0.0; 6];
    Ephemeris::body_state(&mut e.0, w.body(planet), t, &mut s);
    let y = [s[0] + d[0], s[1] + d[1], s[2] + d[2], s[3], s[4], s[5], 1000.0];
    let mut out = [0.0; 7];
    coast_derivative(&mut e.0, &mut e.1, t, &y, &mut out);
    [out[3], out[4], out[5]]
}

/// The potential above the point mass: sum GM/r (R/r)^n P_nm(sin lat) (C cos m lon + S sin m lon), with the textbook's Legendre
/// functions (no Condon-Shortley phase) and their full normalization.
fn potential(s: &FineSpec, gm: f64, p: [f64; 3]) -> f64 {
    let xy2 = p[0] * p[0] + p[1] * p[1];
    let r = (xy2 + p[2] * p[2]).sqrt();
    let (u, c, lon) = (p[2] / r, xy2.sqrt() / r, atan2(p[1], p[0]));
    let mut v = 0.0;
    for t in &s.terms {
        let (n, m) = (t.n as usize, t.m as usize);
        let mut pmm = 1.0;
        for k in 1..=m {
            pmm *= (2 * k - 1) as f64 * c;
        }
        let (mut a, mut b) = (0.0, pmm);
        for k in m + 1..=n {
            (a, b) = (b, ((2 * k - 1) as f64 * u * b - (k + m - 1) as f64 * a) / (k - m) as f64);
        }
        let mut norm = (2 * n + 1) as f64 * if m == 0 { 1.0 } else { 2.0 };
        for k in n - m + 1..=n + m {
            norm /= k as f64;
        }
        let (sm, cm) = sincos(m as f64 * lon);
        let mut q = gm / r;
        for _ in 0..n {
            q *= s.radius / r;
        }
        v += q * b * norm.sqrt() * (t.c * cm + t.s * sm);
    }
    v
}

#[test]
fn the_pull_is_the_slope_of_the_potential() {
    let w = world();
    let mut with = engine(&w, 6);
    // The same bodies as point masses: what differs is the planet's whole field, J2 included.
    let mut bare = world();
    for p in PLANETS {
        let i = bare.body(p);
        bare.fields[i] = None;
    }
    let asset = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin")).unwrap();
    let (e, mut f) = sendit_core::data::ephemeris_with(&bare, Some(&asset), None, &FINE_FILES[..1]).unwrap();
    f.fly_model(6);
    let mut without = (e, f);
    for planet in PLANETS {
        let (s, gm) = (spec(planet), w.gm[w.body(planet)]);
        for (i, t) in [T0, T0 - 60.3 * 365.25 * DAY, T0 + 40.7 * 365.25 * DAY].into_iter().enumerate() {
            let m = frame(&w, planet, t);
            for j in 0..12 {
                // Low, where far bodies pull together (spacecraft.rs pull_near), and beyond (pull), where all but the lowest degrees have faded.
                let far = j % 3 == 2;
                let r = if !far { s.radius * 1.05 } else if planet == "mars" { 2.8e8 } else { 1.6e8 };
                let within = if far { 1e-2 } else { 2e-7 };
                let p = place(-88.0 + 16.0 * j as f64, 77.0 * j as f64 + i as f64, r);
                let d = turn(&m, p);
                let (a, b) = (pull(&w, &mut with, planet, t, d), pull(&w, &mut without, planet, t, d));
                let h = 2000.0;
                let slope = std::array::from_fn(|k| {
                    let at = |x: f64| { let mut q = p; q[k] += x; potential(&s, gm, q) };
                    (8.0 * (at(h) - at(-h)) - (at(2.0 * h) - at(-2.0 * h))) / (12.0 * h)
                });
                let g = turn(&m, slope);
                let size = (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]).sqrt();
                for k in 0..3 {
                    // The two frames agree to about 1e-9 (the engine's pole is interpolated between days).
                    assert!((a[k] - b[k] - g[k]).abs() < within * size, "{planet} {i} {j} {k}: {} against {}", a[k] - b[k], g[k]);
                }
            }
        }
    }
}

/// East longitude of the long axis of C22 and S22, -90 to 90.
fn long_axis(s: &FineSpec) -> f64 {
    let t = s.terms.iter().find(|t| (t.n, t.m) == (2, 2)).unwrap();
    0.5 * atan2(t.s, t.c) / rad(1.0)
}

/// Where a satellite over the equator that turns with the planet is neither sped up nor slowed down: the pull along the orbit
/// crosses 0 there. It stays (true) where the pull is backward to the west of it and forward to the east: a push forward raises the
/// orbit, and the satellite drifts west.
fn resting_places(planet: &str, r: f64) -> Vec<(f64, bool)> {
    let s = spec(planet);
    let mut f = FineField::new(&s);
    let mut east = |lon: f64| {
        let (sl, cl) = sincos(rad(lon));
        let mut a = [0.0; 3];
        f.add(1.0, r * cl, r * sl, 0.0, &mut a);
        -a[0] * sl + a[1] * cl
    };
    let mut v = vec![];
    for i in 0..3600 {
        let (a, b) = (0.1 * i as f64, 0.1 * (i + 1) as f64);
        let (p, q) = (east(a), east(b));
        if (p > 0.0) != (q > 0.0) {
            v.push((a + 0.1 * p / (p - q), q > 0.0));
        }
    }
    v
}

#[test]
fn stationary_satellites_rest_where_real_ones_do() {
    // Earth: 75.1 E and 105.3 W (stable), 11.5 W and 161.9 E. Mars: 17.9 W and 167.8 E (stable), 105.6 W and 75.3 E.
    for (planet, r, known) in [("earth", 42_164_170.0, [(75.1, true), (161.9, false), (254.7, true), (348.5, false)]), ("mars", 20_428_000.0, [(75.3, false), (167.8, true), (254.5, false), (342.1, true)])] {
        let v = resting_places(planet, r);
        assert_eq!(v.len(), 4, "{planet}: {v:?}");
        for ((lon, stable), (k, s)) in v.iter().zip(known) {
            assert!((lon - k).abs() < 0.8 && *stable == s, "{planet}: {v:?}");
        }
    }
}

/// Venus turns backward, so a wrong sign of the pole or of longitude would show: 200 km up, the two strongest pulls are over Beta Regio
/// (25.3 N 282.8 E) and over Atla Regio's volcanoes (Maat Mons 0.5 N 194.6 E, Ozza Mons 4.5 N 201 E).
#[test]
fn venus_pulls_hardest_over_its_volcanoes() {
    let mut f = FineField::new(&spec("venus"));
    let mut down = |lat: f64, lon: f64| {
        let p = place(lat, lon, 1.0);
        let r = 6_251_800.0;
        let mut a = [0.0; 3];
        f.add(1.0, r * p[0], r * p[1], r * p[2], &mut a);
        -(a[0] * p[0] + a[1] * p[1] + a[2] * p[2])
    };
    let best = |f: &mut dyn FnMut(f64, f64) -> f64, away: Option<(f64, f64)>| {
        let mut b = (f64::NEG_INFINITY, 0.0, 0.0);
        for i in 0..90 {
            for j in 0..180 {
                let (lat, lon) = (-89.0 + 2.0 * i as f64, 2.0 * j as f64);
                if away.is_some_and(|(x, y)| (lat - x).abs() < 30.0 && (lon - y).abs() < 40.0) {
                    continue;
                }
                let g = f(lat, lon);
                if g > b.0 {
                    b = (g, lat, lon);
                }
            }
        }
        (b.1, b.2)
    };
    let beta = best(&mut down, None);
    let atla = best(&mut down, Some(beta));
    println!("Atla {atla:?}, Beta {beta:?}");
    assert!((atla.0 - 2.5).abs() < 5.0 && (atla.1 - 198.0).abs() < 6.0, "{atla:?}");
    assert!((beta.0 - 25.3).abs() < 6.0 && (beta.1 - 282.8).abs() < 6.0, "{beta:?}");
}

/// Mercury turns three times in two orbits, held with its long axis on the Sun whenever it is closest to it.
#[test]
fn mercurys_long_axis_is_on_the_sun_at_perihelion() {
    let w = world();
    let mut e = engine(&w, 6);
    let axis = long_axis(&spec("mercury"));
    let mut off = |t: f64| {
        let (mut s, mut m) = ([0.0; 6], [0.0; 6]);
        Ephemeris::body_state(&mut e.0, w.body("sun"), t, &mut s);
        Ephemeris::body_state(&mut e.0, w.body("mercury"), t, &mut m);
        let d: [f64; 3] = std::array::from_fn(|i| s[i] - m[i]);
        let f = frame(&w, "mercury", t);
        let lon = atan2(f[1] * d[0] + f[4] * d[1] + f[7] * d[2], f[0] * d[0] + f[3] * d[1] + f[6] * d[2]) / rad(1.0);
        ((d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt(), lon)
    };
    for year in [1960.0, 2013.0, 2027.0, 2090.0] {
        let t = (year - 2000.0) * 365.25 * DAY;
        // Closest within one orbit, to a minute; the Sun's place there hardly moves (it stands still in the sky).
        let mut k = (0..8800).map(|i| t + i as f64 * 864.0).map(|t| (off(t), t)).min_by(|a, b| a.0 .0.total_cmp(&b.0 .0)).unwrap().0 .1;
        k -= 180.0 * (k / 180.0 + 0.5).floor();
        println!("{year}: the Sun at {k:.3}, the long axis at {axis:.3}");
        assert!((k - axis).abs() < 0.2, "{year}: {k} {axis}");
    }
}

/// Every field ends: no jump on the way out, and beyond it the bits of a world without it.
#[test]
fn the_fields_end() {
    let w = world();
    for planet in PLANETS {
        let s = spec(planet);
        for t in s.tapers.windows(2) {
            assert!(t[1].0 <= t[0].0 && t[1].1 <= t[0].1, "{planet}");
        }
        let end = s.tapers[0].1;
        // Well short of any other planet: where far bodies pull together, only the field of the planet at hand is looked at.
        assert!(end < 1e9, "{planet}");
        let mut f = FineField::new(&s);
        let gm = w.gm[w.body(planet)];
        let mut at = |r: f64| {
            let p = place(20.0, 50.0, r);
            let mut a = [0.0; 3];
            f.add(gm, p[0], p[1], p[2], &mut a);
            a
        };
        // Across each taper's ends, a meter apart: no more than the pull itself changes in a meter there.
        for r in s.tapers.iter().flat_map(|t| [t.0, t.1]) {
            let (a, b) = (at(r - 0.5), at(r + 0.5));
            let (step, size) = (0..3).fold((0.0f64, 0.0f64), |x, j| (x.0.max((a[j] - b[j]).abs()), x.1.max(a[j].abs())));
            assert!(step <= 60.0 / r * size + 1e-22, "{planet} at {r}: {step} of {size}");
        }
        assert_eq!(at(1.000001 * end), [0.0; 3], "{planet}");
        assert_eq!(at(0.89 * s.radius), [0.0; 3], "{planet}: inside");
    }
}

/// The right ascension of the node about the planet's own equator, over `days`: degrees a day, by least squares.
fn node_rate(planet: &str, height: f64, inclination: f64, days: f64) -> (f64, f64) {
    let w = world();
    let mut e = engine(&w, 6);
    let b = w.body(planet);
    let (r, gm) = (spec(planet).radius + height, w.gm[b]);
    let v = (gm / r).sqrt();
    let (si, ci) = sincos(rad(inclination));
    let m = frame(&w, planet, T0);
    let (d, dv) = (turn(&m, [r, 0.0, 0.0]), turn(&m, [0.0, v * ci, v * si]));
    let mut s = [0.0; 6];
    Ephemeris::body_state(&mut e.0, b, T0, &mut s);
    let y = [s[0] + d[0], s[1] + d[1], s[2] + d[2], s[3] + dv[0], s[4] + dv[1], s[5] + dv[2], 1000.0];
    // The equator's axes stand still for the days this takes: the frame at T0.
    let mut v = vec![];
    let mut axis = 0.0;
    let mut cb = |x: &mut StepView<'_, '_, ChebEphemeris>| {
        let (t, mut s) = (x.t(), [0.0; 6]);
        x.body_state(b, t, &mut s);
        let y = x.y();
        let q: [f64; 6] = std::array::from_fn(|i| y[i] - s[i]);
        let h = [q[1] * q[5] - q[2] * q[4], q[2] * q[3] - q[0] * q[5], q[0] * q[4] - q[1] * q[3]];
        let k: [f64; 3] = std::array::from_fn(|i| m[i] * h[0] + m[3 + i] * h[1] + m[6 + i] * h[2]);
        // The node is a quarter turn ahead of the plane's normal.
        let mut n = atan2(k[0], -k[1]) / rad(1.0);
        if let Some(&(_, l)) = v.last() {
            let l: f64 = l;
            n -= 360.0 * ((n - l) / 360.0 + 0.5).floor();
        }
        v.push(((t - T0) / DAY, n));
        let (r2, v2) = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2], q[3] * q[3] + q[4] * q[4] + q[5] * q[5]);
        axis += 1.0 / (2.0 / r2.sqrt() - v2 / gm);
        true
    };
    propagate(&mut e.0, &mut e.1, &y, T0, T0 + days * DAY, &[], &PropagateOptions { rtol: 1e-11, dry_mass: 0.0 }, Some(&mut cb)).unwrap();
    let n = v.len() as f64;
    let (mt, mn) = v.iter().fold((0.0, 0.0), |a, x| (a.0 + x.0 / n, a.1 + x.1 / n));
    let (sxy, sxx) = v.iter().fold((0.0, 0.0), |a, x| (a.0 + (x.0 - mt) * (x.1 - mn), a.1 + (x.0 - mt) * (x.0 - mt)));
    (sxy / sxx, axis / n)
}

/// The node of a sun-synchronous orbit keeps up with the Sun, 360 degrees in the planet's year; and every node turns as the zonal
/// terms have it to first order (Kaula 1966), but for smaller effects: the square of J2, the Sun and the Moon. Mercury turns once in
/// 58.6 days, so its C22 averages out over whole turns only.
#[test]
fn nodes_turn_as_they_should() {
    for (planet, height, inclination, year) in [("earth", 800e3, 98.603, 365.2422), ("mars", 300e3, 92.65, 686.98)] {
        let (rate, _) = node_rate(planet, height, inclination, 60.0);
        println!("{planet}: {rate:.4} degrees a day, the Sun {:.4}", 360.0 / year);
        assert!((rate * year / 360.0 - 1.0).abs() < 0.01, "{planet}: {rate}");
    }
    let w = world();
    for (planet, days, within) in [("earth", 30.0, 0.005), ("mars", 30.0, 0.005), ("mercury", 117.3, 0.05)] {
        let (rate, a) = node_rate(planet, 600e3, 50.0, days);
        let s = spec(planet);
        let n = (w.gm[w.body(planet)] / (a * a * a)).sqrt() / rad(1.0) * DAY;
        // d(node)/dt = dU/di / (n a^2 sin i), U the zonal terms' mean around a circle at inclination i.
        let mean = |i: f64, top: u32| {
            let mut u = 0.0;
            for t in s.terms.iter().filter(|t| t.m == 0 && t.n <= top) {
                for k in 0..64 {
                    let x = sincos(rad(i)).0 * sincos(rad(5.625 * k as f64)).0;
                    let (mut p, mut q) = (1.0, x);
                    for j in 2..=t.n {
                        (p, q) = (q, ((2 * j - 1) as f64 * x * q - (j - 1) as f64 * p) / j as f64);
                    }
                    let ratio = (0..t.n).fold(1.0, |r, _| r * s.radius / a);
                    u += t.c * ((2 * t.n + 1) as f64).sqrt() * ratio * q / 64.0;
                }
            }
            u
        };
        let of = |top| n * (mean(50.01, top) - mean(49.99, top)) / rad(0.02) / sincos(rad(50.0)).0;
        println!("{planet}: {rate:.5} degrees a day, J2 alone {:.5}, all zonals {:.5}", of(2), of(99));
        assert!((rate / of(99) - 1.0).abs() < within, "{planet}: {rate} against {}", of(99));
    }
}
