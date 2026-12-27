//! Trajectory events (src/mission/events.ts): extrema of distance and
//! threshold crossings found from the integrator's dense output, with the
//! same nodes, bisection cap, bracket conventions and event order.

use crate::dop853::DopError;
use crate::mission::jsfmt::num;

pub const NODES: usize = 4;
pub const BISECT_MAX: usize = 80;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Periapsis,
    Apoapsis,
    Impact,
    AtmosphereEntry,
    AtmosphereExit,
    Enter,
    Exit,
}
impl EventKind {
    pub fn name(self) -> &'static str {
        match self {
            EventKind::Periapsis => "periapsis",
            EventKind::Apoapsis => "apoapsis",
            EventKind::Impact => "impact",
            EventKind::AtmosphereEntry => "atmosphere-entry",
            EventKind::AtmosphereExit => "atmosphere-exit",
            EventKind::Enter => "enter",
            EventKind::Exit => "exit",
        }
    }
    fn order(self) -> i32 {
        match self {
            EventKind::Impact => 0,
            EventKind::AtmosphereEntry => 1,
            EventKind::AtmosphereExit => 2,
            EventKind::Enter => 3,
            EventKind::Exit => 4,
            EventKind::Periapsis => 5,
            EventKind::Apoapsis => 6,
        }
    }
}

#[derive(Clone, Debug)]
pub struct TrajectoryEvent {
    pub kind: EventKind,
    pub t: f64,
    pub body: String,
    pub distance: f64,
    pub altitude: f64,
    pub speed: f64,
    pub rel: [f64; 6],
    pub mass: f64,
    pub sphere: Option<f64>,
}

/// What the finder needs: the step's interpolant and the ephemeris.
pub trait StepEnv {
    fn interp(&mut self, t: f64, out: &mut [f64]) -> Result<(), DopError>;
    fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]);
    /// Every body's position and velocity (Ephemeris::states).
    fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]);
    /// The step's ends (Dop853::ends).
    fn ends(&self) -> [&[f64]; 4];
    /// Ephemeris::accel_bounds.
    fn accel_bounds(&mut self, ta: f64, tb: f64, out: &mut [f64]);
    /// The state at the end of the step, the step size proposed next and whether a burn is flying (a snapshot to resume from).
    fn resume_point(&self) -> Option<(&[f64], f64, bool)> {
        None
    }
}

impl<E: crate::spacecraft::Ephemeris> StepEnv for crate::spacecraft::StepView<'_, '_, E> {
    fn interp(&mut self, t: f64, out: &mut [f64]) -> Result<(), DopError> {
        self.interpolate(t, out)
    }
    fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]) {
        crate::spacecraft::StepView::body_state(self, body, t, out)
    }
    fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]) {
        crate::spacecraft::StepView::states(self, t, pos, vel)
    }
    fn ends(&self) -> [&[f64]; 4] {
        crate::spacecraft::StepView::ends(self)
    }
    fn accel_bounds(&mut self, ta: f64, tb: f64, out: &mut [f64]) {
        crate::spacecraft::StepView::accel_bounds(self, ta, tb, out)
    }
    fn resume_point(&self) -> Option<(&[f64], f64, bool)> {
        Some((self.y(), self.h_next(), self.burning()))
    }
}

/// An ephemeris outside a step (EventFinder.start: no interpolant).
pub struct NoStep<'a, E: crate::spacecraft::Ephemeris>(pub &'a mut E);
impl<E: crate::spacecraft::Ephemeris> StepEnv for NoStep<'_, E> {
    fn interp(&mut self, _t: f64, _out: &mut [f64]) -> Result<(), DopError> {
        panic!("no step");
    }
    fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]) {
        self.0.body_state(body, t, out)
    }
    fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]) {
        self.0.states(t, pos, vel)
    }
    fn ends(&self) -> [&[f64]; 4] {
        panic!("no step");
    }
    fn accel_bounds(&mut self, ta: f64, tb: f64, out: &mut [f64]) {
        self.0.accel_bounds(ta, tb, out)
    }
}

#[derive(Clone, Copy)]
struct Threshold {
    radius: f64,
    inward: Option<EventKind>,
    outward: Option<EventKind>,
    sphere: bool,
}

/// A body of the mission world (id, reference radius, atmosphere top).
pub struct WorldBody<'a> {
    pub id: &'a str,
    pub radius: f64,
    pub atmosphere: f64,
}

#[derive(Clone, Copy, PartialEq)]
enum Holds {
    Lt0,
    Gt0,
    Le0,
}

/// The craft at the nodes between the ends of a step (Dop853::ends), into y[1..NODES], from the quintic that has the
/// position, velocity and acceleration of both. Returns the farthest it is there from the cubic without the accelerations,
/// in position and velocity: more than the quintic, two orders better, is from the dense output on a step the integrator took.
fn hermite_nodes(ends: [&[f64]; 4], h: f64, y: &mut [[f64; 7]; NODES + 1]) -> [f64; 2] {
    let [y0, f0, y1, f1] = ends;
    let mut off = [0.0f64; 2];
    for i in 1..NODES {
        let x = i as f64 / NODES as f64;
        let x1 = 1.0 - x;
        let (mut p2, mut v2) = (0.0, 0.0);
        for j in 0..3 {
            // y0 + d x + x (1 - x) (a + b x + x (1 - x) (c + e x)): a, b from the velocities, c, e from the accelerations.
            let d = y1[j] - y0[j];
            let (a, w) = (h * y0[3 + j] - d, h * y1[3 + j] - d);
            let b = -w - a;
            let s = x * x1;
            let ds = 1.0 - 2.0 * x;
            // Second derivatives of the cubic at the ends, and what is missing: 2 c at x = 0, 2 (c + e) at 1.
            let c = 0.5 * (h * h * f0[3 + j] - (2.0 * b - 2.0 * a));
            let e = 0.5 * (h * h * f1[3 + j] - (-2.0 * a - 4.0 * b)) - c;
            let q = c + e * x;
            let dp = s * s * q;
            let dv = (2.0 * s * ds * q + s * s * e) / h;
            y[i][j] = y0[j] + (d * x + s * (a + b * x)) + dp;
            y[i][3 + j] = (d + ds * (a + b * x) + s * b) / h + dv;
            p2 += dp * dp;
            v2 += dv * dv;
        }
        off = [off[0].max(p2.sqrt()), off[1].max(v2.sqrt())];
    }
    off
}

/// Every body's position and velocity at a time.
#[derive(Default)]
struct States {
    t: Option<u64>,
    pos: Vec<f64>,
    vel: Vec<f64>,
}
impl States {
    fn at(&mut self, env: &mut dyn StepEnv, t: f64) {
        if self.t != Some(t.to_bits()) {
            env.states(t, &mut self.pos, &mut self.vel);
            self.t = Some(t.to_bits());
        }
    }
    fn body(&self, b: usize, out: &mut [f64; 6]) {
        out[..3].copy_from_slice(&self.pos[3 * b..3 * b + 3]);
        out[3..].copy_from_slice(&self.vel[3 * b..3 * b + 3]);
    }
}

pub struct EventFinder {
    pub events: Vec<TrajectoryEvent>,
    watch: Vec<usize>,
    ids: Vec<String>,
    radii: Vec<f64>,
    thresholds: Vec<Vec<Threshold>>,
    sc: [f64; 7],
    bs: [f64; 6],
    rel: [f64; 6],
    node_t: [f64; NODES + 1],
    node_y: [[f64; 7]; NODES + 1],
    in_step: bool,
    /// The bodies at the start and the end of the step (the next one starts where this one ends).
    from: States,
    to: States,
    accel: Vec<f64>,
    /// Look at the nodes of a step by hermite_nodes first (physics model 6), which costs the integrator nothing. The dense
    /// output, three evaluations, is then only worked out for steps in which something may happen.
    pub hermite: bool,
}

impl EventFinder {
    /// `bodies`: the watch list (None: every body); `spheres`: (body id, radius).
    pub fn new(world: &[WorldBody<'_>], bodies: Option<&[String]>, spheres: &[(String, f64)], stop_on_atmosphere: bool) -> Result<EventFinder, String> {
        let ids: Vec<String> = match bodies {
            Some(b) => b.to_vec(),
            None => world.iter().map(|b| b.id.to_string()).collect(),
        };
        let mut f = EventFinder {
            events: Vec::new(),
            watch: Vec::new(),
            ids: Vec::new(),
            radii: Vec::new(),
            thresholds: Vec::new(),
            sc: [0.0; 7],
            bs: [0.0; 6],
            rel: [0.0; 6],
            node_t: [0.0; NODES + 1],
            node_y: [[0.0; 7]; NODES + 1],
            in_step: false,
            from: States { t: None, pos: vec![0.0; 3 * world.len()], vel: vec![0.0; 3 * world.len()] },
            to: States { t: None, pos: vec![0.0; 3 * world.len()], vel: vec![0.0; 3 * world.len()] },
            accel: vec![0.0; world.len()],
            hermite: false,
        };
        for id in ids {
            let i = world.iter().position(|b| b.id == id).ok_or_else(|| format!("events: unknown body {id}"))?;
            let b = &world[i];
            let mut th = vec![Threshold { radius: b.radius, inward: Some(EventKind::Impact), outward: None, sphere: false }];
            if b.atmosphere > 0.0 {
                th.push(Threshold {
                    radius: b.radius + b.atmosphere,
                    inward: Some(EventKind::AtmosphereEntry),
                    outward: if stop_on_atmosphere { None } else { Some(EventKind::AtmosphereExit) },
                    sphere: false,
                });
            }
            f.watch.push(i);
            f.ids.push(id);
            f.radii.push(b.radius);
            f.thresholds.push(th);
        }
        for (body, radius) in spheres {
            let k = f.ids.iter().position(|x| x == body).ok_or_else(|| format!("events: sphere around unwatched or unknown body {body}"))?;
            if !(*radius > 0.0) || *radius == f64::INFINITY {
                return Err(format!("events: bad sphere radius {}", num(*radius)));
            }
            f.thresholds[k].push(Threshold { radius: *radius, inward: Some(EventKind::Enter), outward: Some(EventKind::Exit), sphere: true });
        }
        Ok(f)
    }

    pub fn start(&mut self, env: &mut dyn StepEnv, t: f64, y: &[f64]) -> Option<TrajectoryEvent> {
        for k in 0..self.watch.len() {
            self.sc.copy_from_slice(&y[..7]);
            self.relative(env, k, t);
            let d2 = self.d2();
            for j in 0..self.thresholds[k].len() {
                let th = self.thresholds[k][j];
                if let Some(kind) = th.inward {
                    if !th.sphere && th.outward.is_none() && d2 <= th.radius * th.radius {
                        let ev = self.make(env, kind, t, k, None).expect("no interpolation at start");
                        self.events.push(ev.clone());
                        return Some(ev);
                    }
                }
            }
        }
        None
    }

    pub fn step(&mut self, env: &mut dyn StepEnv, t: f64, t_prev: f64) -> Result<Option<TrajectoryEvent>, DopError> {
        self.in_step = true;
        let r = self.step_inner(env, t, t_prev);
        self.in_step = false;
        r
    }

    fn step_inner(&mut self, env: &mut dyn StepEnv, t: f64, t_prev: f64) -> Result<Option<TrajectoryEvent>, DopError> {
        let h = t - t_prev;
        // The nodes of the dense output, or for now others near them: `off` is how far, at most.
        let mut dense = !self.hermite;
        let mut off = [0.0; 2];
        for i in 0..=NODES {
            self.node_t[i] = if i == 0 {
                t_prev
            } else if i == NODES {
                t
            } else {
                t_prev + (h * i as f64) / NODES as f64
            };
            let nt = self.node_t[i];
            if dense || i == 0 || i == NODES {
                env.interp(nt, &mut self.node_y[i])?;
            }
        }
        if !dense {
            off = hermite_nodes(env.ends(), h, &mut self.node_y);
        }
        std::mem::swap(&mut self.from, &mut self.to);
        self.from.at(env, t_prev);
        self.to.at(env, t);
        env.accel_bounds(t_prev, t, &mut self.accel);
        let mut found: Vec<TrajectoryEvent> = Vec::new();
        let mut g = [0.0f64; NODES + 1];
        for k in 0..self.watch.len() {
            let mut ends = [0.0; 2];
            for (e, i) in [(0, 0), (1, NODES)] {
                self.sc = self.node_y[i];
                (if e == 0 { &self.from } else { &self.to }).body(self.watch[k], &mut self.bs);
                self.subtract();
                g[i] = self.rv();
                ends[e] = self.d2();
            }
            if self.no_extremum(self.watch[k], h, g[0], g[NODES], off) {
                self.crossings(env, k, &[t_prev, t], &ends, &mut found)?;
                continue;
            }
            if !dense {
                for i in 1..NODES {
                    env.interp(self.node_t[i], &mut self.node_y[i])?;
                }
                (dense, off) = (true, [0.0; 2]);
            }
            for i in 1..NODES {
                self.sc = self.node_y[i];
                let nt = self.node_t[i];
                self.relative(env, k, nt);
                g[i] = self.rv();
            }
            let mut bt: Vec<f64> = vec![t_prev];
            for i in 0..NODES {
                let a = g[i];
                let b = g[i + 1];
                let is_min = a < 0.0 && b >= 0.0;
                let is_max = a > 0.0 && b <= 0.0;
                if !is_min && !is_max {
                    continue;
                }
                let (na, nb) = (self.node_t[i], self.node_t[i + 1]);
                let tr = self.bisect(env, k, na, nb, if is_min { Holds::Lt0 } else { Holds::Gt0 }, None)?;
                found.push(self.make(env, if is_min { EventKind::Periapsis } else { EventKind::Apoapsis }, tr, k, None)?);
                if tr > bt[bt.len() - 1] && tr < t {
                    bt.push(tr);
                }
            }
            bt.push(t);
            let mut bd2 = Vec::with_capacity(bt.len());
            for &tb in &bt {
                bd2.push(self.d2_at(env, k, tb)?);
            }
            self.crossings(env, k, &bt, &bd2, &mut found)?;
        }
        found.sort_by(|x, y| {
            use std::cmp::Ordering::*;
            if x.t != y.t {
                return if x.t < y.t { Less } else { Greater };
            }
            let d = x.kind.order() - y.kind.order();
            if d != 0 {
                return if d < 0 { Less } else { Greater };
            }
            if x.body < y.body {
                Less
            } else if x.body > y.body {
                Greater
            } else {
                Equal
            }
        });
        for ev in found {
            let terminal = ev.kind == EventKind::Impact || (ev.kind == EventKind::AtmosphereEntry && self.is_terminal_atm(&ev.body));
            self.events.push(ev.clone());
            if terminal {
                return Ok(Some(ev));
            }
        }
        Ok(None)
    }

    /// The distance to body k of the watch list crossing a threshold between the times `bt` (squared distances `bd2`),
    /// at which it turns or the step ends.
    fn crossings(&mut self, env: &mut dyn StepEnv, k: usize, bt: &[f64], bd2: &[f64], found: &mut Vec<TrajectoryEvent>) -> Result<(), DopError> {
        for j in 0..self.thresholds[k].len() {
            let th = self.thresholds[k][j];
            let r2 = th.radius * th.radius;
            let mut p = 0;
            while p + 1 < bt.len() {
                let sa = bd2[p] - r2;
                let sb = bd2[p + 1] - r2;
                let sphere = if th.sphere { Some(th.radius) } else { None };
                if sa > 0.0 && sb <= 0.0 && th.inward.is_some() {
                    let tr = self.bisect(env, k, bt[p], bt[p + 1], Holds::Gt0, Some(r2))?;
                    found.push(self.make(env, th.inward.unwrap(), tr, k, sphere)?);
                } else if sa <= 0.0 && sb > 0.0 && th.outward.is_some() {
                    let tr = self.bisect(env, k, bt[p], bt[p + 1], Holds::Le0, Some(r2))?;
                    found.push(self.make(env, th.outward.unwrap(), tr, k, sphere)?);
                }
                p += 1;
            }
        }
        Ok(())
    }

    /// True only if r . v from `body` keeps the strict sign it has at both ends of the step (g0, g1) at the nodes between
    /// them, so that they need not be computed. The craft is known there; the body is put on the straight line between its
    /// ends, which its acceleration bound A says is off by at most A h^2 / 8 in position and A h / 2 in velocity.
    /// `off`: how far the craft may be from node_y, in position and velocity.
    fn no_extremum(&self, body: usize, h: f64, g0: f64, g1: f64, off: [f64; 2]) -> bool {
        let a = self.accel[body];
        if !(g0 > 0.0 && g1 > 0.0 || g0 < 0.0 && g1 < 0.0) || !(a < f64::INFINITY) {
            return false;
        }
        // Plus far more than rounding: of the times (1e-7 s), the positions (1e-3 m) and the velocities.
        let er = 0.125 * a * h * h + 1.0 + off[0];
        let ev = 0.5 * a * h + 1e-3 + off[1];
        let o = 3 * body;
        let (p0, p1, v0, v1) = (&self.from.pos[o..o + 3], &self.to.pos[o..o + 3], &self.from.vel[o..o + 3], &self.to.vel[o..o + 3]);
        for i in 1..NODES {
            let f = i as f64 / NODES as f64;
            let y = &self.node_y[i];
            let (mut g, mut r, mut v) = (0.0, 0.0, 0.0);
            for j in 0..3 {
                let x = y[j] - (p0[j] + f * (p1[j] - p0[j]));
                let u = y[3 + j] - (v0[j] + f * (v1[j] - v0[j]));
                g += x * u;
                r += x.abs();
                v += u.abs();
            }
            let off = r * ev + v * er + er * ev + 1e-12 * r * v;
            if !(if g0 > 0.0 { g > off } else { g < -off }) {
                return false;
            }
        }
        true
    }

    fn is_terminal_atm(&self, id: &str) -> bool {
        let k = self.ids.iter().position(|x| x == id).unwrap();
        for x in &self.thresholds[k] {
            if x.inward == Some(EventKind::AtmosphereEntry) {
                return x.outward.is_none();
            }
        }
        false
    }

    fn bisect(&mut self, env: &mut dyn StepEnv, k: usize, a: f64, b: f64, holds: Holds, r2: Option<f64>) -> Result<f64, DopError> {
        let mut lo = a;
        let mut hi = b;
        for _ in 0..BISECT_MAX {
            let mid = lo + (hi - lo) * 0.5;
            if !(mid > lo && mid < hi) {
                break;
            }
            env.interp(mid, &mut self.sc)?;
            self.relative(env, k, mid);
            let f = match r2 {
                None => self.rv(),
                Some(r2) => self.d2() - r2,
            };
            let ok = match holds {
                Holds::Lt0 => f < 0.0,
                Holds::Gt0 => f > 0.0,
                Holds::Le0 => f <= 0.0,
            };
            if ok {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        Ok(hi)
    }

    fn d2_at(&mut self, env: &mut dyn StepEnv, k: usize, t: f64) -> Result<f64, DopError> {
        env.interp(t, &mut self.sc)?;
        self.relative(env, k, t);
        Ok(self.d2())
    }

    fn relative(&mut self, env: &mut dyn StepEnv, k: usize, t: f64) {
        env.body_state(self.watch[k], t, &mut self.bs);
        self.subtract();
    }

    fn subtract(&mut self) {
        for j in 0..6 {
            self.rel[j] = self.sc[j] - self.bs[j];
        }
    }

    fn rv(&self) -> f64 {
        let r = &self.rel;
        r[0] * r[3] + r[1] * r[4] + r[2] * r[5]
    }

    fn d2(&self) -> f64 {
        let r = &self.rel;
        r[0] * r[0] + r[1] * r[1] + r[2] * r[2]
    }

    fn make(&mut self, env: &mut dyn StepEnv, kind: EventKind, t: f64, k: usize, sphere: Option<f64>) -> Result<TrajectoryEvent, DopError> {
        if self.in_step {
            env.interp(t, &mut self.sc)?;
        }
        self.relative(env, k, t);
        let r = self.rel;
        let distance = self.d2().sqrt();
        let speed = (r[3] * r[3] + r[4] * r[4] + r[5] * r[5]).sqrt();
        Ok(TrajectoryEvent { kind, t, body: self.ids[k].clone(), distance, altitude: distance - self.radii[k], speed, rel: r, mass: self.sc[6], sphere })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// On a circular orbit, for steps up to a radian (the integrator takes a tenth low over the Moon, half elsewhere).
    #[test]
    fn hermite_nodes_are_as_near_as_they_say() {
        let (r, w) = (1838e3, 8.9e-4);
        let at = |t: f64| {
            let (s, c) = crate::dmath::sincos(w * t);
            let (v, a) = (r * w, r * w * w);
            ([r * c, r * s, 0.0, -v * s, v * c, 0.0, 1.0], [-v * s, v * c, 0.0, -a * c, -a * s, 0.0, 0.0])
        };
        for turn in [0.01, 0.1, 0.5, 1.0] {
            let h = turn / w;
            let ((y0, f0), (y1, f1)) = (at(0.0), at(h));
            let mut y = [[0.0; 7]; NODES + 1];
            let off = hermite_nodes([&y0, &f0, &y1, &f1], h, &mut y);
            for i in 1..NODES {
                let e = at(h * i as f64 / NODES as f64).0;
                let d = |a: usize| (a..a + 3).map(|j| (y[i][j] - e[j]) * (y[i][j] - e[j])).sum::<f64>().sqrt();
                assert!(d(0) < 0.1 * off[0] + 1e-6 && d(3) < 0.2 * off[1] + 1e-9, "{turn} rad, node {i}: {} m of {}, {} m/s of {}", d(0), off[0], d(3), off[1]);
            }
        }
    }
}
