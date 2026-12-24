//! Burn execution errors (issue #165). A flight-plan burn is flown with a
//! cutoff-timing error and a pointing error drawn from a deterministic
//! generator. The commanded values stay as the player typed them; only the
//! burn handed to the propagator changes. What seeds the generator depends on
//! the physics model the PLAN was made with:
//!
//!   model 4 and later (issues #202, #205): the burn's own seed, a random
//!     64-bit number the game created when its clock reached the ignition and
//!     stored in the plan (PlanBurn::seed). The error depends on the seed and
//!     the engine class, not on the commanded values. A burn without a seed has
//!     not been flown yet and flies exactly as commanded.
//!   model 3 and earlier, in builds of model 3 and later: a hash of the burn's
//!     exact commanded values, its index and the plan's mission context
//!     (scheme 1, below). Kept forever, so every plan of those models replays
//!     bit for bit. (The model-2 builds flew no errors: MissionData::as_recorded.)
//!
//!   model 5 and later: the seed, as in model 4; only the sizes of the errors and
//!     how they act on the burn differ (below).
//!
//! The two meet: the generator of both starts from one u64, so a model-3 plan
//! with each burn's hash stored as its seed (model3_seeds) is a model-4 flight
//! with the very same errors.
//!
//! EXACT SPECIFICATION (bit-identical in wasm and native: integer operations,
//! then only + - * / sqrt on f64, in the order written, no FMA):
//!
//! mix(z) (the SplitMix64 finaliser, wrapping u64 arithmetic):
//!   z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
//!   z = (z ^ (z >> 27)) * 0x94d049bb133111eb
//!   z ^ (z >> 31)
//! absorb(h, w) = mix((h + 0x9e3779b97f4a7c15) ^ w).
//! SCHEME 1 (model 3): the generator's state is a hash h.
//! Words absorbed, starting from h = SEED (0x73656e6469740001, "sendit" and
//! scheme 1), each f64 as its IEEE-754 bit pattern, each string as its byte
//! length then one word per UTF-8 byte:
//!   1. the mission context: the epoch; then for a state start 0, the centre
//!      id and the six state components; for a launch start the ascent code
//!      (1 delivered, 2 vehicle, 3 direct), the site id, the number of
//!      parameters and each parameter;
//!   2. the burn: its index in plan.burns, start, duration, stage
//!      (burn_stage), engine, the three direction components as given, and
//!      the frame (0 inertial; 1 then the body id for orbital);
//!   (a display sample of the map's error band draws nothing: see sample_draws).
//! SCHEME 2 (model 4): the generator's state h is the burn's seed itself.
//! Generator (both): SplitMix64 with state h: next() = mix(state += 0x9e3779b97f4a7c15).
//! uniform() = (next() >> 11) as f64 * 2^-53, in [0, 1).
//! gauss() = ((u1 + u2) + (u3 + u4) - 2) * sqrt(3): the Irwin-Hall sum of
//!   four uniforms, unit variance, bounded at ±2 sqrt(3) (±3.46 σ). Chosen over
//!   Box-Muller because it needs no logarithm or cosine, only additions and one
//!   multiplication, and because a bounded error cannot produce an absurd burn.
//! Draws in order: g_t (cutoff), g_a, g_b (pointing about two axes).
//!
//! MODEL 5 (BURN_ERRORS; the sizes and their sources: docs/burn-errors.md). Two kinds of engine: solid (cannot be shut
//! down: throttleable false) and liquid (all others), each with σc (s), σv (a share of the delta-v) and σθ. Applied to a
//! burn of thrust T, specific impulse I, duration D:
//!   k = 1 + σv g_t; T' = T k, I' = I k: the same mass flow, so the same propellant and burn time, and by the rocket
//!   equation a delta-v of exactly k times the burn's. A solid flies this alone (σc = 0): its total impulse varies, and
//!   it always burns all it has.
//!   If σc > 0: dt = max(σc × g_t, -D / 2), then T' = T' × ((D + dt) / D) as in models 3 and 4.
//!   One draw moves both, so along the thrust the 1 sigma error is their sum, T σc / (mass at cutoff) + σv Δv.
//!   Pointing as below, with this σθ.
//!
//! MODELS 3 AND 4, applying it to a burn of engine thrust T, duration D, direction d:
//!   class = the first BURN_DISPERSION class with T < max_thrust (the last
//!   class otherwise); σt, σθ its sigmas.
//!   Cutoff: dt = max(σt × g_t, -D / 2) (a cutoff is never earlier than half
//!   the burn). Engines that cannot be shut down (throttleable false) take
//!   dt = 0. The impulse error T × dt is applied as a thrust factor over the
//!   commanded window, T' = T × ((D + dt) / D): mass flow scales with thrust,
//!   so the propellant used and the rocket-equation Δv are those of a burn of
//!   D + dt at T, while the burn's window (and so the order of burns,
//!   separations and the no-overlap rule) is unchanged.
//!   Pointing: n = |d|, e = d / n; j = the axis of e's smallest |component|
//!   (the first on ties); u = (e × x̂_j) / |e × x̂_j|, v = e × u;
//!   d' = ((e + (σθ g_a) u) + (σθ g_b) v), componentwise in that order (the
//!   propagator normalises it). In the burn's own frame.

use crate::mission::mdata::{BurnErrors, DispersionClass, MissionData};
use crate::mission::plan::{AscentKind, Frame, Plan, Start};
use crate::spacecraft::Burn;

/// First physics model whose builds fly burns with execution errors.
pub const DISPERSION_MODEL: u32 = 3;
/// First physics model whose plans store a seed per flown burn (scheme 2).
pub const SEED_MODEL: u32 = 4;
/// First physics model with the errors of real engines (MissionData::burn_errors); plans of models 3 and 4 keep theirs.
pub const REAL_ERRORS_MODEL: u32 = 5;
pub const SEED: u64 = 0x7365_6e64_6974_0001;
const GOLDEN: u64 = 0x9e37_79b9_7f4a_7c15;
const SQRT3: f64 = 1.7320508075688772;
const TWO_M53: f64 = 1.1102230246251565e-16;

/// What tracking has made out of the errors of the burns flown so far (issue #206; the map's best estimate and its
/// error band, never the scored flight). Which level each burn is at now, and the constants, are the page's
/// (src/app/tracking.ts); what a level knows is `estimate`'s.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Tracking {
    /// Each level leaves this share of the level before's variance.
    pub q: f64,
    /// Per burn, by its index in the plan: the level, or negative: its error is known. A burn past the end has none.
    pub levels: Vec<i32>,
}

/// Which errors a burn list is flown with.
#[derive(Clone, Debug, PartialEq, Default)]
pub enum Dispersion {
    /// Exact commanded values (builds before DISPERSION_MODEL).
    None,
    /// The plan's actual errors (model 4: of the burns flown so far, those with a seed).
    #[default]
    Actual,
    /// The actual errors of the burns before `from`; the burns from `from` on exactly as commanded (for
    /// plans of model 3: in model 4 a burn not yet flown has no seed and flies so by itself; tests and references).
    ExactFrom(usize),
    /// As Actual, but each flown burn with a level in the tracking takes the error tracking makes out (display only).
    Estimate(Tracking),
    /// One sample flight of the map's error band (display only): run `run` of the `runs`-run design (sample_draws).
    /// Every burn from `from` on takes its whole error from it, except a flown one with a level in `known`: that
    /// takes its estimated error plus the run's share of what tracking has left open, or its actual error once that
    /// is known. The burns before `from` fly as in Estimate.
    Sample { from: usize, run: u32, runs: u32, known: Tracking },
}

impl Dispersion {
    /// The actual errors; those tracking makes out, when given (ReplayOptions::tracking); or none from burn `from` on
    /// (ReplayOptions::exact_from).
    pub fn of(from: Option<usize>, tracking: Option<&Tracking>) -> Self {
        match from {
            None => tracking.map_or(Dispersion::Actual, |t| Dispersion::Estimate(t.clone())),
            Some(0) => Dispersion::None,
            Some(k) => Dispersion::ExactFrom(k),
        }
    }
}

pub fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

#[derive(Clone, Copy, Debug)]
pub struct H(pub u64);
impl H {
    pub fn w(&mut self, w: u64) -> &mut Self {
        self.0 = mix(self.0.wrapping_add(GOLDEN) ^ w);
        self
    }
    pub fn f(&mut self, x: f64) -> &mut Self {
        self.w(x.to_bits())
    }
    pub fn s(&mut self, s: &str) -> &mut Self {
        self.w(s.len() as u64);
        for b in s.bytes() {
            self.w(b as u64);
        }
        self
    }
}

/// SplitMix64.
pub struct Rng(u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(GOLDEN);
        mix(self.0)
    }
    pub fn uniform(&mut self) -> f64 {
        (self.next() >> 11) as f64 * TWO_M53
    }
    pub fn gauss(&mut self) -> f64 {
        let u1 = self.uniform();
        let u2 = self.uniform();
        let u3 = self.uniform();
        let u4 = self.uniform();
        ((u1 + u2) + (u3 + u4) - 2.0) * SQRT3
    }
}

/// The hash of the plan's mission context (step 1 of the specification).
pub fn context_hash(plan: &Plan) -> H {
    let mut h = H(SEED);
    h.f(plan.epoch);
    match &plan.start {
        Start::State { center, state } => {
            h.w(0).s(center);
            for &x in state {
                h.f(x);
            }
        }
        Start::Launch { site, params, ascent } => {
            h.w(match ascent {
                AscentKind::Delivered => 1,
                AscentKind::Vehicle => 2,
                AscentKind::Direct => 3,
            });
            h.s(site).w(params.len() as u64);
            for &p in params {
                h.f(p);
            }
        }
    }
    h
}

/// The hash that seeds burn `i` of a model-3 plan (scheme 1).
pub fn burn_hash(plan: &Plan, ctx: H, i: usize) -> u64 {
    let b = &plan.burns[i];
    let mut h = ctx;
    h.w(i as u64).f(b.start).f(b.duration).w(plan.burn_stage(b) as u64).w(b.engine as u64);
    for &x in &b.direction {
        h.f(x);
    }
    match &b.frame {
        Frame::Inertial => {
            h.w(0);
        }
        Frame::Orbital(body) => {
            h.w(1).s(body);
        }
    }
    h.0
}

/// Every burn's scheme-1 hash: the seeds with which a model-3 plan is the same flight in model 4.
pub fn model3_seeds(plan: &Plan) -> Vec<u64> {
    let ctx = context_hash(plan);
    (0..plan.burns.len()).map(|i| burn_hash(plan, ctx, i)).collect()
}

/// The three unit-variance draws (g_t, g_a, g_b) of a generator started at `seed`.
pub fn draws(seed: u64) -> [f64; 3] {
    let mut r = Rng(seed);
    let gt = r.gauss();
    let ga = r.gauss();
    let gb = r.gauss();
    [gt, ga, gb]
}

/// The bound of gauss(), 2 sqrt(3) (Irwin-Hall(4) scaled to unit variance never reaches it).
pub const DRAW_BOUND: f64 = 2.0 * SQRT3;

/// The design column (a nonzero bit mask) of each error axis, three per burn (cutoff, two pointing axes), for the
/// 16- and 32-run designs whose first columns all have an odd number of bits (BAND_ODD) and for the burns after
/// those (BAND_REST). Each burn's three masks are linearly independent, so its own box corners all appear equally often.
const BAND_ODD: [u32; 15] = [1, 2, 4, 8, 7, 11, 13, 14, 16, 19, 21, 22, 25, 26, 28];
const BAND_ALL: [u32; 30] = [1, 2, 4, 3, 5, 8, 6, 7, 16, 9, 10, 12, 11, 13, 17, 14, 15, 18, 19, 20, 24, 21, 22, 25, 23, 26, 28, 27, 29, 30];

/// The draws of burn `j` (0: the first burn sampled) in run `run` of a two-level design of `runs` flights (the map's
/// error band, issue #203): each of the burn's three axes at +DRAW_BOUND or -DRAW_BOUND, the sign being the parity of
/// run & mask with one mask per burn and axis. Deterministic, so the band is the same at every replay.
///
/// The masks of different axes are distinct, so their sign columns are orthogonal: where errors add linearly, the
/// spread of the runs in any direction is exactly DRAW_BOUND times the standard deviation of the burns' combined
/// error (root sum of squares), however many burns. 8 runs carry one burn (the corners of its box of reachable
/// errors, issue #179), 16 two, 32 five; with their masks all odd, the runs come in opposite pairs (run and its
/// complement), so the band is symmetric about the planned path and reaches at least DRAW_BOUND standard deviations
/// on both sides. Six to ten burns still get distinct masks in 32 runs, without the pairing. Later burns reuse masks.
/// Any run outside the design is the box's centre (no error). Display only: the scoring replay never takes a sample.
pub fn sample_draws(run: u32, runs: u32, burns: usize, j: usize) -> [f64; 3] {
    if run >= runs {
        return [0.0, 0.0, 0.0];
    }
    let c = |axis: usize| {
        let k = 3 * j + axis;
        let mask = if burns <= 5 { BAND_ODD[k % 15] } else { BAND_ALL[k % 30] };
        if (run & mask).count_ones() % 2 == 1 { -DRAW_BOUND } else { DRAW_BOUND }
    };
    [c(0), c(1), c(2)]
}

/// Mixed into a burn's seed for the noise of its tracking: a stream independent of the one its error comes from.
const TRACK: u64 = 0x7472_6163_6b00_0001;

/// What tracking makes of a burn's three draws at `level` (issue #206), and the share of their variance still open.
///
/// Level j leaves f = q^j of it: the measurements so far carry the information I = 1/f - 1, in units of the prior's
/// (unit variance, mean 0: the burn as commanded). Their sum is I g + W(I), with g the true draw and W a random walk of
/// variance I, and the estimate is the mean of g given that sum: (I g + W) / (1 + I) = (1 - f) g + f W. So the
/// error left has variance f and is independent of the estimate and of every estimate before it: neither the
/// picture now nor the way it has moved says which way the truth lies. (One fixed noise draw per axis, scaled with f,
/// would have the same spread at any one level, but two looks would be enough to solve for g.)
/// The prior is taken as normal; gauss() is bounded, so an estimate past its bound is pulled back to it.
pub fn estimate(seed: u64, q: f64, level: u32) -> ([f64; 3], f64) {
    let g = draws(seed);
    let mut r = Rng(mix(seed ^ TRACK));
    let (mut f, mut info) = (1.0f64, 0.0f64);
    let mut w = [0.0f64; 3];
    for _ in 0..level {
        f *= q;
        let i1 = (1.0 - f) / f;
        let s = (i1 - info).sqrt();
        for x in &mut w {
            *x += s * r.gauss();
        }
        info = i1;
    }
    let e = |a: usize| ((1.0 - f) * g[a] + f * w[a]).clamp(-DRAW_BOUND, DRAW_BOUND);
    ([e(0), e(1), e(2)], f)
}

pub fn class_of(classes: &[DispersionClass], thrust: f64) -> Option<DispersionClass> {
    classes.iter().find(|c| thrust < c.max_thrust).or(classes.last()).copied()
}

/// The burn as flown with draws g (spacecraft Burn in, Burn out). `cutoff`: the engine can be shut down.
pub fn apply(b: &Burn, c: &DispersionClass, g: [f64; 3], cutoff: bool) -> Burn {
    let mut out = b.clone();
    if cutoff {
        let mut dt = c.cutoff_sigma_s * g[0];
        let floor = -b.duration / 2.0;
        if dt < floor {
            dt = floor;
        }
        out.thrust = b.thrust * ((b.duration + dt) / b.duration);
    }
    out.direction = pointed(b.direction, c.pointing_sigma_rad, g);
    out
}

/// The burn as flown in model 5, with draws g.
pub fn apply_real(b: &Burn, e: &BurnErrors, g: [f64; 3]) -> Burn {
    let mut out = b.clone();
    let k = 1.0 + e.delta_v * g[0];
    out.thrust = b.thrust * k;
    out.isp = b.isp * k;
    if e.cutoff_s > 0.0 {
        let mut dt = e.cutoff_s * g[0];
        let floor = -b.duration / 2.0;
        if dt < floor {
            dt = floor;
        }
        out.thrust *= (b.duration + dt) / b.duration;
    }
    out.direction = pointed(b.direction, e.pointing_rad, g);
    out
}

/// Direction d turned by the pointing draws g[1], g[2] of size `sigma` about two axes across it.
fn pointed(d: [f64; 3], sigma: f64, g: [f64; 3]) -> [f64; 3] {
    let n = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    if n > 0.0 {
        let e = [d[0] / n, d[1] / n, d[2] / n];
        let (a0, a1, a2) = (e[0].abs(), e[1].abs(), e[2].abs());
        let j = if a0 <= a1 && a0 <= a2 { 0 } else if a1 <= a2 { 1 } else { 2 };
        // e × x̂_j
        let w = match j {
            0 => [0.0, e[2], -e[1]],
            1 => [-e[2], 0.0, e[0]],
            _ => [e[1], -e[0], 0.0],
        };
        let wn = (w[0] * w[0] + w[1] * w[1] + w[2] * w[2]).sqrt();
        let u = [w[0] / wn, w[1] / wn, w[2] / wn];
        let v = [e[1] * u[2] - e[2] * u[1], e[2] * u[0] - e[0] * u[2], e[0] * u[1] - e[1] * u[0]];
        let sa = sigma * g[1];
        let sb = sigma * g[2];
        return [(e[0] + sa * u[0]) + sb * v[0], (e[1] + sa * u[1]) + sb * v[1], (e[2] + sa * u[2]) + sb * v[2]];
    }
    d
}

/// Apply the plan's errors to its burns as the propagator flies them (plan_burns' output, same order).
pub fn disperse(plan: &Plan, d: &MissionData, burns: &mut [Burn], mode: Dispersion) {
    if mode == Dispersion::None || d.physics_model < DISPERSION_MODEL || d.burn_dispersion.is_empty() {
        return;
    }
    let stages = plan.stages();
    let ctx = context_hash(plan);
    // A flown burn's seed and tracking level, when it has one.
    let tracked = |i: usize| match &mode {
        Dispersion::Estimate(k) | Dispersion::Sample { known: k, .. } if plan.model >= SEED_MODEL => plan.burns[i].seed.zip(k.levels.get(i).copied()).map(|(s, l)| (s, l, k.q)),
        _ => None,
    };
    // The burns a sample flight varies, in order: the columns of its design.
    let open = |i: usize, from: usize| i >= from && tracked(i).is_none_or(|(_, l, _)| l >= 0);
    for (i, pb) in plan.burns.iter().enumerate() {
        let e = &stages[plan.burn_stage(pb)].engines[pb.engine];
        let g = match &mode {
            Dispersion::ExactFrom(from) if i >= *from => continue,
            Dispersion::Sample { from, run, runs, .. } if open(i, *from) => {
                let (n, j) = ((0..plan.burns.len()).filter(|&x| open(x, *from)).count(), (0..i).filter(|&x| open(x, *from)).count());
                let d = sample_draws(*run, *runs, n, j);
                match tracked(i) {
                    None => d,
                    Some((s, l, q)) => {
                        let (e, f) = estimate(s, q, l as u32);
                        let r = f.sqrt();
                        [0, 1, 2].map(|a| (e[a] + r * d[a]).clamp(-DRAW_BOUND, DRAW_BOUND))
                    }
                }
            }
            _ if tracked(i).is_some_and(|(_, l, _)| l >= 0) => tracked(i).map(|(s, l, q)| estimate(s, q, l as u32).0).unwrap(),
            _ if plan.model >= SEED_MODEL => match pb.seed {
                Some(s) => draws(s),
                None => continue,
            },
            _ => draws(burn_hash(plan, ctx, i)),
        };
        let shuts_down = e.throttleable != Some(false);
        burns[i] = match &d.burn_errors {
            Some([liquid, solid]) if plan.model >= REAL_ERRORS_MODEL => apply_real(&burns[i], if shuts_down { liquid } else { solid }, g),
            _ => match class_of(&d.burn_dispersion, e.thrust) {
                Some(c) => apply(&burns[i], &c, g, shuts_down),
                None => continue,
            },
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn splitmix_reference() {
        // SplitMix64 seeded with 0: the published first output.
        let mut r = Rng(0);
        assert_eq!(r.next(), 0xe220a8397b1dcdaf);
    }
    #[test]
    fn gauss_moments() {
        let mut r = Rng(12345);
        let n = 200_000;
        let (mut s, mut s2, mut mx) = (0.0, 0.0, 0.0f64);
        for _ in 0..n {
            let g = r.gauss();
            s += g;
            s2 += g * g;
            mx = mx.max(g.abs());
        }
        let m = s / n as f64;
        assert!(m.abs() < 0.01);
        assert!((s2 / n as f64 - 1.0).abs() < 0.01);
        assert!(mx <= 2.0 * SQRT3);
    }
    /// Over many seeds, the estimate at each level misses the truth by just the spread it claims (so the truth is
    /// inside the band as often as it should be), and neither it nor its last move says which way.
    #[test]
    fn tracking_is_calibrated_and_gives_nothing_away() {
        let n = 20_000u64;
        let q = 0.85;
        for level in [1u32, 4, 12, 30, 56] {
            let (mut s, mut s2, mut in1, mut in2, mut worst) = (0.0, 0.0, 0, 0, 0.0f64);
            let (mut with_est, mut with_move, mut est2, mut move2) = (0.0, 0.0, 0.0, 0.0);
            let mut left = 0.0;
            for seed in 0..n {
                let seed = mix(seed);
                let g = draws(seed);
                let (e, f) = estimate(seed, q, level);
                let (p, _) = estimate(seed, q, level - 1);
                left = f;
                for a in 0..3 {
                    let d = (g[a] - e[a]) / f.sqrt();
                    let m = e[a] - p[a];
                    s += d;
                    s2 += d * d;
                    in1 += (d.abs() < 1.0) as u32;
                    in2 += (d.abs() < 2.0) as u32;
                    worst = worst.max(d.abs());
                    with_est += d * e[a];
                    with_move += d * m;
                    est2 += e[a] * e[a];
                    move2 += m * m;
                }
            }
            let k = (3 * n) as f64;
            assert!((left - (0..level).fold(1.0, |f, _| f * q)).abs() < 1e-12);
            assert!((s / k).abs() < 0.02, "level {level}: unbiased");
            assert!((s2 / k - 1.0).abs() < 0.03, "level {level}: variance {} of the claimed", s2 / k);
            assert!((in1 as f64 / k - 0.683).abs() < 0.02, "level {level}: 1 sigma {}", in1 as f64 / k);
            assert!((in2 as f64 / k - 0.954).abs() < 0.01, "level {level}: 2 sigma {}", in2 as f64 / k);
            assert!(worst < 5.0, "level {level}: {worst}");
            assert!((with_est / (k * s2 / k * est2 / k).sqrt() / k.sqrt()).abs() < 0.02, "level {level}: the estimate says nothing more");
            assert!((with_move / (k * s2 / k * move2 / k).sqrt() / k.sqrt()).abs() < 0.02, "level {level}: nor how it moved");
        }
        assert_eq!(estimate(7, q, 0), ([0.0; 3], 1.0), "at cutoff: as commanded, whatever the seed");
    }
    #[test]
    fn one_burn_is_sampled_at_its_box_corners_then_its_centre() {
        let mut seen = std::collections::HashSet::new();
        for r in 0..8 {
            let g = sample_draws(r, 8, 1, 0);
            assert!(g.iter().all(|x| x.abs() == DRAW_BOUND));
            seen.insert(g.map(|x| x > 0.0));
        }
        assert_eq!(seen.len(), 8);
        assert_eq!(sample_draws(8, 8, 1, 0), [0.0; 3]);
    }
    #[test]
    fn the_band_design_is_orthogonal_and_balanced() {
        for (runs, burns) in [(8u32, 1usize), (16, 2), (32, 3), (32, 5), (32, 6), (32, 10)] {
            let col = |c: usize| -> Vec<f64> { (0..runs).map(|r| sample_draws(r, runs, burns, c / 3)[c % 3] / DRAW_BOUND).collect() };
            let cols: Vec<Vec<f64>> = (0..3 * burns).map(col).collect();
            for (i, a) in cols.iter().enumerate() {
                assert_eq!(a.iter().sum::<f64>(), 0.0, "{runs} runs, axis {i}: balanced");
                for (j, b) in cols.iter().enumerate().skip(i + 1) {
                    assert_eq!(a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>(), 0.0, "{runs} runs, axes {i} and {j}: orthogonal");
                }
            }
            // Every corner of each burn's own box, equally often.
            for j in 0..burns {
                let mut n = std::collections::HashMap::new();
                for r in 0..runs {
                    *n.entry(sample_draws(r, runs, burns, j).map(|x| x > 0.0)).or_insert(0) += 1;
                }
                assert!(n.len() == 8 && n.values().all(|&x| x == runs / 8), "{runs} runs, burn {j}");
            }
            // Up to five burns: opposite pairs.
            if burns <= 5 {
                for r in 0..runs {
                    for j in 0..burns {
                        let (a, b) = (sample_draws(r, runs, burns, j), sample_draws(runs - 1 - r, runs, burns, j));
                        assert!((0..3).all(|k| a[k] == -b[k]), "{runs} runs, burn {j}, run {r}: its complement is opposite");
                    }
                }
            }
        }
    }
}
