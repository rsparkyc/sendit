//! Burn execution errors (issue #165, physics model 3). Every flight-plan burn
//! is flown with a cutoff-timing error and a pointing error drawn from a
//! deterministic generator seeded by a hash of the burn's exact commanded
//! values, its index and the plan's mission context. The commanded values stay
//! as the player typed them; only the burn handed to the propagator changes.
//!
//! EXACT SPECIFICATION (bit-identical in wasm and native: integer operations,
//! then only + - * / sqrt on f64, in the order written, no FMA):
//!
//! mix(z) (the SplitMix64 finaliser, wrapping u64 arithmetic):
//!   z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
//!   z = (z ^ (z >> 27)) * 0x94d049bb133111eb
//!   z ^ (z >> 31)
//! absorb(h, w) = mix((h + 0x9e3779b97f4a7c15) ^ w).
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
//!   (a display sample of the map's cone draws nothing: see sample_draws).
//! Generator: SplitMix64 with state h: next() = mix(state += 0x9e3779b97f4a7c15).
//! uniform() = (next() >> 11) as f64 * 2^-53, in [0, 1).
//! gauss() = ((u1 + u2) + (u3 + u4) - 2) * sqrt(3): the Irwin-Hall sum of
//!   four uniforms, unit variance, bounded at ±2 sqrt(3) (±3.46 σ). Chosen over
//!   Box-Muller because it needs no logarithm or cosine, only additions and one
//!   multiplication, and because a bounded error cannot produce an absurd burn.
//! Draws in order: g_t (cutoff), g_a, g_b (pointing about two axes).
//!
//! Applying it to a burn of engine thrust T, duration D, direction d:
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

use crate::mission::mdata::{DispersionClass, MissionData};
use crate::mission::plan::{AscentKind, Frame, Plan, Start};
use crate::spacecraft::Burn;

/// First physics model whose builds fly burns with execution errors.
pub const DISPERSION_MODEL: u32 = 3;
pub const SEED: u64 = 0x7365_6e64_6974_0001;
const GOLDEN: u64 = 0x9e37_79b9_7f4a_7c15;
const SQRT3: f64 = 1.7320508075688772;
const TWO_M53: f64 = 1.1102230246251565e-16;

/// Which errors a burn list is flown with.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub enum Dispersion {
    /// Exact commanded values (builds before DISPERSION_MODEL).
    None,
    /// The plan's actual errors.
    #[default]
    Actual,
    /// The actual errors, except burn `burn`, which takes display sample `sample` (the map's cone).
    Sample { burn: usize, sample: u32 },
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

/// The three unit-variance draws (g_t, g_a, g_b) of burn `i`, or of its display sample.
pub fn draws(plan: &Plan, ctx: H, i: usize, sample: Option<u32>) -> [f64; 3] {
    if let Some(s) = sample {
        return sample_draws(s);
    }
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
    let mut r = Rng(h.0);
    let gt = r.gauss();
    let ga = r.gauss();
    let gb = r.gauss();
    [gt, ga, gb]
}

/// Number of display samples of a burn's cone: the 8 corners of the error box, then its centre.
pub const CONE_SAMPLES: u32 = 9;
/// The bound of gauss(), 2 sqrt(3) (Irwin-Hall(4) scaled to unit variance never reaches it).
pub const DRAW_BOUND: f64 = 2.0 * SQRT3;

/// The draws of display sample `s` of the map's cone (issue #179), deterministic rather than random so the cone
/// bounds every error the burn can actually take: samples 0..8 are the corners of the box of reachable draws,
/// ±DRAW_BOUND on each of (g_t, g_a, g_b) (bit 0 of s the sign of g_t, bit 1 of g_a, bit 2 of g_b, set =
/// negative); any other sample is the box's centre (no error on this burn). In the linear regime every actual
/// error flies inside the hull of the corner flights. Display only: the scoring replay never takes a sample.
pub fn sample_draws(s: u32) -> [f64; 3] {
    if s >= 8 {
        return [0.0, 0.0, 0.0];
    }
    let c = |bit: u32| if s & bit != 0 { -DRAW_BOUND } else { DRAW_BOUND };
    [c(1), c(2), c(4)]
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
    let d = b.direction;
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
        let sa = c.pointing_sigma_rad * g[1];
        let sb = c.pointing_sigma_rad * g[2];
        out.direction = [(e[0] + sa * u[0]) + sb * v[0], (e[1] + sa * u[1]) + sb * v[1], (e[2] + sa * u[2]) + sb * v[2]];
    }
    out
}

/// Apply the plan's errors to its burns as the propagator flies them (plan_burns' output, same order).
pub fn disperse(plan: &Plan, d: &MissionData, burns: &mut [Burn], mode: Dispersion) {
    if mode == Dispersion::None || d.physics_model < DISPERSION_MODEL || d.burn_dispersion.is_empty() {
        return;
    }
    let stages = plan.stages();
    let ctx = context_hash(plan);
    for (i, pb) in plan.burns.iter().enumerate() {
        let e = &stages[plan.burn_stage(pb)].engines[pb.engine];
        let Some(c) = class_of(&d.burn_dispersion, e.thrust) else { continue };
        let sample = match mode {
            Dispersion::Sample { burn, sample } if burn == i => Some(sample),
            _ => None,
        };
        let g = draws(plan, ctx, i, sample);
        burns[i] = apply(&burns[i], &c, g, e.throttleable != Some(false));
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
    #[test]
    fn cone_samples_are_the_box_corners_then_its_centre() {
        let mut seen = std::collections::HashSet::new();
        for s in 0..8 {
            let g = sample_draws(s);
            assert!(g.iter().all(|x| x.abs() == DRAW_BOUND));
            seen.insert(g.map(|x| x > 0.0));
        }
        assert_eq!(seen.len(), 8);
        assert_eq!(sample_draws(8), [0.0; 3]);
    }
}
