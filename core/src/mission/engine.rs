//! The browser engine's replay call: src/app/mission-layer.ts
//! replayWithSamples (the scoring replay plus dense-output trajectory samples
//! taken from inside it) and src/app/replay-options.ts replayOptions (a
//! campaign mission's options, or the sandbox spheres). Same sampling times,
//! same de-duplication, same trimming at the end of the flight.

use crate::mission::events::StepEnv;
use crate::mission::mdata::MissionData;
use crate::mission::objectives::mission_replay_options;
use crate::mission::ascent::mass_above;
use crate::mission::sampling::{ByTurn, Sampling};
use crate::mission::replay::{replay, MissionWorld, ReplayOptions, ReplayResult};
use crate::spacecraft::{Burn, Propagation, PropagateOptions, StepView};
use crate::cheb::ChebEphemeris;
use crate::mission::sandbox::sandbox_spheres;
use crate::mission::plan::Plan;

/// Sample layout: t, x, y, z, vx, vy, vz, mass (REPLAY_SAMPLE_STRIDE).
pub const STRIDE: usize = 8;

/// replay-options.ts replayOptions: a campaign mission's (missionReplayOptions),
/// or the sandbox spheres for "sandbox" (and any id that is not a campaign mission,
/// as missionById(...)?.def ?? null does for the app's own list). The id "-" replays
/// with no options at all (the planner's state-before-a-burn replay).
pub fn replay_options_for(d: &MissionData, mission_id: &str, state0: &[f64]) -> ReplayOptions {
    if mission_id == "-" {
        return ReplayOptions::default();
    }
    match d.mission(mission_id) {
        Some(m) => mission_replay_options(m),
        None => ReplayOptions { spheres: sandbox_spheres(d, state0), ..Default::default() },
    }
}

/// The most samples a replay can hold: a vector grows by doubling, and past 1 GiB the next one would pass the 2 GB that one
/// allocation can have in WebAssembly, a panic (#331). Below this no sample is ever left out (the frozen answers have them).
const FULL_SAMPLES: usize = (1 << 30) / (8 * STRIDE);
/// A flight that would have more (a burn whose frame chatters takes all of the replay's 2,000,000 steps, `propagate_recorded`)
/// keeps at most this many from there on: plenty to draw it.
pub(crate) const THINNED_SAMPLES: usize = 2_000_000;

/// Drop every second sample after the first `head`.
pub(crate) fn halve(out: &mut Vec<f64>, head: usize) {
    let n = out.len() / STRIDE;
    let mut to = head;
    for from in (head + 1..n).step_by(2) {
        out.copy_within(from * STRIDE..(from + 1) * STRIDE, to * STRIDE);
        to += 1;
    }
    out.truncate(to.min(n) * STRIDE);
}

fn push(out: &mut Vec<f64>, last: &mut f64, t: f64, y: &[f64]) {
    if !(t > *last) {
        return;
    }
    *last = t;
    out.push(t);
    out.extend_from_slice(&y[..7]);
}

/// mission-layer.ts replayWithSamples (without cancellation): the result and
/// STRIDE numbers per sample, strictly increasing t, ending at result.final_t.
pub fn replay_with_samples(plan: &Plan, world: &mut MissionWorld<'_>, opts: &ReplayOptions, per_step: u32) -> (ReplayResult, Vec<f64>) {
    let d = replay_drawn(plan, world, opts, Sampling::PerStep(per_step), f64::NEG_INFINITY);
    (d.result, d.samples)
}

/// Where a replay can be resumed: the state at the end of an accepted step taken while coasting, the step
/// size proposed next, and the segment's dry-mass cutoff and flying stage. A replay of a plan whose burns
/// before `t` are the same and whose next burn starts after `t` takes the same steps up to `t` (no step
/// before it was clipped to a later burn), so it continues from here exactly as the snapshot's replay would.
#[derive(Clone, Copy, Debug)]
pub struct Snapshot {
    pub t: f64,
    pub y: [f64; 7],
    pub h: f64,
    pub dry_mass: f64,
    pub stage: usize,
}

/// replay_with_samples, also taking a Snapshot at every accepted coasting step ending before `until`.
/// Observing changes nothing in the replay.
pub fn replay_with_snapshots(plan: &Plan, world: &mut MissionWorld<'_>, opts: &ReplayOptions, per_step: u32, until: f64) -> (ReplayResult, Vec<f64>, Vec<Snapshot>) {
    let d = replay_drawn(plan, world, opts, Sampling::PerStep(per_step), until);
    (d.result, d.samples, d.snaps)
}

/// A replay with what is drawn of it and what it can be resumed from.
pub struct Drawn {
    pub result: ReplayResult,
    pub samples: Vec<f64>,
    pub snaps: Vec<Snapshot>,
    /// End of the first step.
    pub first: Option<f64>,
    /// End of every MARK-th step.
    pub marks: Vec<f64>,
}
/// Steps between Drawn::marks.
pub const MARK: usize = 16;

/// replay_with_snapshots, with the samples `sampling` keeps.
pub fn replay_drawn(plan: &Plan, world: &mut MissionWorld<'_>, opts: &ReplayOptions, sampling: Sampling, until: f64) -> Drawn {
    let (per_step, mut by_turn) = match sampling {
        Sampling::PerStep(n) => (n, None),
        Sampling::ByTurn { turn, cap } => (0, Some(ByTurn::new(turn, cap))),
    };
    let mut first = None;
    let mut marks = Vec::new();
    let mut steps = 0usize;
    let probe = std::rc::Rc::new(std::cell::Cell::new((f64::NAN, 0usize)));
    let opts = &ReplayOptions { segment_probe: Some(probe.clone()), ..opts.clone() };
    let snaps = std::cell::RefCell::new(Vec::<Snapshot>::new());
    let out = std::cell::RefCell::new(Vec::<f64>::new());
    let last = std::cell::Cell::new(f64::NEG_INFINITY);
    let most = std::cell::Cell::new(FULL_SAMPLES);
    let result = {
        let mut on_start = |t: f64, y: &[f64]| {
            let mut l = last.get();
            push(&mut out.borrow_mut(), &mut l, t, y);
            last.set(l);
        };
        let mut tmp = [0.0f64; 7];
        let ps = per_step as f64;
        let mut points = Vec::new();
        let mut on_step = |t: f64, t_prev: f64, env: &mut dyn StepEnv| {
            first.get_or_insert(t);
            steps += 1;
            if steps % MARK == 0 {
                marks.push(t);
            }
            if t < until {
                if let Some((y, h, false)) = env.resume_point() {
                    let (dry_mass, stage) = probe.get();
                    let mut s = Snapshot { t, y: [0.0; 7], h, dry_mass, stage };
                    s.y.copy_from_slice(&y[..7]);
                    snaps.borrow_mut().push(s);
                }
            }
            if let Some(by) = &mut by_turn {
                let burning = env.resume_point().is_some_and(|x| x.2);
                // (Copies: the dense output is asked of the step whose ends these are.)
                let mut ends = [[0.0f64; 7]; 4];
                for (to, from) in ends.iter_mut().zip(env.ends()) {
                    to.copy_from_slice(&from[..7]);
                }
                by.step(&mut out.borrow_mut(), t_prev, t, [&ends[0], &ends[1], &ends[2], &ends[3]], burning, |ti, y| env.interp(ti, y).is_ok(), &mut points);
                return;
            }
            // Room for this step's samples and the flight's end.
            if out.borrow().len() + (per_step as usize + 1) * STRIDE > most.get() * STRIDE {
                let mut out = out.borrow_mut();
                most.set(THINNED_SAMPLES);
                while out.len() > THINNED_SAMPLES / 2 * STRIDE {
                    // (Whole up to the first step's end: the caller reads the step size there.)
                    halve(&mut out, 1 + per_step as usize);
                }
                out.shrink_to(THINNED_SAMPLES * STRIDE);
            }
            for i in 1..=per_step {
                let ti = if i == per_step { t } else { t_prev + ((t - t_prev) * i as f64) / ps };
                // (Fails where a burn's frame is undefined inside the step: nothing to draw there, and the replay finds it itself.)
                if env.interp(ti, &mut tmp).is_err() {
                    continue;
                }
                let mut l = last.get();
                push(&mut out.borrow_mut(), &mut l, ti, &tmp);
                last.set(l);
            }
        };
        replay(plan, world, opts, Some(&mut on_start), Some(&mut on_step))
    };
    let mut out = out.into_inner();
    if let Some(by) = &mut by_turn {
        by.finish(&mut out);
    }
    let end = result.final_t;
    let mut n = out.len() / STRIDE;
    if end.is_finite() {
        while n > 0 && out[(n - 1) * STRIDE] > end {
            n -= 1;
        }
        if result.final_state.len() == 7 && (n == 0 || out[(n - 1) * STRIDE] < end) {
            out.truncate(n * STRIDE);
            out.push(end);
            out.extend_from_slice(&result.final_state);
            n += 1;
        }
    }
    out.truncate(n * STRIDE);
    Drawn { result, samples: out, snaps: snaps.into_inner(), first, marks }
}

/// A drag preview in a coarser lunar field than its plan's, and maybe with a looser tolerance (#281; the page asks for degree
/// 20 at the plan's own, src/app/rough-preview.ts), which the replay after the drag corrects. Nothing is scored or saved
/// from a preview. Every other flight calls fly_model first, which brings the whole field back.
#[derive(Clone, Copy, Debug)]
pub struct Rough {
    pub degree: usize,
    pub rtol: f64,
}

/// A drag preview: the flight from a Snapshot on, advanced a few steps at a time. It flies the edited
/// plan's burns from the snapshot's state and step size, and restarts at each stage separation as the
/// replay does, so its steps are the ones the full replay of the edited plan takes after the snapshot
/// (core/tests/resume.rs). Its only event is the craft going below a body's surface or atmosphere top
/// at the end of a step, where it stops (the full replay after the drag finds the events exactly).
pub struct Preview {
    rough: Option<Rough>,
    prop: Propagation,
    burns: Vec<Burn>,
    stages: Vec<crate::mission::plan::Stage>,
    rtol: f64,
    model: u32,
    dry_mass: f64,
    stage: usize,
    /// Separation times ahead (absolute), then the end of the flight.
    ends: Vec<f64>,
    per_step: u32,
    by_turn: Option<ByTurn>,
    last: f64,
    /// (body, radius below which the preview stops: the reference radius plus the atmosphere's top).
    floors: Vec<(usize, f64)>,
}

impl Preview {
    pub fn start(plan: &Plan, world: &mut MissionWorld<'_>, snap: &Snapshot, per_step: u32) -> Result<Preview, String> {
        Self::start_with(plan, world, snap, per_step, crate::mission::dispersion::Dispersion::Actual)
    }

    /// start, flying the plan's burns with the given execution errors (the map's error band samples the burns ahead).
    pub fn start_with(plan: &Plan, world: &mut MissionWorld<'_>, snap: &Snapshot, per_step: u32, mode: crate::mission::dispersion::Dispersion) -> Result<Preview, String> {
        Self::start_rough(plan, world, snap, per_step, mode, None)
    }

    pub fn start_rough(plan: &Plan, world: &mut MissionWorld<'_>, snap: &Snapshot, sampling: impl Into<Sampling>, mode: crate::mission::dispersion::Dispersion, rough: Option<Rough>) -> Result<Preview, String> {
        // The older models have no finer field: their previews take exactly the replay's steps.
        let rough = rough.filter(|_| plan.model >= crate::spacecraft::FINE_FIELD_MODEL);
        let rtol = rough.map_or(plan.rtol, |r| r.rtol.max(plan.rtol));
        let burns = crate::mission::replay::plan_burns_with(plan, world.d, mode)?;
        let t1 = plan.epoch + plan.duration;
        let mut ends: Vec<f64> = Vec::new();
        for x in plan.separations.iter().flatten() {
            let ts = plan.epoch + x;
            if ts == snap.t {
                return Err("a stage separation at the snapshot".into());
            }
            if ts > snap.t && ts < t1 {
                ends.push(ts);
            }
        }
        ends.push(t1);
        if !(t1 > snap.t) {
            return Err("nothing to fly after the snapshot".into());
        }
        let opts = PropagateOptions { rtol, dry_mass: snap.dry_mass };
        world.eph.ensure(snap.t, t1);
        Self::forces(world, plan.model, rough);
        let prop = Propagation::start(&mut world.eph, &mut world.fm, &snap.y, snap.t, &burns, &opts, Some(snap.h)).map_err(|e| crate::mission::replay::propagate_message(&e))?;
        let floors = world.d.bodies.iter().enumerate().filter(|(_, b)| b.reference_radius > 0.0 && b.in_model(plan.model)).map(|(i, b)| (i, b.reference_radius + b.atmosphere.max(0.0))).collect();
        let (per_step, by_turn) = match sampling.into() {
            Sampling::PerStep(n) => (n, None),
            Sampling::ByTurn { turn, cap } => (1, Some(ByTurn::new(turn, cap))),
        };
        Ok(Preview { rough, prop, burns, stages: plan.stages(), rtol, model: plan.model, dry_mass: snap.dry_mass, stage: snap.stage, ends, per_step: per_step.max(1), by_turn, last: snap.t, floors })
    }

    fn forces(world: &mut MissionWorld<'_>, model: u32, rough: Option<Rough>) {
        world.fm.fly_model(model);
        if let Some(r) = rough {
            world.fm.fine_upto(r.degree);
        }
    }

    /// Fly up to `max_steps` steps, appending samples (STRIDE numbers each, as replay_with_samples takes them)
    /// to `out`. Ok(true) once the preview has reached the end of the flight.
    pub fn advance(&mut self, world: &mut MissionWorld<'_>, max_steps: u64, out: &mut Vec<f64>) -> Result<bool, String> {
        Self::forces(world, self.model, self.rough);
        let opts = PropagateOptions { rtol: self.rtol, dry_mass: self.dry_mass };
        let per_step = self.per_step;
        let ps = per_step as f64;
        let last = &mut self.last;
        let by_turn = &mut self.by_turn;
        let mut points = Vec::new();
        let mut tmp = [0.0f64; 7];
        let mut ierr: Option<String> = None;
        let mut landed = false;
        let floors = &self.floors;
        let mut cb = |v: &mut StepView<'_, '_, ChebEphemeris>| -> bool {
            let (t, t_prev) = (v.t(), v.t_prev());
            // First, while the positions at t are the integrator's latest.
            landed = v.below(floors);
            if let Some(by) = by_turn {
                let mut ends = [[0.0f64; 7]; 4];
                for (to, from) in ends.iter_mut().zip(v.ends()) {
                    to.copy_from_slice(&from[..7]);
                }
                let burning = v.burning();
                by.step(out, t_prev, t, [&ends[0], &ends[1], &ends[2], &ends[3]], burning, |ti, y| match v.interpolate(ti, y) {
                    Ok(()) => true,
                    Err(e) => {
                        ierr = Some(format!("{e:?}"));
                        false
                    }
                }, &mut points);
                return ierr.is_none() && !landed;
            }
            for i in 1..=per_step {
                let ti = if i == per_step { t } else { t_prev + ((t - t_prev) * i as f64) / ps };
                if let Err(e) = v.interpolate(ti, &mut tmp) {
                    ierr = Some(format!("{e:?}"));
                    return false;
                }
                push(out, last, ti, &tmp);
            }
            !landed
        };
        let r = self.prop.advance(&mut world.eph, &mut world.fm, self.ends[0], &self.burns, &opts, max_steps, Some(&mut cb));
        if let Some(e) = ierr {
            return Err(e);
        }
        // (Each slice is drawn as it comes: up to where the preview is.)
        if let Some(by) = by_turn {
            by.finish(out);
            by.taken();
        }
        let r = match r {
            Ok(None) => return Ok(false),
            Ok(Some(r)) => r,
            Err(e) => return Err(crate::mission::replay::propagate_message(&e)),
        };
        if landed || self.ends.len() == 1 {
            return Ok(true);
        }
        // A stage separation: the replay's restart (replay.rs, the segment loop).
        let ts = self.ends.remove(0);
        let mut y = r.y;
        y[6] = mass_above(&self.stages, self.stage as isize);
        self.stage += 1;
        let k = self.stage;
        if k >= self.stages.len() {
            return Err("separation past the last stage".into());
        }
        self.dry_mass = mass_above(&self.stages, k as isize) + self.stages[k].dry_mass;
        let opts = PropagateOptions { rtol: self.rtol, dry_mass: self.dry_mass };
        self.prop = Propagation::start(&mut world.eph, &mut world.fm, &y, ts, &self.burns, &opts, None).map_err(|e| crate::mission::replay::propagate_message(&e))?;
        Ok(false)
    }

    /// Time reached (absolute seconds).
    pub fn t(&self) -> f64 {
        self.prop.t()
    }
}

/// The planner's propagation (wasm.rs engine_propagate) went on without getting anywhere: this many steps ...
const STALL_STEPS: u64 = 20_000;
/// ... within this much flight, s. Steps of the closest passes and lowest orbits are seconds long.
const STALL_SPAN: f64 = 200.0;
/// The most steps of one such propagation: as many as have records in 1 GiB, past which they overflowed (FULL_SAMPLES).
const MAX_RECORDED: u64 = 2_000_000;
/// Times flown, s from J2000: further than any plan reaches (plan.ts LIMITS: 200 years before, 500 after).
const MAX_TIME: f64 = 550.0 * 365.25 * 86400.0;

/// Floats per step record: t, tPrev, y[7], yOld[7], dense (0/1), h, F[7 * 7] (h and F zero when dense is 0).
pub const STEP_RECORD: usize = 4 + 7 + 7 + 7 * 7;

/// Which steps of `propagate_recorded` have the dense-output polynomial: those with t >= from or containing a time of `at`.
pub struct Recorder<'a> {
    pub from: f64,
    pub at: &'a [f64],
}

/// `propagate` for the planner, a record per accepted step in `out` if `record` is given. It takes exactly propagate's
/// steps, and ends in an error where they come to nothing: a burn held to the orbital frame, whose direction turns over as
/// the velocity passes through the radius, can push the flight back to just there from both sides. The integrator then
/// follows every turn with steps of microseconds, millions of them, and their records overflowed the memory (#331).
#[allow(clippy::too_many_arguments)]
pub fn propagate_recorded(world: &mut MissionWorld<'_>, y0: &[f64], t0: f64, t1: f64, burns: &[Burn], opts: &PropagateOptions, record: Option<Recorder<'_>>, out: &mut Vec<f64>) -> Result<crate::spacecraft::PropagateResult, String> {
    out.clear();
    if t0.abs() > MAX_TIME || t1.abs() > MAX_TIME {
        return Err("propagate: a time too far from J2000".into());
    }
    let bodies = world.eph.bodies();
    if let Some(i) = burns.iter().position(|b| matches!(b.frame, crate::spacecraft::BurnFrame::Orbital { body } if body >= bodies)) {
        return Err(format!("burn {i}: no such body"));
    }
    world.eph.ensure(t0.min(t1), t0.max(t1));
    world.fm.fly_model(world.d.physics_model);
    let mut stop: Option<String> = None;
    let (mut steps, mut mark) = (0u64, t0);
    let mut cb = |v: &mut StepView<'_, '_, ChebEphemeris>| -> bool {
        let (t, tp) = (v.t(), v.t_prev());
        steps += 1;
        if steps.is_multiple_of(STALL_STEPS) {
            if t - mark < STALL_SPAN {
                stop = Some(format!("the flight stalls at t={}: {STALL_STEPS} steps in {:.3} s", crate::mission::jsfmt::num(t), t - mark));
                return false;
            }
            mark = t;
        }
        if steps > MAX_RECORDED {
            stop = Some(format!("the flight takes more than {MAX_RECORDED} steps"));
            return false;
        }
        let Some(r) = &record else { return true };
        if out.try_reserve(STEP_RECORD).is_err() {
            stop = Some("not enough memory for the flight's steps".into());
            return false;
        }
        out.push(t);
        out.push(tp);
        out.extend_from_slice(v.y());
        out.extend_from_slice(v.y_old());
        if t >= r.from || r.at.iter().any(|&q| q > tp && q <= t) {
            match v.dense() {
                Ok((h, f)) => {
                    out.push(1.0);
                    out.push(h);
                    out.extend_from_slice(f);
                }
                Err(e) => {
                    stop = Some(format!("{e:?}"));
                    return false;
                }
            }
        } else {
            out.push(0.0);
            out.extend(std::iter::repeat_n(0.0, 1 + 7 * 7));
        }
        true
    };
    let r = crate::spacecraft::propagate(&mut world.eph, &mut world.fm, y0, t0, t1, burns, opts, Some(&mut cb));
    if let Some(m) = stop {
        *out = Vec::new();
        return Err(m);
    }
    r.map_err(|e| planner_message(&e))
}

/// A propagation error as the planning code reports it (the retired TypeScript
/// propagator's Error messages, numbers as JavaScript prints them).
fn planner_message(e: &crate::spacecraft::PropagateError) -> String {
    use crate::dop853::DopError as D;
    use crate::mission::jsfmt::num;
    match e {
        crate::spacecraft::PropagateError::InvalidBurn(m) => m.clone(),
        crate::spacecraft::PropagateError::Integrator(d) => match d {
            D::NonFiniteState { t, h } => format!("non-finite state in step at t={}, h={}: state or derivative is not finite", num(*t), num(*h)),
            D::NonFiniteErrorNorm { t, h } => format!("non-finite error norm at t={}, h={}: state or derivative is not finite", num(*t), num(*h)),
            D::StepUnderflow { t } => format!("step size underflow at t={}", num(*t)),
            D::TEndNotAfter => "step: tEnd must be after current time".into(),
            D::Rhs(m) => m.clone(),
            other => format!("{other:?}"),
        },
    }
}
