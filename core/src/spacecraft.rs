//! Spacecraft dynamics and `propagate`: port of the former
//! src/physics/spacecraft.ts (deleted; this is now the only implementation).
//!
//! Forces: point masses, J2 in closed form, the terms above J2 (closed J4,
//! zonal series, or the full field in the body-fixed frame) times the taper,
//! the Sun's 1PN term, finite burns in the inertial or orbital frame. The
//! integrator stops exactly on every ignition, cutoff and depletion time.

use crate::dop853::{Dop853, DopError, Rhs};
use crate::fine_field::FineField;
use crate::galilean::GalileanFields;
use crate::gravity::{HarmonicField, TesseralTerm, ZonalSeries};
use crate::small_moons::SMALL_MOONS_MODEL;
use crate::orientation::{poles_at, BodyFrame, IauRotation, PoleTable, PrimeMeridianKind, POLE_NODE_SPACING};

pub const G0: f64 = 9.80665;
pub const STATE_SIZE: usize = 7;
const C_LIGHT: f64 = 299792458.0;
const C2: f64 = C_LIGHT * C_LIGHT;

/// Massive-body positions as a function of time.
pub trait Ephemeris {
    fn count(&self) -> usize;
    fn gm(&self) -> &[f64];
    fn positions(&mut self, t: f64, out: &mut [f64]);
    fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]);
    /// The bits of `positions` for `body` and at least the rest of its system.
    fn system_positions(&mut self, _body: usize, t: f64, out: &mut [f64]) {
        self.positions(t, out);
    }
    /// Every body's position and velocity: the bits of `body_state`, for less than one at a time.
    fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]) {
        let mut s = [0.0; 6];
        for b in 0..self.count() {
            self.body_state(b, t, &mut s);
            pos[3 * b..3 * b + 3].copy_from_slice(&s[..3]);
            vel[3 * b..3 * b + 3].copy_from_slice(&s[3..]);
        }
    }
    /// The small moons (small_moons.rs), which come after `count` bodies: where they are from their planets, 3 numbers each.
    fn small_offsets(&mut self, _t: f64, _out: &mut [f64]) {}
    /// Per body, a bound on its acceleration anywhere in [ta, tb] (infinity: none known).
    fn accel_bounds(&mut self, _ta: f64, _tb: f64, out: &mut [f64]) {
        out.fill(f64::INFINITY);
    }
}

impl Ephemeris for crate::cheb::ChebEphemeris {
    fn count(&self) -> usize {
        self.layout.count
    }
    fn gm(&self) -> &[f64] {
        &self.gm
    }
    #[inline]
    fn positions(&mut self, t: f64, out: &mut [f64]) {
        if self.builder.is_some() {
            let k = self.chunk_index(t);
            self.ensure_chunk(k);
        }
        crate::cheb::ChebEphemeris::positions(self, t, out)
    }
    #[inline]
    fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]) {
        if self.builder.is_some() {
            let k = self.chunk_index(t);
            self.ensure_chunk(k);
        }
        crate::cheb::ChebEphemeris::body_state(self, body, t, out)
    }
    #[inline]
    fn system_positions(&mut self, body: usize, t: f64, out: &mut [f64]) {
        if self.builder.is_some() {
            let k = self.chunk_index(t);
            self.ensure_chunk(k);
        }
        crate::cheb::ChebEphemeris::system_positions(self, body, t, out)
    }
    fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]) {
        if self.builder.is_some() {
            let k = self.chunk_index(t);
            self.ensure_chunk(k);
        }
        self.evaluate(t, pos, Some(vel))
    }
    #[inline]
    fn small_offsets(&mut self, t: f64, out: &mut [f64]) {
        if self.builder.is_some() {
            let k = self.chunk_index(t);
            self.ensure_chunk(k);
        }
        crate::cheb::ChebEphemeris::small_offsets(self, t, out)
    }
    fn accel_bounds(&mut self, ta: f64, tb: f64, out: &mut [f64]) {
        crate::cheb::ChebEphemeris::accel_bounds(self, ta, tb, out)
    }
}

/// Bodies that never move (FixedBodies).
pub struct FixedBodies {
    pub gm: Vec<f64>,
    pub pos: Vec<f64>,
}
impl Ephemeris for FixedBodies {
    fn count(&self) -> usize {
        self.gm.len()
    }
    fn gm(&self) -> &[f64] {
        &self.gm
    }
    fn positions(&mut self, _t: f64, out: &mut [f64]) {
        out.copy_from_slice(&self.pos);
    }
    fn body_state(&mut self, body: usize, _t: f64, out: &mut [f64]) {
        out[0] = self.pos[3 * body];
        out[1] = self.pos[3 * body + 1];
        out[2] = self.pos[3 * body + 2];
        out[3] = 0.0;
        out[4] = 0.0;
        out[5] = 0.0;
    }
}

/// BodyOblateness of the TypeScript.
#[derive(Clone, Debug)]
pub struct BodyField {
    pub j2: f64,
    pub j4: Option<f64>,
    pub jn: Option<Vec<f64>>,
    pub tesseral: Vec<TesseralTerm>,
    pub prime_meridian: PrimeMeridianKind,
    pub taper: Option<(f64, f64)>,
    pub radius: f64,
    pub pole: [f64; 3],
    pub rotation: Option<IauRotation>,
}

fn zonal_coefficients(ob: &BodyField) -> Vec<f64> {
    if let Some(jn) = &ob.jn {
        return jn.clone();
    }
    match ob.j4 {
        Some(j4) if j4 != 0.0 => vec![ob.j2, 0.0, j4],
        _ => vec![ob.j2],
    }
}

/// The per-ephemeris force model (what propagate() derives from the ephemeris
/// before integrating), built once and reused by every propagation. Its
/// tables and scratch arrays are caches of pure functions of t.
pub struct ForceModel {
    n_bodies: usize,
    gm: Vec<f64>,
    rel_body: Option<usize>,
    z_body: Vec<usize>,
    z_pole: Vec<f64>,
    z_tabs: Vec<PoleTable>,
    z_tab_off: Vec<usize>,
    z_series: Vec<Option<ZonalSeries>>,
    z_f2: Vec<f64>,
    z_f4: Vec<f64>,
    z_field: Vec<Option<HarmonicField>>,
    z_frame: Vec<Option<BodyFrame>>,
    z_kind: Vec<u8>,
    z_ti2: Vec<f64>,
    z_to2: Vec<f64>,
    z_ti: Vec<f64>,
    z_tw: Vec<f64>,
    /// Physics model 6: the finer fields, and per z_body the index of its own, flown in place of its terms above J2.
    fine: Vec<Fine>,
    z_fine: Vec<Option<usize>>,
    fine_on: bool,
    /// Where physics model 6 takes the far bodies together: at most one holds a craft at a time.
    far: Vec<FarPull>,
    /// Physics model 6: the shapes of Jupiter's four large moons.
    galilean: Option<GalileanFields>,
    /// Physics model 7: the small moons, (planet, GM) each.
    small: Vec<(usize, f64)>,
    small_on: bool,
}

/// A body with a finer field, and its body-fixed frame.
struct Fine {
    body: usize,
    gm: f64,
    /// The body has no older field: this one holds J2 as well, and ends where its tapers do.
    alone: bool,
    field: FineField,
    frame: BodyFrame,
    /// The frame at time mat_t (bits).
    mat: [f64; 9],
    mat_t: u64,
}

impl Fine {
    /// Adds the field's pull at the offset (rx, ry, rz), within its reach. `pole`: the body's at t, where it is at hand.
    #[inline]
    fn add(&mut self, t: f64, r: [f64; 3], pole: Option<[f64; 3]>, out: &mut [f64; 3]) {
        if self.mat_t != t.to_bits() {
            match pole {
                Some([px, py, pz]) => self.frame.matrix_with_pole(t, px, py, pz, &mut self.mat),
                None => self.frame.at(t, &mut self.mat),
            }
            self.mat_t = t.to_bits();
        }
        self.field.add_icrf(self.gm, r[0], r[1], r[2], &self.mat, out);
    }
}

/// Physics model 6, within `reach2` of a planet or the Moon (the center): the Sun and the center's own system pull on the craft one by
/// one, and everything else as on the center, plus the gradient there times the offset. What that leaves out grows with the
/// square of the offset: docs/lunar-gravity.md, "Far bodies together", has it for every center. The pull and the gradient
/// are fitted per `span` of time from exact values at Chebyshev points, so they are functions of time alone, and lie inside one
/// chunk of the ephemeris as the span does.
#[derive(Clone)]
struct FarPull {
    center: usize,
    /// The bodies taken one by one besides the Sun: the center's planet, then its moons.
    ones: Vec<usize>,
    /// Around the Moon: the Earth, whose terms above J2 are in the fit. (Their gradient is left out: under 6e-12 m/s^2.)
    j2_only: Option<usize>,
    reach2: f64,
    span: f64,
    /// Chebyshev points (cosines), then two fits by the parity of their span: coefficients of the pull, and of the
    /// gradient (xx, yy, zz, xy, xz, yz), which hardly changes, to degree 1.
    x: [f64; FAR_POINTS],
    k: [f64; 2],
    pull: [[[f64; 3]; FAR_POINTS]; 2],
    gradient: [[[f64; 6]; 2]; 2],
}
const FAR_POINTS: usize = 8;

/// See Deriv::small_step.
const SMALL_STEP: f64 = 0.5;

/// A place to take the far bodies together: within `reach` m of body `center`, one of `system` (a planet, then its moons), with
/// a fit per `span` s, which has to divide a chunk of the ephemeris.
pub struct FarSpec {
    pub center: usize,
    pub system: Vec<usize>,
    pub reach: f64,
    pub span: f64,
}

impl FarPull {
    fn new(s: FarSpec) -> Self {
        let x = std::array::from_fn(|i| crate::dmath::sincos((2 * i + 1) as f64 * std::f64::consts::PI / (2 * FAR_POINTS) as f64).1);
        let j2_only = Some(s.system[0]).filter(|&p| p != s.center);
        FarPull { center: s.center, ones: s.system, j2_only, reach2: s.reach * s.reach, span: s.span, x, k: [f64::NAN; 2], pull: Default::default(), gradient: Default::default() }
    }

    /// The pull at t on a craft `d` from the body's center (the span's fit is there).
    #[inline]
    fn at(&self, slot: usize, t: f64, d: [f64; 3]) -> [f64; 3] {
        let x = (t - self.k[slot] * self.span) * (2.0 / self.span) - 1.0;
        let c = &self.pull[slot];
        let mut a: [f64; 3] = std::array::from_fn(|j| c[0][j] + x * c[1][j]);
        let (mut t0, mut t1) = (1.0, x);
        for c in &c[2..] {
            (t0, t1) = (t1, 2.0 * x * t1 - t0);
            for j in 0..3 {
                a[j] += t1 * c[j];
            }
        }
        let [g0, g1] = &self.gradient[slot];
        let g: [f64; 6] = std::array::from_fn(|j| g0[j] + x * g1[j]);
        [
            a[0] + (g[0] * d[0] + g[3] * d[1] + g[4] * d[2]),
            a[1] + (g[3] * d[0] + g[1] * d[1] + g[5] * d[2]),
            a[2] + (g[4] * d[0] + g[5] * d[1] + g[2] * d[2]),
        ]
    }
}

/// A point mass at the offset (dx, dy, dz) from the craft.
#[inline(always)]
fn add_point(gm: f64, dx: f64, dy: f64, dz: f64, a: &mut [f64; 3]) {
    let d2 = dx * dx + dy * dy + dz * dz;
    let k = gm / (d2 * d2.sqrt());
    a[0] += k * dx;
    a[1] += k * dy;
    a[2] += k * dz;
}

/// J2 of a body, at the offset (rx, ry, rz) from it; sp: its component along the pole.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn add_j2(f2: f64, rx: f64, ry: f64, rz: f64, pole: &[f64], r2: f64, sp: f64, a: &mut [f64; 3]) {
    let f = f2 / (r2 * r2 * r2.sqrt());
    let c1 = 1.0 - (5.0 * sp * sp) / r2;
    a[0] += f * (c1 * rx + 2.0 * sp * pole[0]);
    a[1] += f * (c1 * ry + 2.0 * sp * pole[1]);
    a[2] += f * (c1 * rz + 2.0 * sp * pole[2]);
}

/// The first physics model that flies the finer fields (issue #281).
pub const FINE_FIELD_MODEL: u32 = 6;

impl ForceModel {
    /// `fields[i]`: body i's field (None: point mass only). `relativity`: the Sun's index.
    pub fn new(gm: &[f64], fields: &[Option<BodyField>], relativity: Option<usize>) -> Self {
        let mut m = ForceModel {
            n_bodies: gm.len(),
            gm: gm.to_vec(),
            rel_body: relativity,
            z_body: vec![], z_pole: vec![], z_tabs: vec![], z_tab_off: vec![], z_series: vec![], z_f2: vec![], z_f4: vec![],
            z_field: vec![], z_frame: vec![], z_kind: vec![], z_ti2: vec![], z_to2: vec![], z_ti: vec![], z_tw: vec![],
            fine: vec![], z_fine: vec![], fine_on: false, far: vec![], galilean: None, small: vec![], small_on: false,
        };
        for (i, ob) in fields.iter().enumerate() {
            let Some(ob) = ob else { continue };
            let q = m.z_body.len();
            m.z_body.push(i);
            m.z_pole.extend_from_slice(&ob.pole);
            if let Some(rot) = &ob.rotation {
                m.z_tabs.push(PoleTable::new(rot.clone(), POLE_NODE_SPACING));
                m.z_tab_off.push(3 * q);
            }
            let jn = zonal_coefficients(ob);
            let tess: Vec<TesseralTerm> = ob.tesseral.iter().copied().filter(|r| r.2 != 0.0 || r.3 != 0.0).collect();
            let r2 = ob.radius * ob.radius;
            m.z_f2.push(-1.5 * jn[0] * gm[i] * r2);
            let mut hi = jn.clone();
            hi[0] = 0.0;
            let only_j4 = tess.is_empty() && hi.iter().enumerate().all(|(n, &j)| n == 2 || j == 0.0);
            m.z_f4.push(if only_j4 && hi.len() > 2 { 0.125 * hi[2] * gm[i] * r2 * r2 } else { 0.0 });
            let (ti, to) = match ob.taper {
                Some((a, b)) => {
                    assert!(a >= 0.0 && b > a, "body {i}: taper needs 0 <= inner < outer");
                    (a * ob.radius, b * ob.radius)
                }
                None => (f64::INFINITY, f64::INFINITY),
            };
            m.z_ti.push(ti);
            m.z_ti2.push(ti * ti);
            m.z_to2.push(to * to);
            m.z_tw.push(1.0 / (to - ti));
            if !tess.is_empty() {
                m.z_kind.push(2);
                m.z_series.push(None);
                m.z_field.push(Some(HarmonicField::new(&hi, &tess, ob.radius)));
                let rot = ob.rotation.clone().expect("tesseral terms need a rotation model");
                m.z_frame.push(Some(BodyFrame::new(rot, ob.prime_meridian, POLE_NODE_SPACING)));
            } else {
                let none = hi.iter().all(|&j| j == 0.0);
                m.z_kind.push(if none { 0 } else if only_j4 { 3 } else { 1 });
                m.z_series.push(if none || only_j4 { None } else { Some(ZonalSeries::new(&hi, ob.radius)) });
                m.z_field.push(None);
                m.z_frame.push(None);
            }
        }
        m.z_fine = vec![None; m.z_body.len()];
        m
    }

    /// Give `body` a finer field, flown once `fly_model` asks for it: in place of its older terms above J2 if it has a
    /// field, else as its only one.
    pub fn set_fine(&mut self, body: usize, field: FineField, frame: BodyFrame) {
        let q = self.z_body.iter().position(|&b| b == body);
        if let Some(q) = q {
            self.z_fine[q] = Some(self.fine.len());
        }
        self.fine.push(Fine { body, gm: self.gm[body], alone: q.is_none(), field, frame, mat: [0.0; 9], mat_t: NAN_BITS });
    }

    /// Where the far bodies pull together, once `fly_model` asks for it. None may overlap.
    pub fn set_far(&mut self, far: Vec<FarSpec>) {
        self.far = far.into_iter().map(FarPull::new).collect();
    }

    /// Give Jupiter's four large moons their fields, flown from the same physics model on as the finer fields.
    pub fn set_galilean(&mut self, fields: GalileanFields) {
        self.galilean = Some(fields);
    }

    /// The ephemeris's small moons, in its order: (planet, GM). They pull from their own physics model on, within the FarPull
    /// of their planet. Its GM has theirs in it (it was a system's barycenter before), so what they add is their pull from where
    /// they are less their pull from the planet's center: farther out than the FarPull reaches, under 1e-12 m/s^2.
    pub fn set_small(&mut self, small: Vec<(usize, f64)>) {
        assert!(small.iter().all(|&(p, _)| self.far.iter().any(|f| f.center == p)), "a small moon's planet needs a FarPull");
        self.small = small;
    }

    /// The FarPull around the planet of the small moons that pull (there is one such planet).
    fn small_place(&self) -> Option<usize> {
        let &(planet, _) = self.small.first().filter(|_| self.small_on)?;
        self.far.iter().position(|f| f.center == planet)
    }

    /// For a test's made-up bodies, without the finer fields that fly_model asks for.
    #[cfg(test)]
    pub fn fly_galilean_only(&mut self) {
        self.fine_on = true;
    }

    /// The terms above J2 of field q's body at the offset (rx, ry, rz): closed ones go to `a`, series to `field`. The
    /// poles are those at t; `mat`: the body-fixed frame, if `mat_t` is t.
    #[inline(always)]
    #[allow(clippy::too_many_arguments)]
    fn add_above_j2(&mut self, q: usize, t: f64, rx: f64, ry: f64, rz: f64, r2: f64, sp: f64, mat: &mut [f64], mat_t: &mut u64, a: &mut [f64; 3], field: &mut [f64; 3]) {
        if let (true, Some(i)) = (self.fine_on, self.z_fine[q]) {
            let fine = &mut self.fine[i];
            if r2 < fine.field.reach2() {
                let pole = [self.z_pole[3 * q], self.z_pole[3 * q + 1], self.z_pole[3 * q + 2]];
                fine.add(t, [rx, ry, rz], Some(pole), field);
            }
            return;
        }
        let kind = self.z_kind[q];
        if kind == 0 || r2 >= self.z_to2[q] {
            return;
        }
        let gm = self.gm[self.z_body[q]];
        let (px, py, pz) = (self.z_pole[3 * q], self.z_pole[3 * q + 1], self.z_pole[3 * q + 2]);
        let mut w = 1.0;
        if r2 > self.z_ti2[q] {
            let sx = (r2.sqrt() - self.z_ti[q]) * self.z_tw[q];
            w = 1.0 - sx * sx * sx * (10.0 - sx * (15.0 - 6.0 * sx));
        }
        if kind == 3 {
            let r = r2.sqrt();
            let u = sp / r;
            let u2 = u * u;
            let f4 = (w * self.z_f4[q]) / (r2 * r2 * r2 * r);
            let cr = f4 * (315.0 * u2 * u2 - 210.0 * u2 + 15.0);
            let cp = f4 * r * u * (140.0 * u2 - 60.0);
            a[0] += cr * rx - cp * px;
            a[1] += cr * ry - cp * py;
            a[2] += cr * rz - cp * pz;
        } else if kind == 1 {
            self.z_series[q].as_ref().unwrap().add(gm, rx, ry, rz, px, py, pz, field, w);
        } else {
            if *mat_t != t.to_bits() {
                self.z_frame[q].as_mut().unwrap().matrix_with_pole(t, px, py, pz, mat);
                *mat_t = t.to_bits();
            }
            self.z_field[q].as_mut().unwrap().add_icrf(gm, rx, ry, rz, mat, field, w);
        }
    }

    /// The finer fields of bodies that have no older one; `among`: only of those FarPull `among` takes one by one. `bp`: positions at t.
    #[inline]
    fn add_alone(&mut self, t: f64, x: f64, y: f64, z: f64, bp: &[f64], among: Option<usize>, field: &mut [f64; 3]) {
        if !self.fine_on {
            return;
        }
        for f in self.fine.iter_mut().filter(|f| f.alone) {
            if among.is_some_and(|n| !self.far[n].ones.contains(&f.body)) {
                continue;
            }
            let r = [x - bp[3 * f.body], y - bp[3 * f.body + 1], z - bp[3 * f.body + 2]];
            if r[0] * r[0] + r[1] * r[1] + r[2] * r[2] < f.field.reach2() {
                f.add(t, r, None, field);
            }
        }
    }

    /// The forces of a physics model: its plans fly with them from here on (until the next call).
    pub fn fly_model(&mut self, model: u32) {
        self.fine_on = model >= FINE_FIELD_MODEL;
        self.small_on = model >= SMALL_MOONS_MODEL;
        for f in &mut self.fine {
            f.field.upto = f.field.degree;
        }
        assert!(!self.fine_on || !self.fine.is_empty(), "physics model {model} needs the finer fields (data.rs ephemeris)");
    }

    /// Leave out the finer fields' degrees above `degree` until the next fly_model. (Not in the fits of far bodies, which stay: make_far.)
    pub fn fine_upto(&mut self, degree: usize) {
        for f in &mut self.fine {
            f.field.upto = f.field.degree.min(degree.max(2));
        }
    }

    pub fn point_masses(gm: &[f64]) -> Self {
        Self::new(gm, &vec![None; gm.len()], None)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BurnFrame {
    Inertial,
    Orbital { body: usize },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Burn {
    pub t_start: f64,
    pub duration: f64,
    pub thrust: f64,
    pub isp: f64,
    pub direction: [f64; 3],
    pub frame: BurnFrame,
}

#[derive(Debug, Clone)]
pub struct PropagateResult {
    pub t: f64,
    pub y: [f64; 7],
    pub accepted: u64,
    pub rejected: u64,
    pub stopped: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PropagateError {
    InvalidBurn(String),
    Integrator(DopError),
}

/// The right-hand side of one propagation: the force model, the ephemeris and the burn state.
struct Deriv<'a, E: Ephemeris> {
    ephem: &'a mut E,
    fm: &'a mut ForceModel,
    rtol: f64,
    body_pos: Vec<f64>,
    ref_state: [f64; 6],
    sun_state: [f64; 6],
    z_mat: Vec<f64>,
    z_mat_t: Vec<u64>,
    /// The time body_pos holds every body at.
    pos_t: u64,
    /// The FarPull the last evaluation was in: the next one probably is too, and starts with few positions.
    near: Option<usize>,
    /// The time body_pos holds the bodies of near_positions(near_of) at.
    near_t: u64,
    near_of: usize,
    /// Where the small moons are from their planets, at time small_t.
    small_pos: Vec<f64>,
    small_t: u64,
    pole_t: u64,
    sun_t: u64,
    ref_t: u64,
    ref_body: isize,
    active: Option<Burn>,
    active_index: isize,
    ux: f64,
    uy: f64,
    uz: f64,
    error: Option<String>,
}

const NAN_BITS: u64 = 0x7ff8_0000_0000_0001; // never the bits of a time

impl<E: Ephemeris> Rhs for Deriv<'_, E> {
    #[inline]
    fn eval(&mut self, t: f64, y: &[f64], out: &mut [f64]) {
        let x = y[0];
        let yy = y[1];
        let z = y[2];
        let tb = t.to_bits();
        // A function of the state alone, as no two FarPulls overlap; `near` only says which positions to work out first.
        self.near = match self.near {
            Some(n) if tb != self.pos_t => {
                if tb != self.near_t || n != self.near_of {
                    self.near_positions(n, t);
                }
                Some(n).filter(|&n| self.is_near(n, x, yy, z))
            }
            _ => None,
        };
        if self.near.is_none() {
            self.all_positions(t);
            self.near = (0..self.fm.far.len()).find(|&n| self.is_near(n, x, yy, z));
        }
        let [mut ax, mut ay, mut az] = match self.near {
            Some(n) => self.pull_near(n, t, x, yy, z),
            None => self.pull(t, x, yy, z),
        };

        let fm = &*self.fm;
        if let Some(rb) = fm.rel_body {
            if tb != self.sun_t {
                self.ephem.body_state(rb, t, &mut self.sun_state);
                self.sun_t = tb;
            }
            let s = &self.sun_state;
            let rx = x - s[0];
            let ry = yy - s[1];
            let rz = z - s[2];
            let vx = y[3] - s[3];
            let vy = y[4] - s[4];
            let vz = y[5] - s[5];
            let mu = fm.gm[rb];
            let r2 = rx * rx + ry * ry + rz * rz;
            let r = r2.sqrt();
            let f = mu / (C2 * r2 * r);
            let cr = f * ((4.0 * mu) / r - (vx * vx + vy * vy + vz * vz));
            let cv = f * 4.0 * (rx * vx + ry * vy + rz * vz);
            ax += cr * rx + cv * vx;
            ay += cr * ry + cv * vy;
            az += cr * rz + cv * vz;
        }

        let mut mdot = 0.0;
        if let Some(active) = &self.active {
            let mut tx = self.ux;
            let mut ty = self.uy;
            let mut tz = self.uz;
            if let BurnFrame::Orbital { body } = active.frame {
                if tb != self.ref_t || self.ref_body != body as isize {
                    self.ephem.body_state(body, t, &mut self.ref_state);
                    self.ref_t = tb;
                    self.ref_body = body as isize;
                }
                let r = &self.ref_state;
                let rx = x - r[0];
                let ry = yy - r[1];
                let rz = z - r[2];
                let vx = y[3] - r[3];
                let vy = y[4] - r[4];
                let vz = y[5] - r[5];
                let v2 = vx * vx + vy * vy + vz * vz;
                if !(v2 > 0.0) {
                    self.error.get_or_insert_with(|| format!("burn {}: orbital frame undefined (zero velocity relative to body {body})", self.active_index));
                }
                let v_inv = 1.0 / v2.sqrt();
                let px = vx * v_inv;
                let py = vy * v_inv;
                let pz = vz * v_inv;
                let mut nx = ry * vz - rz * vy;
                let mut ny = rz * vx - rx * vz;
                let mut nz = rx * vy - ry * vx;
                let n2 = nx * nx + ny * ny + nz * nz;
                if !(n2 > 0.0) {
                    self.error.get_or_insert_with(|| format!("burn {}: orbital frame undefined (velocity parallel to radius from body {body})", self.active_index));
                }
                let n_inv = 1.0 / n2.sqrt();
                nx *= n_inv;
                ny *= n_inv;
                nz *= n_inv;
                let ox = py * nz - pz * ny;
                let oy = pz * nx - px * nz;
                let oz = px * ny - py * nx;
                tx = self.ux * px + self.uy * nx + self.uz * ox;
                ty = self.ux * py + self.uy * ny + self.uz * oy;
                tz = self.ux * pz + self.uy * nz + self.uz * oz;
            }
            let a_thrust = active.thrust / y[6];
            ax += a_thrust * tx;
            ay += a_thrust * ty;
            az += a_thrust * tz;
            mdot = -active.thrust / (active.isp * G0);
        }
        out[0] = y[3];
        out[1] = y[4];
        out[2] = y[5];
        out[3] = ax;
        out[4] = ay;
        out[5] = az;
        out[6] = mdot;
    }

    #[inline]
    fn scale(&self, y: &[f64], y_new: &[f64], scale: &mut [f64]) {
        const ATOL_R: f64 = 1e-3;
        const ATOL_V: f64 = 1e-9;
        const ATOL_M: f64 = 1e-9;
        let rtol = self.rtol;
        let r0 = (y[0] * y[0] + y[1] * y[1] + y[2] * y[2]).sqrt();
        let r1 = (y_new[0] * y_new[0] + y_new[1] * y_new[1] + y_new[2] * y_new[2]).sqrt();
        let v0 = (y[3] * y[3] + y[4] * y[4] + y[5] * y[5]).sqrt();
        let v1 = (y_new[3] * y_new[3] + y_new[4] * y_new[4] + y_new[5] * y_new[5]).sqrt();
        let sr = ATOL_R + rtol * (if r0 > r1 { r0 } else { r1 });
        let sv = ATOL_V + rtol * (if v0 > v1 { v0 } else { v1 });
        scale[0] = sr;
        scale[1] = sr;
        scale[2] = sr;
        scale[3] = sv;
        scale[4] = sv;
        scale[5] = sv;
        scale[6] = ATOL_M + rtol * (if y[6] > y_new[6] { y[6] } else { y_new[6] });
    }

    fn take_error(&mut self) -> Option<String> {
        self.error.take()
    }
}

/// The coast derivative (no burn) at (t, y), as propagate() evaluates it.
pub fn coast_derivative<E: Ephemeris>(ephem: &mut E, fm: &mut ForceModel, t: f64, y: &[f64], out: &mut [f64]) {
    let n = ephem.count();
    let nz = fm.z_body.len();
    let mut rhs = Deriv::new(ephem, fm, 1e-12, n, nz);
    rhs.eval(t, y, out);
}

impl<'a, E: Ephemeris> Deriv<'a, E> {
    #[inline]
    fn all_positions(&mut self, t: f64) {
        if t.to_bits() != self.pos_t {
            self.ephem.positions(t, &mut self.body_pos);
            (self.pos_t, self.near_t) = (t.to_bits(), t.to_bits());
        }
    }

    /// Only the bodies `pull_near` takes one by one; the others' positions are left as they were.
    #[inline]
    fn near_positions(&mut self, n: usize, t: f64) {
        (self.pos_t, self.near_t, self.near_of) = (NAN_BITS, t.to_bits(), n);
        self.ephem.system_positions(self.fm.far[n].center, t, &mut self.body_pos);
        if let Some(sun) = self.fm.rel_body {
            self.ephem.body_state(sun, t, &mut self.sun_state);
            self.sun_t = t.to_bits();
            self.body_pos[3 * sun..3 * sun + 3].copy_from_slice(&self.sun_state[..3]);
        }
    }

    /// Within the reach of FarPull n (body_pos: at least near_positions').
    #[inline]
    fn is_near(&self, n: usize, x: f64, y: f64, z: f64) -> bool {
        let far = &self.fm.far[n];
        let b = &self.body_pos[3 * far.center..][..3];
        let (dx, dy, dz) = (x - b[0], y - b[1], z - b[2]);
        self.fm.fine_on && dx * dx + dy * dy + dz * dz < far.reach2
    }

    /// The gravity of every body at t (all_positions), without the Sun's 1PN term.
    #[inline]
    fn pull(&mut self, t: f64, x: f64, y: f64, z: f64) -> [f64; 3] {
        let tb = t.to_bits();
        self.all_positions(t);
        let fm = &mut *self.fm;
        let bp = &self.body_pos;
        let mut a = [0.0; 3];
        for i in 0..fm.n_bodies {
            add_point(fm.gm[i], bp[3 * i] - x, bp[3 * i + 1] - y, bp[3 * i + 2] - z, &mut a);
        }
        if !fm.z_tabs.is_empty() && tb != self.pole_t {
            poles_at(&mut fm.z_tabs, t, &mut fm.z_pole, &fm.z_tab_off);
            self.pole_t = tb;
        }
        let mut field_acc = [0.0f64; 3];
        for q in 0..fm.z_body.len() {
            let i = fm.z_body[q];
            let rx = x - bp[3 * i];
            let ry = y - bp[3 * i + 1];
            let rz = z - bp[3 * i + 2];
            let p = &fm.z_pole[3 * q..3 * q + 3];
            let r2 = rx * rx + ry * ry + rz * rz;
            let sp = rx * p[0] + ry * p[1] + rz * p[2];
            add_j2(fm.z_f2[q], rx, ry, rz, p, r2, sp, &mut a);
            fm.add_above_j2(q, t, rx, ry, rz, r2, sp, &mut self.z_mat[9 * q..9 * q + 9], &mut self.z_mat_t[q], &mut a, &mut field_acc);
        }
        fm.add_alone(t, x, y, z, bp, None, &mut field_acc);
        for j in 0..3 {
            a[j] += field_acc[j];
        }
        if let (Some(g), true) = (&mut fm.galilean, fm.fine_on) {
            g.add(t, x, y, z, bp, &mut a);
        }
        a
    }

    /// `pull` within FarPull n: the Sun, the system there with its fields, and the rest together.
    fn pull_near(&mut self, n: usize, t: f64, x: f64, y: f64, z: f64) -> [f64; 3] {
        let slot = self.fit_far(n, t);
        let fm = &mut *self.fm;
        let bp = &self.body_pos;
        let mut a = [0.0; 3];
        for i in fm.rel_body.into_iter().chain(fm.far[n].ones.iter().copied()) {
            add_point(fm.gm[i], bp[3 * i] - x, bp[3 * i + 1] - y, bp[3 * i + 2] - z, &mut a);
        }
        let mut field_acc = [0.0; 3];
        for q in 0..fm.z_body.len() {
            let i = fm.z_body[q];
            if !fm.far[n].ones.contains(&i) {
                continue;
            }
            if let Some(n) = fm.z_tab_off.iter().position(|&o| o == 3 * q) {
                fm.z_tabs[n].at(t, &mut fm.z_pole[3 * q..3 * q + 3]);
                self.pole_t = NAN_BITS;
            }
            let (rx, ry, rz) = (x - bp[3 * i], y - bp[3 * i + 1], z - bp[3 * i + 2]);
            let p = &fm.z_pole[3 * q..3 * q + 3];
            let r2 = rx * rx + ry * ry + rz * rz;
            let sp = rx * p[0] + ry * p[1] + rz * p[2];
            add_j2(fm.z_f2[q], rx, ry, rz, p, r2, sp, &mut a);
            if fm.far[n].j2_only != Some(i) {
                fm.add_above_j2(q, t, rx, ry, rz, r2, sp, &mut self.z_mat[9 * q..9 * q + 9], &mut self.z_mat_t[q], &mut a, &mut field_acc);
            }
        }
        fm.add_alone(t, x, y, z, bp, Some(n), &mut field_acc);
        // The shapes of Jupiter's moons: they end inside its FarPull, and only there are its place and its moons' at hand.
        if let Some(g) = fm.galilean.as_mut().filter(|g| fm.far[n].ones.contains(&g.jupiter())) {
            g.add(t, x, y, z, bp, &mut field_acc);
        }
        let far = &fm.far[n];
        let c = &bp[3 * far.center..][..3];
        let d = [x - c[0], y - c[1], z - c[2]];
        let center = far.center;
        let far = far.at(slot, t, d);
        for j in 0..3 {
            a[j] += field_acc[j] + far[j];
        }
        if fm.small_on {
            for j in 0..fm.small.len() {
                let (planet, gm) = fm.small[j];
                if planet == center {
                    if self.small_t != t.to_bits() {
                        self.ephem.small_offsets(t, &mut self.small_pos);
                        self.small_t = t.to_bits();
                    }
                    let m = &self.small_pos[3 * j..3 * j + 3];
                    add_point(gm, m[0] - d[0], m[1] - d[1], m[2] - d[2], &mut a);
                    add_point(-gm, -d[0], -d[1], -d[2], &mut a);
                }
            }
        }
        a
    }

    /// The longest step to try from (t, y), so that none leaps over a small moon: SMALL_STEP of the time it would take to get to
    /// one straight away. The pull of such a moon is felt for some seconds of a pass, and a step of minutes whose stages all fall
    /// outside of that knows nothing of it. A function of (t, y) alone, as a flight resumed there has to take the same step.
    fn small_step(&mut self, t: f64, y: &[f64]) -> f64 {
        let Some(n) = self.fm.small_place() else { return f64::INFINITY };
        let planet = self.fm.far[n].center;
        let mut s = [0.0; 6];
        // (Where the last stage has the planet at hand, no need to work it out to know that the craft is elsewhere.)
        if self.pos_t == t.to_bits() || self.near_t == t.to_bits() && self.near_of == n {
            if !self.is_near(n, y[0], y[1], y[2]) {
                return f64::INFINITY;
            }
        }
        self.ephem.body_state(planet, t, &mut s);
        let far = |s: &[f64; 6]| {
            let (dx, dy, dz) = (y[0] - s[0], y[1] - s[1], y[2] - s[2]);
            dx * dx + dy * dy + dz * dz
        };
        if !(far(&s) < self.fm.far[n].reach2) {
            return f64::INFINITY;
        }
        let mut most = f64::INFINITY;
        for j in 0..self.fm.small.len() {
            self.ephem.body_state(self.ephem.count() + j, t, &mut s);
            let (vx, vy, vz) = (y[3] - s[3], y[4] - s[4], y[5] - s[5]);
            // (No closer than 1 km: a craft that nothing stops at the surface still gets through.)
            let h = SMALL_STEP * (far(&s).max(1e6) / (vx * vx + vy * vy + vz * vz)).sqrt();
            if h < most {
                most = h;
            }
        }
        most
    }

    /// Make FarPull n's fit around t present; returns its slot.
    #[inline]
    fn fit_far(&mut self, n: usize, t: f64) -> usize {
        let k = (t / self.fm.far[n].span).floor();
        let slot = (k as i64 & 1) as usize;
        if self.fm.far[n].k[slot] != k {
            self.make_far(n, k, slot);
        }
        slot
    }

    #[cold]
    fn make_far(&mut self, n: usize, k: f64, slot: usize) {
        let fm = &mut *self.fm;
        let (points, span, center, j2_only) = { let f = &fm.far[n]; (f.x, f.span, f.center, f.j2_only) };
        let ones = fm.far[n].ones.clone();
        // The fit outlasts a coarser preview (fine_upto): it is always of the whole fields.
        let upto: Vec<usize> = fm.fine.iter_mut().map(|f| std::mem::replace(&mut f.field.upto, f.field.degree)).collect();
        let mut pos = vec![0.0; 3 * fm.n_bodies];
        let mut mat = [0.0; 9];
        let (mut pull, mut gradient) = ([[0.0; 3]; FAR_POINTS], [[0.0; 6]; 2]);
        for x in points {
            let t = (k + 0.5 + 0.5 * x) * span;
            self.ephem.positions(t, &mut pos);
            poles_at(&mut fm.z_tabs, t, &mut fm.z_pole, &fm.z_tab_off);
            let c: [f64; 3] = std::array::from_fn(|j| pos[3 * center + j]);
            let (mut a, mut g, mut field) = ([0.0; 3], [0.0; 6], [0.0; 3]);
            for i in (0..fm.n_bodies).filter(|&i| !ones.contains(&i) && Some(i) != fm.rel_body) {
                let d: [f64; 3] = std::array::from_fn(|j| pos[3 * i + j] - c[j]);
                add_point(fm.gm[i], d[0], d[1], d[2], &mut a);
                let r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
                let f = fm.gm[i] / (r2 * r2.sqrt());
                for (n, (i, j)) in [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)].into_iter().enumerate() {
                    g[n] += f * (3.0 * d[i] * d[j] / r2 - if i == j { 1.0 } else { 0.0 });
                }
            }
            for q in 0..fm.z_body.len() {
                let i = fm.z_body[q];
                let one = ones.contains(&i);
                if one && j2_only != Some(i) {
                    continue;
                }
                let r: [f64; 3] = std::array::from_fn(|j| c[j] - pos[3 * i + j]);
                let p = &fm.z_pole[3 * q..3 * q + 3];
                let r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
                let sp = r[0] * p[0] + r[1] * p[1] + r[2] * p[2];
                if !one {
                    add_j2(fm.z_f2[q], r[0], r[1], r[2], p, r2, sp, &mut a);
                }
                fm.add_above_j2(q, t, r[0], r[1], r[2], r2, sp, &mut mat, &mut NAN_BITS.clone(), &mut a, &mut field);
            }
            // c[n] = 2 / N sum f T_n, half of it for n = 0.
            let (mut t0, mut t1) = (1.0, x);
            for n in 0..FAR_POINTS {
                let w = t0 * if n == 0 { 1.0 } else { 2.0 } / FAR_POINTS as f64;
                for j in 0..3 {
                    pull[n][j] += w * (a[j] + field[j]);
                }
                if n < 2 {
                    for j in 0..6 {
                        gradient[n][j] += w * g[j];
                    }
                }
                (t0, t1) = (t1, 2.0 * x * t1 - t0);
            }
        }
        for (f, upto) in fm.fine.iter_mut().zip(upto) {
            f.field.upto = upto;
        }
        self.pole_t = NAN_BITS;
        let f = &mut fm.far[n];
        (f.k[slot], f.pull[slot], f.gradient[slot]) = (k, pull, gradient);
    }

    fn new(ephem: &'a mut E, fm: &'a mut ForceModel, rtol: f64, n_bodies: usize, nz: usize) -> Self {
        let small = 3 * fm.small.len();
        Deriv {
            ephem,
            fm,
            rtol,
            body_pos: vec![0.0; 3 * n_bodies],
            ref_state: [0.0; 6],
            sun_state: [0.0; 6],
            z_mat: vec![0.0; 9 * nz],
            z_mat_t: vec![NAN_BITS; nz],
            pos_t: NAN_BITS,
            near: None,
            near_t: NAN_BITS,
            near_of: 0,
            small_pos: vec![0.0; small],
            small_t: NAN_BITS,
            pole_t: NAN_BITS,
            sun_t: NAN_BITS,
            ref_t: NAN_BITS,
            ref_body: -1,
            active: None,
            active_index: -1,
            ux: 0.0,
            uy: 0.0,
            uz: 0.0,
            error: None,
        }
    }
}

/// What a step callback sees: the accepted step and dense output inside it.
pub struct StepView<'s, 'a, E: Ephemeris> {
    integ: &'s mut Dop853,
    rhs: &'s mut Deriv<'a, E>,
}
impl<E: Ephemeris> StepView<'_, '_, E> {
    pub fn t(&self) -> f64 {
        self.integ.t
    }
    pub fn t_prev(&self) -> f64 {
        self.integ.t_previous
    }
    pub fn y(&self) -> &[f64] {
        &self.integ.y
    }
    /// The step size the integrator proposes next (where a resumed run picks up).
    pub fn h_next(&self) -> f64 {
        self.integ.h
    }
    /// A burn is flying in this step.
    pub fn burning(&self) -> bool {
        self.rhs.active.is_some()
    }
    pub fn interpolate(&mut self, t: f64, out: &mut [f64]) -> Result<(), DopError> {
        self.integ.interpolate(self.rhs, t, out)
    }
    /// The state at t_prev (Dop853::y_old).
    pub fn y_old(&self) -> &[f64] {
        self.integ.y_old()
    }
    /// The step's dense-output polynomial (h, y_old, F): Dop853::dense, without y_old.
    pub fn dense(&mut self) -> Result<(f64, &[f64]), DopError> {
        self.integ.dense(self.rhs).map(|(h, _, f)| (h, f))
    }
    /// The propagation's ephemeris (the event finder reads body states inside the step).
    pub fn body_state(&mut self, body: usize, t: f64, out: &mut [f64]) {
        self.rhs.ephem.body_state(body, t, out)
    }
    /// Dop853::ends.
    pub fn ends(&self) -> [&[f64]; 4] {
        self.integ.ends()
    }
    pub fn states(&mut self, t: f64, pos: &mut [f64], vel: &mut [f64]) {
        self.rhs.ephem.states(t, pos, vel)
    }
    pub fn accel_bounds(&mut self, ta: f64, tb: f64, out: &mut [f64]) {
        self.rhs.ephem.accel_bounds(ta, tb, out)
    }
    /// Whether the craft ends the step within one of the distances `floors` (body, m), which are far smaller than a FarPull
    /// is from any body outside it. The integrator's last stage has the positions: asked before any dense output, it costs nothing.
    pub fn below(&mut self, floors: &[(usize, f64)]) -> bool {
        let (t, y) = (self.integ.t, &self.integ.y);
        let near = self.rhs.near.filter(|&n| self.rhs.near_t == t.to_bits() && self.rhs.near_of == n);
        if near.is_none() {
            self.rhs.all_positions(t);
        }
        let (fm, bp) = (&self.rhs.fm, &self.rhs.body_pos);
        // The last stage was at (t, y), so the small moons it felt are where they are at t.
        let (count, small_pos) = (fm.n_bodies, &self.rhs.small_pos);
        let felt = near.filter(|&n| fm.small_on && self.rhs.small_t == t.to_bits() && fm.small_place() == Some(n));
        floors.iter().any(|&(b, r)| {
            if b >= count {
                return felt.is_some_and(|n| {
                    let c = fm.far[n].center;
                    let d: [f64; 3] = std::array::from_fn(|i| y[i] - bp[3 * c + i] - small_pos[3 * (b - count) + i]);
                    d[0] * d[0] + d[1] * d[1] + d[2] * d[2] < r * r
                });
            }
            let (dx, dy, dz) = (y[0] - bp[3 * b], y[1] - bp[3 * b + 1], y[2] - bp[3 * b + 2]);
            near.is_none_or(|n| fm.rel_body == Some(b) || fm.far[n].ones.contains(&b)) && dx * dx + dy * dy + dz * dz < r * r
        })
    }
}

pub struct PropagateOptions {
    pub rtol: f64,
    pub dry_mass: f64,
}
impl Default for PropagateOptions {
    fn default() -> Self {
        PropagateOptions { rtol: 1e-12, dry_mass: 0.0 }
    }
}

fn validate_burns(burns: &[Burn]) -> Result<(), PropagateError> {
    for (i, b) in burns.iter().enumerate() {
        if !(b.duration > 0.0) || !(b.thrust > 0.0) || !(b.isp > 0.0) {
            return Err(PropagateError::InvalidBurn(format!("burn {i}: duration, thrust and isp must be positive")));
        }
        let [dx, dy, dz] = b.direction;
        if dx * dx + dy * dy + dz * dz == 0.0 {
            return Err(PropagateError::InvalidBurn(format!("burn {i}: zero direction")));
        }
        if i > 0 && b.t_start < burns[i - 1].t_start + burns[i - 1].duration {
            return Err(PropagateError::InvalidBurn(format!("burn {i}: burns must be sorted and must not overlap")));
        }
    }
    Ok(())
}

/// Propagate a spacecraft from t0 to t1 through a list of burns. `on_step` is
/// called after every accepted step; returning false stops the propagation.
/// One `Propagation` run to the end: exactly the steps a sliced run takes.
#[allow(clippy::too_many_arguments)]
pub fn propagate<E: Ephemeris>(
    ephem: &mut E,
    fm: &mut ForceModel,
    y0: &[f64],
    t0: f64,
    t1: f64,
    burns: &[Burn],
    opts: &PropagateOptions,
    on_step: Option<&mut dyn FnMut(&mut StepView<'_, '_, E>) -> bool>,
) -> Result<PropagateResult, PropagateError> {
    let mut p = Propagation::start(ephem, fm, y0, t0, burns, opts, None)?;
    match p.advance(ephem, fm, t1, burns, opts, u64::MAX, on_step)? {
        Some(r) => Ok(r),
        None => unreachable!("an unbounded advance runs to the end"),
    }
}

/// The segment `propagate` is integrating: its end, the burn flying in it, whether it ends with the tank dry.
#[derive(Clone, Copy)]
struct Segment {
    end: f64,
    burning: Option<usize>,
    runs_dry: bool,
}

/// A propagation that can pause between accepted steps and resume (`advance` with a step budget).
/// Everything the loop carries from one step to the next lives here, so a run advanced in slices
/// takes exactly the steps, and computes exactly the numbers, of one run to the end.
pub struct Propagation {
    integ: Dop853,
    coast_step: f64,
    active: Option<usize>,
    i: usize,
    seg: Option<Segment>,
}

impl Propagation {
    /// Start at (t0, y0). `h0`: a step size to start with (a resumed replay's next step), else the initial-step heuristic.
    #[allow(clippy::too_many_arguments)]
    pub fn start<E: Ephemeris>(ephem: &mut E, fm: &mut ForceModel, y0: &[f64], t0: f64, burns: &[Burn], opts: &PropagateOptions, h0: Option<f64>) -> Result<Propagation, PropagateError> {
        validate_burns(burns)?;
        let n_bodies = ephem.count();
        let nz = fm.z_body.len();
        let mut rhs = Deriv::new(ephem, fm, opts.rtol, n_bodies, nz);
        let mut integ = Dop853::new(STATE_SIZE);
        integ.reset(&mut rhs, t0, y0, h0);
        if let Some(e) = rhs.take_error() {
            return Err(PropagateError::Integrator(DopError::Rhs(e)));
        }
        let coast_step = integ.h;
        Ok(Propagation { integ, coast_step, active: None, i: 0, seg: None })
    }

    pub fn t(&self) -> f64 {
        self.integ.t
    }

    /// Integrate toward t1 for at most `max_steps` accepted steps. Ok(None): paused (call again);
    /// Ok(Some(result)): reached t1, or `on_step` stopped it. `burns` and `opts` must be the ones it started with.
    #[allow(clippy::too_many_arguments)]
    pub fn advance<E: Ephemeris>(
        &mut self,
        ephem: &mut E,
        fm: &mut ForceModel,
        t1: f64,
        burns: &[Burn],
        opts: &PropagateOptions,
        max_steps: u64,
        mut on_step: Option<&mut dyn FnMut(&mut StepView<'_, '_, E>) -> bool>,
    ) -> Result<Option<PropagateResult>, PropagateError> {
        let n_bodies = ephem.count();
        let nz = fm.z_body.len();
        let dry_mass = opts.dry_mass;
        let mut rhs = Deriv::new(ephem, fm, opts.rtol, n_bodies, nz);
        let err = PropagateError::Integrator;
        let integ = &mut self.integ;
        // Resuming: the right-hand side flies the active burn again (its fields are set exactly as when it started).
        if let Some(b) = self.active {
            rhs.active_index = b as isize;
            rhs.active = Some(burns[b].clone());
            let [dx, dy, dz] = burns[b].direction;
            let inv = 1.0 / (dx * dx + dy * dy + dz * dz).sqrt();
            rhs.ux = dx * inv;
            rhs.uy = dy * inv;
            rhs.uz = dz * inv;
        }
        let mut taken: u64 = 0;
        while integ.t < t1 {
            let seg = match self.seg {
                Some(s) => s,
                None => {
                    let t = integ.t;
                    while self.i < burns.len() && burns[self.i].t_start + burns[self.i].duration <= t {
                        self.i += 1;
                    }
                    let next = burns.get(self.i);
                    let mut seg_end = t1;
                    let mut burning: Option<usize> = None;
                    let mut runs_dry = false;
                    match next {
                        Some(nb) if nb.t_start <= t => {
                            let propellant = integ.y[6] - dry_mass;
                            if propellant <= 0.0 {
                                self.i += 1;
                                continue;
                            }
                            let mdot = nb.thrust / (nb.isp * G0);
                            let requested_end = nb.t_start + nb.duration;
                            let dry_time = t + propellant / mdot;
                            burning = Some(self.i);
                            if dry_time < requested_end {
                                if dry_time <= seg_end {
                                    seg_end = dry_time;
                                    runs_dry = true;
                                }
                            } else if requested_end < seg_end {
                                seg_end = requested_end;
                            }
                        }
                        Some(nb) if nb.t_start < seg_end => seg_end = nb.t_start,
                        _ => {}
                    }
                    if burning != self.active {
                        self.active = burning;
                        rhs.active_index = burning.map(|b| b as isize).unwrap_or(-1);
                        rhs.active = burning.map(|b| burns[b].clone());
                        if let Some(b) = burning {
                            let [dx, dy, dz] = burns[b].direction;
                            let inv = 1.0 / (dx * dx + dy * dy + dz * dz).sqrt();
                            rhs.ux = dx * inv;
                            rhs.uy = dy * inv;
                            rhs.uz = dz * inv;
                            self.coast_step = integ.h;
                            integ.refresh(&mut rhs);
                            let span = seg_end - t;
                            if integ.h > span / 8.0 {
                                integ.h = span / 8.0;
                            }
                        } else {
                            integ.refresh(&mut rhs);
                            integ.h = self.coast_step;
                        }
                        if let Some(e) = rhs.take_error() {
                            return Err(err(DopError::Rhs(e)));
                        }
                    }
                    let s = Segment { end: seg_end, burning, runs_dry };
                    self.seg = Some(s);
                    s
                }
            };
            // integrateTo(segEnd, onStep)
            while integ.t < seg.end {
                if taken >= max_steps {
                    return Ok(None);
                }
                if rhs.fm.small_on {
                    let most = rhs.small_step(integ.t, &integ.y);
                    if integ.h > most {
                        integ.h = most;
                    }
                }
                integ.step(&mut rhs, seg.end).map_err(err)?;
                taken += 1;
                if let Some(cb) = on_step.as_deref_mut() {
                    let mut view = StepView { integ, rhs: &mut rhs };
                    let go = cb(&mut view);
                    if let Some(e) = rhs.take_error() {
                        return Err(err(DopError::Rhs(e)));
                    }
                    if !go {
                        let mut y = [0.0; 7];
                        y.copy_from_slice(&integ.y);
                        return Ok(Some(PropagateResult { t: integ.t, y, accepted: integ.accepted, rejected: integ.rejected, stopped: true }));
                    }
                }
            }
            self.seg = None;
            if seg.runs_dry {
                integ.y[6] = dry_mass;
            }
            if let Some(b) = seg.burning {
                if integ.t >= burns[b].t_start + burns[b].duration {
                    self.i += 1;
                } else if seg.runs_dry {
                    self.i += 1;
                }
            } else if seg.runs_dry {
                self.i += 1;
            }
        }
        let mut y = [0.0; 7];
        y.copy_from_slice(&integ.y);
        Ok(Some(PropagateResult { t: integ.t, y, accepted: integ.accepted, rejected: integ.rejected, stopped: false }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ephemeris with both files of checkpoints.
    fn to_2500(w: &crate::fixture::World) -> (crate::cheb::ChebEphemeris, ForceModel) {
        let read = |path: &str| std::fs::read(path).unwrap();
        let (mut eph, fm) = crate::data::ephemeris(w, Some(&read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-1950-2100.bin"))), None).unwrap();
        crate::data::add_checkpoints(eph.builder.as_mut().unwrap(), &w.body_ids, &read(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/checkpoints-2100-2500.bin")), None).unwrap();
        (eph, fm)
    }

    /// FarPull against every body on its own, over the years and out to where it ends, around every center: low, and at the edge.
    /// FAR_EVERY=1 looks at every chunk of the ephemeris from 1950 to 2500 instead of a few.
    #[test]
    fn far_bodies_together_as_one_by_one() {
        let w = crate::data::world();
        let (mut eph, mut fm) = to_2500(&w);
        fm.fly_model(FINE_FIELD_MODEL);
        let chunk = w.layout.chunk_span;
        let every = std::env::var("FAR_EVERY").is_ok();
        let year = 365.25 * 86400.0;
        // The closest passes of Mercury and Venus, Earth and Venus, Mars and the Earth, Jupiter and Saturn are among the few.
        let ks: Vec<i64> = if every { (-142..1425).collect() } else { [-49.0, -20.0, 0.0, 28.42, 60.2, 69.98, 82.67, 99.0, 189.0, 350.0, 499.0].map(|y| (y * year / chunk).floor() as i64).to_vec() };
        let far = std::mem::take(&mut fm.far);
        // Before 2100, and after it, where planets come closer to each other by a little.
        let mut worst = [vec![[0.0f64; 2]; far.len()], vec![[0.0f64; 2]; far.len()]];
        for &k in &ks {
            eph.ensure_chunk(k);
            for (n, f) in far.iter().enumerate() {
                let count = if every { 80 } else { 400 };
                for i in 0..count {
                    // Whole spans and their edges among them, and the ends of the chunk.
                    let at = if i % 10 == 0 { ((i / 10) as f64 * f.span) % chunk } else { (i as f64 + 0.123) / count as f64 * chunk };
                    let t = k as f64 * chunk + at;
                    let mut c = [0.0; 6];
                    Ephemeris::body_state(&mut eph, f.center, t, &mut c);
                    let ((s, u), (s2, u2)) = (crate::dmath::sincos(i as f64 + k as f64), crate::dmath::sincos(0.37 * i as f64));
                    let edge = i % 2;
                    let r = f.reach2.sqrt() * if edge == 1 { 0.9999 } else { 0.05 };
                    let y = [c[0] + r * u * u2, c[1] + r * s * u2, c[2] + r * s2, c[3], c[4] + 1600.0, c[5], 1000.0];
                    let (mut a, mut b) = ([0.0; 7], [0.0; 7]);
                    coast_derivative(&mut eph, &mut fm, t, &y, &mut a);
                    fm.far = vec![f.clone()];
                    coast_derivative(&mut eph, &mut fm, t, &y, &mut b);
                    fm.far.clear();
                    for j in 3..6 {
                        let w = &mut worst[(k >= 285) as usize][n][edge];
                        *w = w.max((a[j] - b[j]).abs());
                    }
                }
            }
            eph.evict(&[k]);
        }
        for (f, (w1, w2)) in far.iter().zip(worst[0].iter().zip(&worst[1])) {
            println!("{:8} within {:.2e} m: {:.1e} at a twentieth of it, {:.1e} at the edge, m/s^2; from 2100 on {:.1e}, {:.2e}", w.body_ids[f.center], f.reach2.sqrt(), w1[0], w1[1], w2[0], w2[1]);
        }
        assert!(worst[0].iter().all(|w| w[0] < 5e-13 && w[1] < 1.1e-11), "{worst:?}");
        assert!(worst[1].iter().all(|w| w[0] < 5e-13 && w[1] < 1.2e-11), "{worst:?}");
    }

    /// The shapes of Jupiter's moons (galilean.rs) are felt inside its FarPull as one by one: close to each of the four, within and
    /// past its fade, and close to Jupiter, where Io's reaches. All of them end inside the FarPull, so none is cut off at its edge.
    #[test]
    fn jupiters_moons_keep_their_shapes_near_it() {
        let w = crate::data::world();
        let (mut eph, mut fm) = to_2500(&w);
        fm.fly_model(FINE_FIELD_MODEL);
        let (chunk, jupiter) = (w.layout.chunk_span, w.body("jupiter"));
        let ks: Vec<i64> = if std::env::var("FAR_EVERY").is_ok() { (-142..1425).collect() } else { vec![-140, 0, 77, 172, 282, 540, 1000, 1424] };
        let far = std::mem::take(&mut fm.far);
        let place = far.iter().find(|f| f.center == jupiter).unwrap().clone();
        let reach = place.reach2.sqrt();
        let reaches = fm.galilean.as_ref().unwrap().reaches();
        let io = reaches[0].0;
        let size = |a: &[f64; 7], b: &[f64; 7]| (3..6).map(|j| a[j] - b[j]).map(|x| x * x).sum::<f64>().sqrt();
        // Per case: the largest difference as a share of what is allowed there, and the least that losing the shapes makes of it.
        let mut cases: Vec<(String, f64, f64)> = vec![];
        for &k in &ks {
            eph.ensure_chunk(k);
            for i in 0..40 {
                let t = (k as f64 + (i as f64 + 0.123) / 40.0) * chunk;
                let ((s, u), (s2, u2)) = (crate::dmath::sincos(i as f64 + 1.7 * k as f64), crate::dmath::sincos(0.37 * i as f64));
                let way = [u * u2, s * u2, s2];
                let (mut j, mut c) = ([0.0; 6], [0.0; 6]);
                Ephemeris::body_state(&mut eph, jupiter, t, &mut j);
                let mut at: Vec<(String, [f64; 3], bool)> = vec![];
                for &(body, end) in &reaches {
                    Ephemeris::body_state(&mut eph, body, t, &mut c);
                    let off = (0..3).map(|n| c[n] - j[n]).map(|x| x * x).sum::<f64>().sqrt();
                    assert!(off + end < 0.8 * reach, "{}: its field ends {:.3e} m from Jupiter", w.body_ids[body], off + end);
                    let radius = crate::galilean::GALILEAN.iter().find(|f| f.id == w.body_ids[body]).unwrap().radius;
                    // The fade starts at 0.8 of the end.
                    for (what, r, felt) in [("low", 1.05 * radius, true), ("5 radii", 5.0 * radius, true), ("fade", 0.85 * end, false), ("fade's end", 0.999 * end, false), ("past it", 1.001 * end, false)] {
                        at.push((format!("{} {what}", w.body_ids[body]), std::array::from_fn(|n| c[n] + r * way[n]), felt));
                    }
                }
                // Low over Jupiter's side that faces Io, 350,000 km from it.
                Ephemeris::body_state(&mut eph, io, t, &mut c);
                let off = (0..3).map(|n| c[n] - j[n]).map(|x| x * x).sum::<f64>().sqrt();
                at.push(("jupiter low, toward io".into(), std::array::from_fn(|n| j[n] + (c[n] - j[n]) * (7.3e7 / off)), true));
                for (m, (name, x, felt)) in at.into_iter().enumerate() {
                    let y = [x[0], x[1], x[2], j[3], j[4] + 1600.0, j[5], 1000.0];
                    let d2: f64 = (0..3).map(|n| x[n] - j[n]).map(|x| x * x).sum();
                    let (mut one, mut near, mut lost) = ([0.0; 7], [0.0; 7], [0.0; 7]);
                    coast_derivative(&mut eph, &mut fm, t, &y, &mut one);
                    fm.far = vec![place.clone()];
                    coast_derivative(&mut eph, &mut fm, t, &y, &mut near);
                    let shapes = fm.galilean.take();
                    coast_derivative(&mut eph, &mut fm, t, &y, &mut lost);
                    fm.galilean = shapes;
                    fm.far.clear();
                    let allowed = 5e-14 + 2e-11 * d2 / place.reach2;
                    if cases.len() <= m {
                        cases.push((name, 0.0, f64::INFINITY));
                    }
                    cases[m].1 = cases[m].1.max(size(&one, &near) / allowed);
                    if felt {
                        cases[m].2 = cases[m].2.min(size(&one, &lost) / allowed);
                    }
                }
            }
            eph.evict(&[k]);
        }
        for (name, with, without) in &cases {
            println!("{name:24} {with:.2} of the allowed difference; without the shapes {without:.1e}");
            assert!(*with < 1.0 && *without > 3.0, "{name}: {with}, without the shapes {without}");
        }
    }

    /// No craft is in two of them, whichever it asks first; and each fit lies inside a chunk.
    #[test]
    fn far_places_do_not_overlap() {
        let w = crate::data::world();
        let (mut eph, fm) = crate::data::ephemeris(&w, None, None).unwrap();
        eph.ensure_chunk(0);
        let mut p = vec![0.0; 3 * w.layout.count];
        for i in 0..200 {
            eph.positions(i as f64 * 0.37 * 86400.0, &mut p);
            for (n, a) in fm.far.iter().enumerate() {
                assert_eq!(w.layout.chunk_span % a.span, 0.0);
                for b in &fm.far[..n] {
                    let d2: f64 = (0..3).map(|j| p[3 * a.center + j] - p[3 * b.center + j]).map(|x| x * x).sum();
                    assert!(d2.sqrt() > a.reach2.sqrt() + b.reach2.sqrt() + 1e7, "{} and {}", w.body_ids[a.center], w.body_ids[b.center]);
                }
            }
        }
    }
}
