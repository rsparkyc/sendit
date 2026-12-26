//! Measurements for issue #281 (feature `lab`, never in a shipped build): the real engine with the
//! lunar field swapped for one of a chosen degree. Driven by src/bin/lunar.rs and, as WebAssembly,
//! core/scripts/lunar-wasm.mjs. Coefficients: scripts/make-lunar-gravity.py.

use crate::cheb::ChebEphemeris;
use crate::fine_field::{FineSpec, FineTerm};
use crate::orientation::{BodyFrame, POLE_NODE_SPACING};
use crate::spacecraft::{self as sc, Ephemeris, ForceModel, PropagateOptions, StepView};

/// Altitudes are the engine's: above the reference radius DE440 AM, where its events put the impact.
pub const R_MOON: f64 = 1738e3;

pub struct Coefficients {
    pub radius: f64,
    pub terms: Vec<FineTerm>,
}

pub fn parse_coefficients(text: &str) -> Coefficients {
    let mut l = text.lines();
    let radius = l.next().unwrap().strip_prefix("radius ").unwrap().parse().unwrap();
    let terms = l
        .map(|x| {
            let t: Vec<&str> = x.split(' ').collect();
            FineTerm { n: t[0].parse().unwrap(), m: t[1].parse().unwrap(), c: t[2].parse().unwrap(), s: t[3].parse().unwrap() }
        })
        .collect();
    Coefficients { radius, terms }
}

/// Radius (in body radii) where degree n's rms acceleration over the sphere falls to `eps`.
fn cutoff(c: &Coefficients, gm: f64, n: u32, eps: f64) -> f64 {
    let mut p = 0.0;
    for t in c.terms.iter().filter(|t| t.n == n) {
        p += t.c * t.c + t.s * t.s;
    }
    let a0 = gm / (c.radius * c.radius) * (n as f64 + 1.0) * p.sqrt();
    let (mut lo, mut hi) = (1.0, 1e4);
    for _ in 0..80 {
        let x = 0.5 * (lo + hi);
        let mut a = a0 / (x * x);
        for _ in 0..n {
            a /= x;
        }
        if a > eps { lo = x } else { hi = x }
    }
    lo
}

/// The field a configuration names:
///   N            degrees 2..=N with the shipped taper, 136 to 170 radii, on all of them
///   N@EPS,W      degree n tapered from where its rms falls to EPS m/s^2, over W of that radius (e.g. 50@1e-12,0.25)
///   N@EPS,W,A/B  the same in bands: degrees up to A share A's... the radii of the lowest degree of their band
/// Degrees 2 to 4 always keep 136 to 170.
pub fn spec(c: &Coefficients, gm: f64, j2: f64, config: &str) -> FineSpec {
    let (deg, rest) = config.split_once('@').map_or((config, None), |(a, b)| (a, Some(b)));
    let n_max: u32 = deg.parse().unwrap();
    let terms = c
        .terms
        .iter()
        .filter(|t| t.n <= n_max)
        .map(|t| {
            let mut t = t.clone();
            if t.n == 2 && t.m == 0 {
                t.c += j2 / 5.0f64.sqrt(); // the engine's closed-form J2 stays: only the difference is left here
            }
            t
        })
        .collect();
    let mut tapers = vec![(136.0 * c.radius, 170.0 * c.radius); n_max as usize - 1];
    if let Some(rest) = rest {
        let p: Vec<&str> = rest.split(',').collect();
        let (eps, w): (f64, f64) = (p[0].parse().unwrap(), p[1].parse().unwrap());
        let bands: Vec<u32> = p.get(2).map_or(vec![], |b| b.split('/').map(|x| x.parse().unwrap()).collect());
        let mut last = 136.0;
        for n in 5..=n_max {
            // The band n is in starts one above the band end below it.
            let low = if bands.is_empty() { n } else { bands.iter().filter(|&&b| b < n).max().map_or(5, |b| b + 1).max(5) };
            let mut x: f64 = cutoff(c, gm, low, eps);
            if x > last { x = last }
            last = x;
            tapers[n as usize - 2] = (x * c.radius, x * (1.0 + w) * c.radius);
        }
    }
    FineSpec { radius: c.radius, terms, tapers }
}

pub struct Lab {
    pub eph: ChebEphemeris,
    pub fm: ForceModel,
    pub gm: f64,
    pub moon: usize,
    pub frame: BodyFrame,
}

/// `config` "today": the shipped force model, untouched.
pub fn lab(asset: &[u8], c: Option<&Coefficients>, config: &str) -> Lab {
    let mut w = crate::data::world();
    let moon = w.body("moon");
    let gm = w.gm[moon];
    let f = w.fields[moon].as_mut().unwrap();
    if config != "today" {
        f.fine = Some(spec(c.expect("coefficients"), gm, f.j2, config));
    }
    let frame = BodyFrame::new(f.rotation.clone().unwrap(), f.prime_meridian, POLE_NODE_SPACING);
    let (eph, fm) = crate::data::ephemeris(&w, Some(asset), None).unwrap();
    Lab { eph, fm, gm, moon, frame }
}

pub struct Case {
    pub label: String,
    pub hp: f64,
    pub ha: f64,
    pub inc: f64,
    pub node: f64,
    pub argp: f64,
    pub nu: f64,
    pub days: f64,
}

pub fn parse_case(l: &str) -> Case {
    let t: Vec<&str> = l.split_whitespace().collect();
    let f = |i: usize| t[i].parse::<f64>().unwrap();
    Case { label: t[0].into(), hp: f(1) * 1e3, ha: f(2) * 1e3, inc: f(3), node: f(4), argp: f(5), nu: f(6), days: f(7) }
}

impl Lab {
    /// The case's start at t0: elements about the Moon's equator, the node counted from its prime meridian at t0.
    pub fn start(&mut self, k: &Case, t0: f64) -> [f64; 7] {
        use crate::dmath::{sincos, DEG};
        let (rp, ra) = (R_MOON + k.hp, R_MOON + k.ha);
        let e = (ra - rp) / (ra + rp);
        let p = rp * (1.0 + e);
        let (su, cu) = sincos(k.nu * DEG);
        let (so, co) = sincos(k.argp * DEG);
        let (sn, cn) = sincos(k.node * DEG);
        let (si, ci) = sincos(k.inc * DEG);
        let r = p / (1.0 + e * cu);
        let v = (self.gm / p).sqrt();
        let (pr, qr, pv, qv) = (r * cu, r * su, -v * su, v * (e + cu));
        let a = [cn * co - sn * so * ci, sn * co + cn * so * ci, so * si];
        let b = [-cn * so - sn * co * ci, -sn * so + cn * co * ci, co * si];
        let mut m = [0.0; 9];
        self.frame.at(t0, &mut m);
        let mut s = [0.0; 6];
        Ephemeris::body_state(&mut self.eph, self.moon, t0, &mut s);
        let mut y = [0.0; 7];
        y[6] = 1000.0;
        for i in 0..3 {
            for j in 0..3 {
                y[i] += m[3 * i + j] * (pr * a[j] + qr * b[j]);
                y[i + 3] += m[3 * i + j] * (pv * a[j] + qv * b[j]);
            }
            y[i] += s[i];
            y[i + 3] += s[i + 3];
        }
        y
    }
}

pub struct Flown {
    /// Days to the impact on the reference sphere, if it came.
    pub impact: Option<f64>,
    pub min: f64,
    pub max: f64,
    pub accepted: u64,
    pub rejected: u64,
    pub days: f64,
    /// Positions (barycentric, m) at each of `at` days reached.
    pub at: Vec<[f64; 3]>,
}

pub fn fly(l: &mut Lab, k: &Case, t0: f64, at: &[f64], rtol: f64) -> Flown {
    let y0 = l.start(k, t0);
    let moon = l.moon;
    let mut f = Flown { impact: None, min: f64::INFINITY, max: 0.0, accepted: 0, rejected: 0, days: 0.0, at: vec![] };
    let mut next = 0;
    let mut bs = [0.0; 6];
    let mut alt = |v: &mut StepView<'_, '_, ChebEphemeris>, t: f64| {
        let mut y = [0.0; 7];
        v.interpolate(t, &mut y).unwrap();
        v.body_state(moon, t, &mut bs);
        ((y[0] - bs[0]) * (y[0] - bs[0]) + (y[1] - bs[1]) * (y[1] - bs[1]) + (y[2] - bs[2]) * (y[2] - bs[2])).sqrt() - R_MOON
    };
    let mut cb = |v: &mut StepView<'_, '_, ChebEphemeris>| {
        let (a, b) = (v.t_prev(), v.t());
        while next < at.len() && t0 + at[next] * 86400.0 <= b {
            let mut y = [0.0; 7];
            v.interpolate(t0 + at[next] * 86400.0, &mut y).unwrap();
            f.at.push([y[0], y[1], y[2]]);
            next += 1;
        }
        let mut prev = a;
        for i in 1..=4 {
            let t = if i == 4 { b } else { a + (b - a) * i as f64 / 4.0 };
            let h = alt(v, t);
            f.min = f.min.min(h);
            f.max = f.max.max(h);
            if h < 0.0 {
                let (mut lo, mut hi) = (prev, t);
                for _ in 0..40 {
                    let mid = 0.5 * (lo + hi);
                    if alt(v, mid) < 0.0 { hi = mid } else { lo = mid }
                }
                f.impact = Some((hi - t0) / 86400.0);
                return false;
            }
            prev = t;
        }
        true
    };
    let r = sc::propagate(&mut l.eph, &mut l.fm, &y0, t0, t0 + k.days * 86400.0, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, Some(&mut cb)).unwrap();
    f.accepted = r.accepted;
    f.rejected = r.rejected;
    f.days = (r.t - t0) / 86400.0;
    f
}

/// The bare flight, for timing: accepted and rejected steps.
pub fn coast(l: &mut Lab, k: &Case, t0: f64, rtol: f64) -> (u64, u64) {
    let y0 = l.start(k, t0);
    let r = sc::propagate(&mut l.eph, &mut l.fm, &y0, t0, t0 + k.days * 86400.0, &[], &PropagateOptions { rtol, dry_mass: 0.0 }, None).unwrap();
    (r.accepted, r.rejected)
}

/// Every plan of a file (name, mission id or "-", encoded plan; tab-separated) flown by the shipped force model and by
/// `config`: closest approach to the Moon, whether the digests agree, and what the mission's evaluation says of each.
pub fn replays(asset: &[u8], c: &Coefficients, config: &str, plans: &str, print: &mut dyn FnMut(String)) {
    use crate::mission::{mdata::MissionData, objectives, plan::decode_plan, replay};
    let d = MissionData::parse(crate::data::MISSION_JSON);
    let w = crate::data::world();
    for l in plans.lines() {
        let t: Vec<&str> = l.split('\t').collect();
        let p = decode_plan(t[2], &d).unwrap();
        let m = d.campaign.iter().find(|m| m.id == t[1]);
        let mut o = m.map_or_else(Default::default, objectives::mission_replay_options);
        o.allow_version_mismatch = true;
        let mut out = vec![];
        let mut near = f64::INFINITY;
        for q in ["today", config] {
            let l = lab(asset, Some(c), q);
            let moon = l.moon;
            let mut world = replay::MissionWorld { eph: l.eph, fm: l.fm, d: &d };
            let mut poles = objectives::Poles::new(&w, &d);
            let (r, samples) = crate::mission::engine::replay_with_samples(&p, &mut world, &o, 2);
            for s in samples.chunks_exact(8) {
                let mut bs = [0.0; 6];
                Ephemeris::body_state(&mut world.eph, moon, s[0], &mut bs);
                let (dx, dy, dz) = (s[1] - bs[0], s[2] - bs[1], s[3] - bs[2]);
                near = near.min((dx * dx + dy * dy + dz * dz).sqrt());
            }
            let ok = m.map(|m| {
                let e = objectives::evaluate(m, &r, &mut world, &mut poles, p.epoch, Some(&p));
                (e.success, e.keys.as_ref().map(|k| (k.score, k.delta_v / 10.0, k.time)))
            });
            out.push((r.digest.clone(), r.outcome, r.steps, ok));
        }
        print(format!("{}\tnearest {:.1} lunar radii\t{}\t{:?}\t{:?}", t[0], near / R_MOON, if out[0].0 == out[1].0 { "SAME" } else { "differs" }, (out[0].1, out[0].2, out[0].3), (out[1].1, out[1].2, out[1].3)));
    }
}

/// A coast from a state about `center`, as the replay flies it (events, digest): the plan of the step-budget timings.
pub fn coast_plan(d: &crate::mission::mdata::MissionData, center: &str, state: [f64; 6], epoch: f64, days: f64, rtol: f64) -> crate::mission::plan::Plan {
    use crate::mission::plan::*;
    let engines = vec![Engine { thrust: 1000.0, isp: 300.0, restartable: None, throttleable: None }];
    Plan { format: 1, model: d.physics_model, data: d.fingerprint.clone(), epoch, duration: days * 86400.0, rtol, start: Start::State { center: center.into(), state }, spacecraft: Stage { wet_mass: 1000.0, dry_mass: 500.0, engines }, burns: vec![], lower_stages: None, separations: None, now: None }
}

/// The replay's steps and time (s) on such a coast, chunks warm, within `max_steps`.
pub fn time_replay(l: Lab, center: &str, k: &Case, t0: f64, rtol: f64, max_steps: u64, now: &mut dyn FnMut() -> f64) -> (u64, f64, usize, f64, &'static str, String) {
    use crate::mission::{mdata::MissionData, replay};
    let d = MissionData::parse(crate::data::MISSION_JSON);
    let mut l = l;
    let state = if center == "moon" {
        let y = l.start(k, t0);
        let mut s = [0.0; 6];
        Ephemeris::body_state(&mut l.eph, l.moon, t0, &mut s);
        std::array::from_fn(|i| y[i] - s[i])
    } else {
        // Low Earth orbit at inclination 51.6 or so: the older worst case.
        let r: f64 = 6378136.6 + k.hp;
        let v = (3.986004355e14 / r).sqrt();
        [r, 0.0, 0.0, 0.0, 0.62 * v, 0.7846 * v]
    };
    l.eph.ensure(t0, t0 + k.days * 86400.0);
    let p = coast_plan(&d, center, state, t0, k.days, rtol);
    let mut world = replay::MissionWorld { eph: l.eph, fm: l.fm, d: &d };
    let o = replay::ReplayOptions { max_steps: Some(max_steps), ..Default::default() };
    let a = now();
    let r = replay::replay(&p, &mut world, &o, None, None);
    let b = now();
    (r.steps, b - a, r.events.len(), (r.final_t - t0) / 86400.0, r.outcome, r.digest)
}

/// The same coefficients in the unnormalized recursion the core already has (gravity.rs), for comparison.
pub fn cunningham(c: &Coefficients, n_max: u32) -> crate::gravity::HarmonicField {
    let mut jn = vec![0.0; n_max as usize - 1];
    let mut tess = vec![];
    for t in c.terms.iter().filter(|t| t.n <= n_max && (t.n, t.m) != (2, 0)) {
        // Square roots factor by factor: 1 / (n + m)! itself underflows from n + m = 171.
        let mut k = ((2 * t.n + 1) as f64 * if t.m == 0 { 1.0 } else { 2.0 }).sqrt();
        for j in t.n - t.m + 1..=t.n + t.m {
            k /= (j as f64).sqrt();
        }
        if t.m == 0 {
            jn[t.n as usize - 2] = -t.c * k;
        } else {
            tess.push((t.n, t.m, t.c * k, t.s * k));
        }
    }
    crate::gravity::HarmonicField::new(&jn, &tess, c.radius)
}
