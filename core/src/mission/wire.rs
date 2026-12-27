//! The replay worker's result as JSON: ReplayResult and Evaluation in the
//! TypeScript's shapes (src/mission/replay.ts, objectives.ts, ascent.ts), so
//! the app decodes them into its own types (src/app/core-engine.ts
//! decodeCoreJson) and nothing downstream changes.
//!
//! Numbers: finite values in JavaScript's shortest round-trip form (parsed
//! back correctly rounded, so the bits survive); -0 as "-0"; NaN and
//! +-Infinity, which JSON cannot hold, as the strings "\u0000NaN",
//! "\u0000Infinity", "\u0000-Infinity" (the decoder's reviver turns them back).
//! Optional TypeScript fields that are undefined are left out. An objective
//! result's `objective` is {"goal": i} (the i-th goal of the mission's
//! objective list, which evaluate passes through unchanged) or the
//! max-delta-v / max-time limit it applied ({kind, max}: missionForSite may
//! replace those).

use crate::mission::ascent::{AscentOk, DirectOk, StageUse};
use crate::mission::events::TrajectoryEvent;
use crate::mission::objectives::{Evaluation, Objective};
use crate::mission::replay::{AscentDetail, ReplayResult};

/// A number as JSON (see the module note).
pub fn n(x: f64) -> String {
    let mut o = String::new();
    push_n(&mut o, x);
    o
}

fn push_n(o: &mut String, x: f64) {
    if x.is_nan() {
        o.push_str("\"\\u0000NaN\"");
    } else if x.is_infinite() {
        o.push_str(if x > 0.0 { "\"\\u0000Infinity\"" } else { "\"\\u0000-Infinity\"" });
    } else if x == 0.0 && x.is_sign_negative() {
        o.push_str("-0");
    } else {
        crate::mission::jsfmt::push_num(o, x);
    }
}

/// A string as JSON.
pub fn s(x: &str) -> String {
    let mut o = String::with_capacity(x.len() + 2);
    o.push('"');
    for c in x.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

fn arr(v: &[f64]) -> String {
    let p: Vec<String> = v.iter().map(|x| n(*x)).collect();
    format!("[{}]", p.join(","))
}

fn obj(fields: &[(&str, String)]) -> String {
    let p: Vec<String> = fields.iter().map(|(k, v)| format!("{}:{}", s(k), v)).collect();
    format!("{{{}}}", p.join(","))
}

fn list<T>(v: &[T], f: impl FnMut(&T) -> String) -> String {
    let p: Vec<String> = v.iter().map(f).collect();
    format!("[{}]", p.join(","))
}

/// Every event, in one string: a long flight has thousands.
fn events(v: &[TrajectoryEvent]) -> String {
    let mut o = String::with_capacity(2 + 320 * v.len());
    o.push('[');
    for (i, e) in v.iter().enumerate() {
        o.push_str(if i > 0 { ",{\"kind\":" } else { "{\"kind\":" });
        o.push_str(&s(e.kind.name()));
        o.push_str(",\"t\":");
        push_n(&mut o, e.t);
        o.push_str(",\"body\":");
        o.push_str(&s(&e.body));
        for (k, x) in [(",\"distance\":", e.distance), (",\"altitude\":", e.altitude), (",\"speed\":", e.speed)] {
            o.push_str(k);
            push_n(&mut o, x);
        }
        o.push_str(",\"rel\":[");
        for (j, &x) in e.rel.iter().enumerate() {
            if j > 0 {
                o.push(',');
            }
            push_n(&mut o, x);
        }
        o.push_str("],\"mass\":");
        push_n(&mut o, e.mass);
        if let Some(r) = e.sphere {
            o.push_str(",\"sphere\":");
            push_n(&mut o, r);
        }
        o.push('}');
    }
    o.push(']');
    o
}

fn stage_use(u: &StageUse) -> String {
    obj(&[
        ("stage", u.stage.to_string()),
        ("propellantUsed", n(u.propellant_used)),
        ("propellantLeft", n(u.propellant_left)),
        ("deltaV", n(u.delta_v)),
        ("time", n(u.time)),
        ("separated", u.separated.to_string()),
    ])
}

pub fn parking(a: &AscentOk) -> String {
    let l = &a.losses;
    obj(&[
        ("ok", "true".into()),
        ("upperStage", a.upper_stage.to_string()),
        ("upperPropellant", n(a.upper_propellant)),
        ("massAtInsertion", n(a.mass_at_insertion)),
        ("deltaV", n(a.delta_v)),
        (
            "losses",
            obj(&[
                ("orbitalSpeed", n(l[0])),
                ("rotation", n(l[1])),
                ("gravity", n(l[2])),
                ("climb", n(l[3])),
                ("drag", n(l[4])),
                ("steering", n(l[5])),
                ("backPressure", n(l[6])),
                ("circularization", n(l[7])),
            ]),
        ),
        ("stages", list(&a.stages, stage_use)),
        ("liftoffTW", n(a.liftoff_tw)),
        ("kick", n(a.kick)),
    ])
}

pub fn direct(a: &DirectOk) -> String {
    let l = &a.losses;
    let b = &a.burnout;
    obj(&[
        ("ok", "true".into()),
        ("kind", s("direct")),
        ("upperStage", a.upper_stage.to_string()),
        ("upperPropellant", n(a.upper_propellant)),
        ("massAtInsertion", n(a.mass_at_insertion)),
        ("deltaV", n(a.delta_v)),
        (
            "losses",
            obj(&[
                ("injectionSpeed", n(l[0])),
                ("rotation", n(l[1])),
                ("gravity", n(l[2])),
                ("climb", n(l[3])),
                ("drag", n(l[4])),
                ("steering", n(l[5])),
                ("backPressure", n(l[6])),
            ]),
        ),
        ("stages", list(&a.stages, stage_use)),
        ("liftoffTW", n(a.liftoff_tw)),
        ("kick", n(a.kick)),
        (
            "burnout",
            obj(&[
                ("time", n(b.time)),
                ("altitudeM", n(b.altitude_m)),
                ("speed", n(b.speed)),
                ("horizontalSpeed", n(b.horizontal_speed)),
                ("radialSpeed", n(b.radial_speed)),
                ("flightPathAngle", n(b.flight_path_angle)),
                ("downrange", n(b.downrange)),
                ("c3", n(b.c3)),
            ]),
        ),
        ("targetC3", n(a.target_c3)),
        ("achievedC3", n(a.achieved_c3)),
        ("shortfall", n(a.shortfall)),
        ("cutoff", s(if a.cutoff_at_target { "target" } else { "depletion" })),
    ])
}

/// ReplayResult in the TypeScript's shape.
pub fn replay_result(r: &ReplayResult) -> String {
    let mut f = vec![
        ("ok", r.ok.to_string()),
        ("outcome", s(r.outcome)),
        ("reason", s(&r.reason)),
        ("events", events(&r.events)),
        ("burns", list(&r.burns, |b| obj(&[("burnTime", n(b.burn_time)), ("propellant", n(b.propellant)), ("deltaV", n(b.delta_v))]))),
        ("deltaV", n(r.delta_v)),
        ("propellantUsed", n(r.propellant_used)),
        ("elapsed", n(r.elapsed)),
        ("finalT", n(r.final_t)),
        ("finalState", arr(&r.final_state)),
        ("steps", r.steps.to_string()),
        ("digest", s(&r.digest)),
        (
            "stages",
            list(&r.stages, |x| {
                obj(&[
                    ("stage", x.stage.to_string()),
                    ("propellantUsed", n(x.propellant_used)),
                    ("propellantLeft", n(x.propellant_left)),
                    ("deltaV", n(x.delta_v)),
                    ("ascentDeltaV", n(x.ascent_delta_v)),
                    ("separatedAt", x.separated_at.map_or("null".into(), n)),
                    ("droppedInAscent", x.dropped_in_ascent.to_string()),
                ])
            }),
        ),
        ("totalDeltaV", n(r.total_delta_v)),
    ];
    if let Some(l) = &r.launch {
        f.push(("launch", obj(&[("t", n(l.t)), ("state", arr(&l.state)), ("geocentric", arr(&l.geocentric)), ("inclinationDeg", n(l.inclination_deg))])));
    }
    match r.ascent.as_ref().map(|a| &a.detail) {
        Some(AscentDetail::Parking(a)) => f.push(("ascent", parking(a))),
        Some(AscentDetail::Direct(a)) => f.push(("directAscent", direct(a))),
        None => {}
    }
    obj(&f)
}

/// Evaluation in the TypeScript's shape (see the module note for `objective`).
pub fn evaluation(e: &Evaluation) -> String {
    let mut goal = 0usize;
    let objectives = list(&e.objectives, |o| {
        let id = match &o.objective {
            Objective::MaxDeltaV(m) => obj(&[("kind", s("max-delta-v")), ("max", n(*m))]),
            Objective::MaxTime(m) => obj(&[("kind", s("max-time")), ("max", n(*m))]),
            _ => {
                goal += 1;
                obj(&[("goal", (goal - 1).to_string())])
            }
        };
        let mut f = vec![("objective", id), ("ok", o.ok.to_string())];
        if let Some(t) = o.at {
            f.push(("at", n(t)));
        }
        f.push(("detail", s(&o.detail)));
        obj(&f)
    });
    let mut f = vec![
        ("success", e.success.to_string()),
        ("objectives", objectives),
        ("deltaV", n(e.delta_v)),
        ("ascentDeltaV", n(e.ascent_delta_v)),
        ("flightDeltaV", n(e.flight_delta_v)),
        ("missionTime", n(e.mission_time)),
        ("score", n(e.score)),
    ];
    if let Some(k) = &e.keys {
        f.push(("keys", obj(&[("score", n(k.score)), ("deltaV", n(k.delta_v)), ("time", n(k.time))])));
    }
    if let Some(v) = &e.rule_violations {
        f.push(("ruleViolations", list(v, |x| s(x))));
    }
    if let Some(x) = &e.site {
        f.push(("site", s(x)));
    }
    obj(&f)
}
