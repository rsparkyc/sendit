//! The browser engine's replay call: src/app/mission-layer.ts
//! replayWithSamples (the scoring replay plus dense-output trajectory samples
//! taken from inside it) and src/app/replay-options.ts replayOptions (a
//! campaign mission's options, or the sandbox spheres). Same sampling times,
//! same de-duplication, same trimming at the end of the flight.

use crate::mission::events::StepEnv;
use crate::mission::mdata::MissionData;
use crate::mission::objectives::mission_replay_options;
use crate::mission::ascent::mass_above;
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
    let (r, s, _) = replay_with_snapshots(plan, world, opts, per_step, f64::NEG_INFINITY);
    (r, s)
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
    let probe = std::rc::Rc::new(std::cell::Cell::new((f64::NAN, 0usize)));
    let opts = &ReplayOptions { segment_probe: Some(probe.clone()), ..opts.clone() };
    let snaps = std::cell::RefCell::new(Vec::<Snapshot>::new());
    let out = std::cell::RefCell::new(Vec::<f64>::new());
    let last = std::cell::Cell::new(f64::NEG_INFINITY);
    let result = {
        let mut on_start = |t: f64, y: &[f64]| {
            let mut l = last.get();
            push(&mut out.borrow_mut(), &mut l, t, y);
            last.set(l);
        };
        let mut tmp = [0.0f64; 7];
        let ps = per_step as f64;
        let mut on_step = |t: f64, t_prev: f64, env: &mut dyn StepEnv| {
            if t < until {
                if let Some((y, h, false)) = env.resume_point() {
                    let (dry_mass, stage) = probe.get();
                    let mut s = Snapshot { t, y: [0.0; 7], h, dry_mass, stage };
                    s.y.copy_from_slice(&y[..7]);
                    snaps.borrow_mut().push(s);
                }
            }
            for i in 1..=per_step {
                let ti = if i == per_step { t } else { t_prev + ((t - t_prev) * i as f64) / ps };
                env.interp(ti, &mut tmp).expect("dense output inside the step");
                let mut l = last.get();
                push(&mut out.borrow_mut(), &mut l, ti, &tmp);
                last.set(l);
            }
        };
        replay(plan, world, opts, Some(&mut on_start), Some(&mut on_step))
    };
    let mut out = out.into_inner();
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
    (result, out, snaps.into_inner())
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

    pub fn start_rough(plan: &Plan, world: &mut MissionWorld<'_>, snap: &Snapshot, per_step: u32, mode: crate::mission::dispersion::Dispersion, rough: Option<Rough>) -> Result<Preview, String> {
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
        let floors = world.d.bodies.iter().enumerate().filter(|(_, b)| b.reference_radius > 0.0).map(|(i, b)| (i, b.reference_radius + b.atmosphere.max(0.0))).collect();
        Ok(Preview { rough, prop, burns, stages: plan.stages(), rtol, model: plan.model, dry_mass: snap.dry_mass, stage: snap.stage, ends, per_step: per_step.max(1), last: snap.t, floors })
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
        let mut tmp = [0.0f64; 7];
        let mut ierr: Option<String> = None;
        let mut landed = false;
        let floors = &self.floors;
        let mut cb = |v: &mut StepView<'_, '_, ChebEphemeris>| -> bool {
            let (t, t_prev) = (v.t(), v.t_prev());
            // First, while the positions at t are the integrator's latest.
            let (x, y, z) = (v.y()[0], v.y()[1], v.y()[2]);
            let bp = v.body_positions();
            landed = floors.iter().any(|&(b, r)| {
                let (dx, dy, dz) = (x - bp[3 * b], y - bp[3 * b + 1], z - bp[3 * b + 2]);
                dx * dx + dy * dy + dz * dz < r * r
            });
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
