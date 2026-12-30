//! Which points of a flight are kept for drawing it: a fixed number per integrator step, or by how much the path turns
//! (`Sampling::ByTurn`), so that a low orbit, a flyby or a capture gets many and a leg between planets few. Observing only:
//! the steps, the events and the result are the same whatever is kept.

use crate::mission::engine::{halve, STRIDE, THINNED_SAMPLES};

/// How the drawn samples of a flight are taken.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Sampling {
    /// This many points of the dense output a step, evenly.
    PerStep(u32),
    /// Where the pull on the craft has changed by `turn` of itself (for a circular orbit: where it has gone round by that angle,
    /// rad), and never so far apart that the cubic through two samples misses the path by more than ERROR. Past `cap` samples
    /// `turn` is doubled and the ones no longer needed are dropped, up to MOST_TURN: a flight of years in low orbit keeps some
    /// 30 a revolution, however many that is.
    ByTurn { turn: f64, cap: usize },
}

impl Sampling {
    /// "12": per step; "turn 0.03 15000": by turn. Anything else: 12 per step, as ever.
    pub fn parse(s: &str) -> Sampling {
        let mut f = s.split(' ');
        if f.next() == Some("turn") {
            if let (Some(Ok(turn)), Some(Ok(cap))) = (f.next().map(str::parse::<f64>), f.next().map(str::parse::<usize>)) {
                if turn > 0.0 && turn <= MOST_TURN && cap >= 16 {
                    return Sampling::ByTurn { turn, cap };
                }
            }
        }
        Sampling::PerStep(s.parse().unwrap_or(12).max(1))
    }
}

impl From<u32> for Sampling {
    fn from(n: u32) -> Sampling {
        Sampling::PerStep(n)
    }
}

/// The farthest the pull turns between two samples, rad: a cubic between them is within 60 m of a low orbit.
pub const MOST_TURN: f64 = 0.24;
/// The farthest the cubic Hermite through two samples may be from the path, m, as estimated (`miss`): MOST_TURN's in a low orbit, so that
/// it adds nothing to one flown for years. Measured: 70 m. At 1000 a cruise was 1.4 km off for 10% fewer samples.
pub const ERROR: f64 = 60.0;
/// Points inside one step, at most.
const MOST_PIECES: f64 = 64.0;

/// Where the quintic through a step's ends is estimated to be nearer to the path than this, m, it stands in for the dense output,
/// which costs the integrator three evaluations more (#281).
const QUINTIC_ERROR: f64 = 1.0;

/// How far the cubic through the ends of a stretch of `h` seconds is from the path about its middle, where the position's fourth
/// derivative is `d4`.
fn miss(d4: f64, h: f64) -> f64 {
    d4 * (h * h) * (h * h) / 384.0
}

fn norm(x: f64, y: f64, z: f64) -> f64 {
    (x * x + y * y + z * z).sqrt()
}

/// A stretch between two samples: how much the pull changes in it, and the largest fourth derivative of the position.
#[derive(Clone, Copy, Default)]
struct Stretch {
    c: f64,
    d4: f64,
    /// It starts where the pull jumps (a burn starts or ends) or the mass does: its first sample stays.
    edge: bool,
}

/// The state at the share `s` of a step of `h` seconds, on the quintic through its ends (positions, velocities and pulls).
fn quintic(ends: [&[f64]; 4], h: f64, s: f64) -> [f64; 7] {
    let [y0, f0, y1, f1] = ends;
    let mut y = [0.0; 7];
    for k in 0..3 {
        let (v0, v1, a0, a1) = (y0[k + 3] * h, y1[k + 3] * h, f0[k + 3] * h * h, f1[k + 3] * h * h);
        // p = y0 + v0 s + a0 s^2 / 2 + s^3 (c3 + c4 s + c5 s^2)
        let d = y1[k] - y0[k] - v0 - a0 / 2.0;
        let e = v1 - v0 - a0;
        let g = a1 - a0;
        let c3 = 10.0 * d - 4.0 * e + g / 2.0;
        let c4 = -15.0 * d + 7.0 * e - g;
        let c5 = 6.0 * d - 3.0 * e + g / 2.0;
        y[k] = y0[k] + s * (v0 + s * (a0 / 2.0 + s * (c3 + s * (c4 + s * c5))));
        y[k + 3] = (v0 + s * (a0 + s * (3.0 * c3 + s * (4.0 * c4 + s * 5.0 * c5)))) / h;
    }
    y[6] = y0[6] + s * (y1[6] - y0[6]);
    y
}

/// Takes a flight's samples by turn as its steps come.
pub struct ByTurn {
    turn: f64,
    cap: usize,
    /// Per sample but the last: the stretch before it (the first: nothing).
    before: Vec<Stretch>,
    /// The end of the last step, not kept yet: only if the next step does not go on much as before.
    held: Option<([f64; STRIDE], Stretch)>,
    burning: bool,
    /// The last sample's time, and how many went out in a preview's earlier slices.
    last: f64,
    sent: usize,
    /// Thinned again at more samples than this.
    limit: usize,
}

fn record(t: f64, y: &[f64]) -> [f64; STRIDE] {
    let mut r = [0.0; STRIDE];
    r[0] = t;
    r[1..].copy_from_slice(&y[..STRIDE - 1]);
    r
}

impl ByTurn {
    pub fn new(turn: f64, cap: usize) -> ByTurn {
        ByTurn { turn, cap, before: Vec::new(), held: None, burning: false, last: f64::NEG_INFINITY, sent: 0, limit: cap }
    }

    fn put(&mut self, out: &mut Vec<f64>, r: &[f64; STRIDE], s: Stretch) {
        if !(r[0] > self.last) {
            return;
        }
        self.last = r[0];
        // (The start of the flight is there already.)
        if self.before.is_empty() && !out.is_empty() {
            self.before.push(Stretch::default());
        }
        out.extend_from_slice(r);
        self.before.push(s);
    }

    /// A step from t0 to t1 with these ends (Dop853::ends). `interp`: the dense output, asked for only where points inside are kept and
    /// the ends don't give them.
    pub fn step(&mut self, out: &mut Vec<f64>, t0: f64, t1: f64, ends: [&[f64]; 4], burning: bool, mut interp: impl FnMut(f64, &mut [f64; 7]) -> bool, points: &mut Vec<f64>) {
        let [y0, f0, y1, f1] = ends;
        let h = t1 - t0;
        let a = norm(f0[3], f0[4], f0[5]).max(norm(f1[3], f1[4], f1[5]));
        let c = if a > 0.0 { norm(f1[3] - f0[3], f1[4] - f0[4], f1[5] - f0[5]) / a } else { 0.0 };
        // Of a pull that goes round evenly; and as its mean over the step differs from that of its ends.
        let bow = |k: usize| (f0[k] + f1[k]) / 2.0 - (y1[k] - y0[k]) / h;
        let d4 = (a * c * c).max(12.0 * norm(bow(3), bow(4), bow(5))) / (h * h);
        if self.last == f64::NEG_INFINITY {
            self.last = t0;
        }
        let edge = burning != self.burning || self.held.is_some_and(|(r, _)| r[0] != t0 || r[7] != y0[6]);
        self.burning = burning;
        let mut pieces = (c / self.turn).max((miss(d4, h) / ERROR).sqrt().sqrt()).ceil().clamp(1.0, MOST_PIECES);
        let end = record(t1, y1);
        if let Some((r, s)) = self.held.take() {
            let whole = Stretch { c: s.c + c, d4: s.d4.max(d4), edge: s.edge };
            if pieces == 1.0 && !edge && whole.c <= self.turn && miss(whole.d4, t1 - self.last) <= ERROR {
                self.held = Some((end, whole));
                return;
            }
            self.put(out, &r, s);
        }
        let smooth = !burning && c < 0.5 && d4 * (h * h) * (h * h) * c * c / 46080.0 < QUINTIC_ERROR;
        let mut worst = d4;
        loop {
            points.clear();
            for i in 1..pieces as u32 {
                let share = i as f64 / pieces;
                let ti = t0 + h * share;
                let mut y = [0.0; 7];
                if smooth {
                    y = quintic(ends, h, share);
                } else if !interp(ti, &mut y) {
                    // (A burn's frame is undefined inside the step: nothing to draw there, and the replay finds it itself.)
                    continue;
                }
                points.extend_from_slice(&record(ti, &y));
            }
            // The pull may change more in one part of the step than over all of it (leaving a planet): from its means over the pieces.
            if smooth || points.len() != (pieces as usize - 1) * STRIDE || pieces < 3.0 || pieces >= MOST_PIECES {
                break;
            }
            let hp = h / pieces;
            let v = |i: usize, k: usize| if i == 0 { y0[k] } else if i == pieces as usize { y1[k] } else { points[(i - 1) * STRIDE + 1 + k] };
            for i in 1..pieces as usize - 1 {
                let d = |k: usize| (v(i + 2, k) - 3.0 * v(i + 1, k) + 3.0 * v(i, k) - v(i - 1, k)) / (hp * hp * hp);
                worst = worst.max(norm(d(3), d(4), d(5)));
            }
            let need = pieces * (miss(worst, hp) / ERROR).sqrt().sqrt();
            if need <= pieces {
                break;
            }
            pieces = (1.1 * need).ceil().min(MOST_PIECES);
        }
        let part = Stretch { c: c / pieces, d4: worst, edge: false };
        for (i, x) in points.chunks_exact(STRIDE).enumerate() {
            let mut r = [0.0; STRIDE];
            r.copy_from_slice(x);
            self.put(out, &r, Stretch { edge: edge && i == 0, ..part });
        }
        self.held = Some((end, Stretch { edge: edge && points.is_empty(), ..part }));
        if self.sent + self.before.len() > self.limit && self.turn < MOST_TURN {
            self.thin(out);
            self.limit = self.cap.max(self.sent + self.before.len() + self.cap / 4);
        }
        // (engine.rs FULL_SAMPLES: a burn whose frame chatters.)
        if out.len() > THINNED_SAMPLES * STRIDE {
            halve(out, 1);
            self.before.clear();
        }
    }

    /// The end reached so far becomes a sample.
    pub fn finish(&mut self, out: &mut Vec<f64>) {
        if let Some((r, s)) = self.held.take() {
            self.put(out, &r, s);
        }
    }

    /// The samples so far are taken away (a preview's slice is sent): the next ones start a new list.
    pub fn taken(&mut self) {
        self.sent += self.before.len();
        self.before.clear();
    }

    /// Twice the turn between samples.
    fn thin(&mut self, out: &mut Vec<f64>) {
        self.turn = (2.0 * self.turn).min(MOST_TURN);
        let n = self.before.len();
        if n < 3 {
            return;
        }
        let first = out.len() / STRIDE - n;
        let time = |out: &[f64], i: usize| out[(first + i) * STRIDE];
        let put = |out: &mut [f64], from: usize, to: usize| out.copy_within((first + from) * STRIDE..(first + from + 1) * STRIDE, (first + to) * STRIDE);
        // Sample i - 1 goes when the stretches on both sides of it may be one; the first and the last stay.
        let mut kept = 0;
        let mut open = self.before[1];
        for i in 2..n {
            let s = self.before[i];
            let whole = Stretch { c: open.c + s.c, d4: open.d4.max(s.d4), edge: open.edge };
            if !s.edge && whole.c <= self.turn && miss(whole.d4, time(out, i) - time(out, kept)) <= ERROR {
                open = whole;
                continue;
            }
            kept += 1;
            put(out, i - 1, kept);
            self.before[kept] = open;
            open = s;
        }
        kept += 1;
        put(out, n - 1, kept);
        self.before[kept] = open;
        out.truncate((first + kept + 1) * STRIDE);
        self.before.truncate(kept + 1);
    }
}
