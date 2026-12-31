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
    pub small: Option<SmallBody>,
}

/// A moon on a given path (small_moons.rs). It counts within `reach` of its planet, where it pulls. No step there is seen from it
/// at fewer than NODES places, nor, near its orbit, at fewer than SMALL_NODES to its time around the planet: a craft goes past it in
/// seconds, inside a step made for the planet.
#[derive(Clone, Copy, Debug)]
pub struct SmallBody {
    pub planet: usize,
    pub reach: f64,
    pub period: f64,
    /// More than its acceleration about the planet ever is.
    pub accel: f64,
}
const SMALL_NODES: f64 = 48.0;

#[derive(Clone, Copy, PartialEq)]
enum Holds {
    Lt0,
    Gt0,
    Le0,
}
impl Holds {
    fn at(self, f: f64) -> bool {
        match self {
            Holds::Lt0 => f < 0.0,
            Holds::Gt0 => f > 0.0,
            Holds::Le0 => f <= 0.0,
        }
    }
}

/// How near an event `close_in` gets, s: 7 mm of a low orbit around the Earth. A time in a flight has bits of 1.2e-7 s.
const CLOSE: f64 = 1e-6;

/// Where f, smooth, stops holding between t[0], where it does, and t[1], where it does not, by the secant through the ends of
/// what is left (with the Illinois rule), and by halves if that is slow. `f` are its values there; `at` gives a value and
/// whether it holds. At the time returned it does not, and it did at most CLOSE before.
fn close_in(t: [f64; 2], f: [f64; 2], mut at: impl FnMut(f64) -> Result<(f64, bool), DopError>) -> Result<f64, DopError> {
    let ([mut lo, mut hi], [mut flo, mut fhi]) = (t, f);
    let mut kept = 0; // the end that stayed last time: -1 lo, 1 hi
    let mut half = 0.5 * (hi - lo); // what must be left after three more looks
    for n in 1..=BISECT_MAX {
        let w = hi - lo;
        if w <= CLOSE {
            break;
        }
        let mut x = lo + w * (flo / (flo - fhi));
        if n % 3 == 0 {
            if w > half {
                x = lo + 0.5 * w;
            }
            half = 0.5 * w;
        }
        // Never nearer to an end than half of CLOSE: next to the event, the look after puts the other end there.
        x = x.max(lo + 0.5 * CLOSE).min(hi - 0.5 * CLOSE);
        if !(x > lo && x < hi) {
            x = lo + 0.5 * w;
        }
        let (fx, holds) = at(x)?;
        if holds {
            (lo, flo) = (x, fx);
            if kept == 1 {
                fhi *= 0.5;
            }
            kept = 1;
        } else {
            (hi, fhi) = (x, fx);
            if kept == -1 {
                flo *= 0.5;
            }
            kept = -1;
        }
    }
    Ok(hi)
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
    /// Per body watched: what a small moon needs, and where it was last looked up (at the end of a step, where the next starts).
    small: Vec<Option<(SmallBody, u64, [f64; 6])>>,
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
    /// The search of physics model 6. It looks at the nodes of a step by hermite_nodes first, which costs the integrator
    /// nothing: the dense output, three evaluations, is then only worked out for steps in which something may happen. And it
    /// closes in on an event by `close_in`, to CLOSE of time, instead of by halves to the last bit.
    pub quick: bool,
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
            small: Vec::new(),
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
            quick: false,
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
            f.small.push(b.small.map(|s| (s, u64::MAX, [0.0; 6])));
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
        let mut dense = !self.quick;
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
            if self.small[k].is_some() {
                self.small_step(env, k, if dense { [0.0; 2] } else { off }, &mut found)?;
                continue;
            }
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
            let mut bodies = [[0.0; 6]; NODES];
            for i in 1..NODES {
                env.body_state(self.watch[k], self.node_t[i], &mut bodies[i]);
            }
            if !dense {
                // With the body where it is, `off` alone may be small enough.
                if self.no_sign_change(&bodies, g[0], g[NODES], off) {
                    self.crossings(env, k, &[t_prev, t], &ends, &mut found)?;
                    continue;
                }
                for i in 1..NODES {
                    env.interp(self.node_t[i], &mut self.node_y[i])?;
                }
                (dense, off) = (true, [0.0; 2]);
            }
            for i in 1..NODES {
                self.sc = self.node_y[i];
                self.bs = bodies[i];
                self.subtract();
                g[i] = self.rv();
            }
            let node_t = self.node_t;
            self.turns(env, k, &node_t, &g, ends, &mut found)?;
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

    /// The extrema of the distance to body k of the watch list in the step, from r . v (`g`) at the times `nodes` (the step's ends
    /// among them, with the squared distances `ends`), and the thresholds it crosses between them.
    fn turns(&mut self, env: &mut dyn StepEnv, k: usize, nodes: &[f64], g: &[f64], ends: [f64; 2], found: &mut Vec<TrajectoryEvent>) -> Result<(), DopError> {
        let t = nodes[nodes.len() - 1];
        let mut bt: Vec<f64> = vec![nodes[0]];
        let mut bd2: Vec<f64> = vec![ends[0]];
        for i in 0..nodes.len() - 1 {
            let a = g[i];
            let b = g[i + 1];
            let is_min = a < 0.0 && b >= 0.0;
            let is_max = a > 0.0 && b <= 0.0;
            if !is_min && !is_max {
                continue;
            }
            let (na, nb) = (nodes[i], nodes[i + 1]);
            let tr = self.find(env, k, [na, nb], [a, b], if is_min { Holds::Lt0 } else { Holds::Gt0 }, None)?;
            found.push(self.make(env, if is_min { EventKind::Periapsis } else { EventKind::Apoapsis }, tr, k, None)?);
            if tr > bt[bt.len() - 1] && tr < t {
                bt.push(tr);
                bd2.push(self.d2()); // at tr, where make has just been
            }
        }
        bt.push(t);
        bd2.push(ends[1]);
        self.crossings(env, k, &bt, &bd2, found)
    }

    /// The step as seen from body k of the watch list, a small moon. `off`: as in no_extremum.
    fn small_step(&mut self, env: &mut dyn StepEnv, k: usize, off: [f64; 2], found: &mut Vec<TrajectoryEvent>) -> Result<(), DopError> {
        let (s, at, was) = self.small[k].expect("a small moon");
        let (t0, t1) = (self.node_t[0], self.node_t[NODES]);
        // The nearest the craft comes to the planet, on the straight line between the ends of the step.
        let from = |y: &[f64; 7], b: &States| -> [f64; 3] { std::array::from_fn(|j| y[j] - b.pos[3 * s.planet + j]) };
        let (a, b) = (from(&self.node_y[0], &self.from), from(&self.node_y[NODES], &self.to));
        let (mut ab, mut len2) = (0.0, 0.0);
        for j in 0..3 {
            let d = b[j] - a[j];
            ab -= a[j] * d;
            len2 += d * d;
        }
        let f = if len2 > 0.0 { (ab / len2).max(0.0).min(1.0) } else { 0.0 };
        let mut near2 = 0.0;
        for j in 0..3 {
            let x = a[j] + f * (b[j] - a[j]);
            near2 += x * x;
        }
        if !(near2 < s.reach * s.reach) {
            return Ok(());
        }
        let mut moon = [was, [0.0; 6]];
        if at != t0.to_bits() {
            env.body_state(self.watch[k], t0, &mut moon[0]);
        }
        env.body_state(self.watch[k], t1, &mut moon[1]);
        self.small[k] = Some((s, t1.to_bits(), moon[1]));
        let (mut ge, mut ends) = ([0.0; 2], [0.0; 2]);
        for (e, i) in [(0, 0), (1, NODES)] {
            self.sc = self.node_y[i];
            self.bs = moon[e];
            self.subtract();
            ge[e] = self.rv();
            ends[e] = self.d2();
        }
        let h = t1 - t0;
        let orbit2: f64 = (0..3).map(|j| moon[0][j] - self.from.pos[3 * s.planet + j]).map(|x| x * x).sum();
        let most = if near2 < 9.0 * orbit2 { (h / (s.period / SMALL_NODES)).ceil() } else { 0.0 };
        let n = NODES.max(most as usize);
        if n == NODES {
            let [m0, m1] = &moon;
            if self.keeps_sign(s.accel + self.accel[s.planet], [&m0[..3], &m1[..3], &m0[3..], &m1[3..]], h, ge[0], ge[1], off) {
                return self.crossings(env, k, &[t0, t1], &ends, found);
            }
        }
        let mut nodes = Vec::with_capacity(n + 1);
        let mut g = Vec::with_capacity(n + 1);
        for i in 0..=n {
            if i == 0 || i == n {
                nodes.push(if i == 0 { t0 } else { t1 });
                g.push(ge[(i == n) as usize]);
                continue;
            }
            let t = t0 + (h * i as f64) / n as f64;
            env.interp(t, &mut self.sc)?;
            self.relative(env, k, t);
            nodes.push(t);
            g.push(self.rv());
        }
        self.turns(env, k, &nodes, &g, ends, found)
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
                    let tr = self.find(env, k, [bt[p], bt[p + 1]], [sa, sb], Holds::Gt0, Some(r2))?;
                    found.push(self.make(env, th.inward.unwrap(), tr, k, sphere)?);
                } else if sa <= 0.0 && sb > 0.0 && th.outward.is_some() {
                    let tr = self.find(env, k, [bt[p], bt[p + 1]], [sa, sb], Holds::Le0, Some(r2))?;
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
        let o = 3 * body;
        self.keeps_sign(self.accel[body], [&self.from.pos[o..o + 3], &self.to.pos[o..o + 3], &self.from.vel[o..o + 3], &self.to.vel[o..o + 3]], h, g0, g1, off)
    }

    /// no_extremum for a body with the acceleration bound `a`; `body`: its positions at the ends, then its velocities.
    fn keeps_sign(&self, a: f64, body: [&[f64]; 4], h: f64, g0: f64, g1: f64, off: [f64; 2]) -> bool {
        if !(g0 > 0.0 && g1 > 0.0 || g0 < 0.0 && g1 < 0.0) || !(a < f64::INFINITY) {
            return false;
        }
        // Plus far more than rounding: of the times (1e-7 s), the positions (1e-3 m) and the velocities.
        let er = 0.125 * a * h * h + 1.0 + off[0];
        let ev = 0.5 * a * h + 1e-3 + off[1];
        let [p0, p1, v0, v1] = body;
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

    /// no_extremum with the body's own states at the nodes.
    fn no_sign_change(&self, bodies: &[[f64; 6]; NODES], g0: f64, g1: f64, off: [f64; 2]) -> bool {
        let (er, ev) = (1.0 + off[0], 1e-3 + off[1]);
        (g0 > 0.0 && g1 > 0.0 || g0 < 0.0 && g1 < 0.0)
            && (1..NODES).all(|i| {
                let (mut g, mut r, mut v) = (0.0, 0.0, 0.0);
                for j in 0..3 {
                    let x = self.node_y[i][j] - bodies[i][j];
                    let u = self.node_y[i][3 + j] - bodies[i][3 + j];
                    g += x * u;
                    r += x.abs();
                    v += u.abs();
                }
                let off = r * ev + v * er + er * ev + 1e-12 * r * v;
                if g0 > 0.0 { g > off } else { g < -off }
            })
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

    /// When r . v from body k (or the squared distance less r2) stops being what `holds` says, between the times `t`, at which
    /// it is `f`: it holds at the first and not at the second. It no longer holds at the time returned.
    fn find(&mut self, env: &mut dyn StepEnv, k: usize, t: [f64; 2], f: [f64; 2], holds: Holds, r2: Option<f64>) -> Result<f64, DopError> {
        if self.quick {
            close_in(t, f, |t| {
                env.interp(t, &mut self.sc)?;
                self.relative(env, k, t);
                let f = r2.map_or_else(|| self.rv(), |r2| self.d2() - r2);
                Ok((f, holds.at(f)))
            })
        } else {
            self.bisect(env, k, t[0], t[1], holds, r2)
        }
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
            if holds.at(f) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        Ok(hi)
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

    #[test]
    fn close_in_finds_what_halving_finds() {
        let (mut looks, mut most, n) = (0, 0, 2000);
        for i in 0..n {
            let (s, c) = crate::dmath::sincos(i as f64);
            let t0 = 8.5e8 + 1e3 * i as f64;
            let w = [1.0, 10.0, 100.0, 1e3, 1e4, 1e5][i as usize % 6]; // up to a day or so
            let root = t0 + w * (0.5 + 0.499 * s);
            let bend = 0.9 * c / w; // never turns inside
            let flip = if i % 2 == 0 { 1.0 } else { -1.0 };
            let f = |t: f64| flip * 1e9 * (t - root) * (1.0 + bend * (t - root)) / w;
            let holds = if flip > 0.0 { Holds::Lt0 } else { Holds::Gt0 };
            let ends = [t0, t0 + w];
            assert!(holds.at(f(ends[0])) && !holds.at(f(ends[1])));
            let mut used = 0;
            let t = close_in(ends, ends.map(f), |t| {
                used += 1;
                Ok((f(t), holds.at(f(t))))
            })
            .unwrap();
            assert!(!holds.at(f(t)) && (t - root).abs() <= CLOSE + 2.4e-7, "{i}: {} s off", t - root);
            (looks, most) = (looks + used, most.max(used));
        }
        println!("{} looks on average, {most} at most", looks as f64 / n as f64);
        assert!(looks < 10 * n && most <= 40);
    }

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

    /// Model 6's search finds the events of the older one, on random orbits around every planet and big moon: both look at
    /// the same steps. FAR_EVERY=1 flies many more.
    #[test]
    fn the_quick_search_finds_the_same_events() {
        use crate::spacecraft::{propagate, Ephemeris, PropagateOptions, StepView};
        let d = crate::mission::mdata::MissionData::parse(crate::data::MISSION_JSON);
        let w = crate::data::world();
        let (mut eph, mut fm) = crate::data::ephemeris(&w, None, None).unwrap();
        eph.ensure_chunk(0);
        fm.fly_model(crate::spacecraft::FINE_FIELD_MODEL);
        let wb = crate::mission::replay::finder_bodies(&d, &eph, crate::spacecraft::FINE_FIELD_MODEL);
        let spheres = crate::mission::sandbox::sandbox_spheres(&d, &w.initial);
        let mut seed = 7u32;
        let mut rnd = || {
            seed = seed.wrapping_mul(1103515245).wrapping_add(12345);
            (seed >> 8) as f64 / 16777216.0
        };
        let around = ["earth", "moon", "mars", "venus", "jupiter", "io", "ganymede", "saturn", "titan", "neptune"].map(|b| w.body(b));
        let flights = if std::env::var("FAR_EVERY").is_ok() { 3000 } else { 150 };
        let (mut events, mut near, mut worst) = (0, 0, 0.0f64);
        for n in 0..flights {
            let c = around[n % around.len()];
            let t0 = 5e6 * rnd();
            let r = d.bodies[c].reference_radius * (1.05 + 20.0 * rnd() * rnd() * rnd());
            let v = (w.gm[c] / r).sqrt() * (if n % 3 == 0 { 1.0 } else { 0.8 + 0.7 * rnd() });
            let ((s, u), (si, ci)) = (crate::dmath::sincos(6.28 * rnd()), crate::dmath::sincos(3.14 * rnd()));
            let mut y = [0.0; 7];
            Ephemeris::body_state(&mut eph, c, t0, &mut y[..6]);
            for (y, x) in y.iter_mut().zip([r * u, r * s, 0.0, -v * s * ci, v * u * ci, v * si]) {
                *y += x;
            }
            y[6] = 1000.0;
            let mut finders = [false, true].map(|quick| {
                let mut f = EventFinder::new(&wb, None, &spheres, true).unwrap();
                f.quick = quick;
                f
            });
            let mut steps = 0;
            let mut on_step = |v: &mut StepView<'_, '_, crate::cheb::ChebEphemeris>| {
                steps += 1;
                let ends = finders.each_mut().map(|f| {
                    let (t, t_prev) = (v.t(), v.t_prev());
                    f.step(v, t, t_prev).unwrap().is_some()
                });
                assert_eq!(ends[0], ends[1], "flight {n}: one ends");
                !ends[0] && steps < 300
            };
            propagate(&mut eph, &mut fm, &y, t0, t0 + 4e6, &[], &PropagateOptions { rtol: 1e-10, dry_mass: 0.0 }, Some(&mut on_step)).unwrap();
            // By body: events of two bodies at the same moment may change places.
            let [a, b] = finders.map(|mut f| {
                f.events.sort_by(|x, y| x.body.cmp(&y.body));
                f.events
            });
            assert_eq!(a.len(), b.len(), "flight {n}");
            for (a, b) in a.iter().zip(&b) {
                assert_eq!((a.kind, &a.body), (b.kind, &b.body), "flight {n} at {}", a.t);
                // Far from a planet a step can outlast an orbit of its inner moons: of several turns in a quarter of a step
                // either search finds one, and it means nothing to the flight. How near a pass is, not when, is the measure:
                // a nearly circular orbit has no sharp apsides (2 in 280,000 differ by 0.3 and 22 m for that reason).
                if a.distance < 5e9 {
                    near += 1;
                    worst = worst.max((a.distance - b.distance).abs());
                }
            }
            events += a.len();
        }
        println!("{events} events of {flights} flights, {near} within 5e9 m: those at most {worst:.1e} m apart");
        assert!(near > 20 * flights && worst < if flights > 1000 { 30.0 } else { 0.05 }, "{near} events, {worst}");
    }
}
