//! A spherical-harmonic field whose degree falls with distance: the Moon's, Earth's, Mars's, Venus's and Mercury's, from physics
//! model 6 on (issue #281; data.rs FINE_FILES, docs/lunar-gravity.md, docs/planet-gravity.md).
//!
//! Every degree n has its own taper: 1 inside r_in(n), 0 (and not computed) from r_out(n), the C2
//! quintic step of the older fields between. Both radii fall as n rises, so the degree needed at a
//! distance is the largest n with r < r_out(n), and the force is a C2 function of position alone.
//!
//! Below the reference radius the series means nothing and grows as r^-(n+2). No flight goes there, but the planner's
//! corrector looks for a pass by aiming at the body's center first (src/app/planner-core.ts), straight through it: the
//! whole field fades out between the radius and DEPTH of it, by the same step.
//!
//! Evaluation: Pines' form with normalized coefficients, by order m in blocks of L, n rising in each. The derived
//! Legendre functions are scaled per (n, m) so that their recursion has a single coefficient left, and the scale is in
//! the coefficients of the sums. Nothing over- or underflows at any usable degree and there is no singularity at the
//! poles. Each order has its own running sums and none runs across the orders of a block, so a compiler may take a
//! block's orders at a time without changing the order of any operation, and scalar and SIMD builds agree bit for bit.
//! Operations: + - * / sqrt, as everywhere in the core.

use crate::simd::F64x2;

#[derive(Clone, Debug)]
pub struct FineTerm {
    pub n: u32,
    pub m: u32,
    /// Fully (4 pi) normalized.
    pub c: f64,
    pub s: f64,
}

#[derive(Clone, Debug)]
pub struct FineSpec {
    pub radius: f64,
    pub terms: Vec<FineTerm>,
    /// (r_in, r_out) in m for degree n = index + 2; neither may rise with n.
    pub tapers: Vec<(f64, f64)>,
}

/// The field is zero below this share of the reference radius.
const DEPTH: f64 = 0.9;

/// Orders worked on together (a block): every running sum of a block stays in registers.
const L: usize = 2 * H;
/// Pairs of orders in a block: as many as leave the sums in registers.
const H: usize = 2;
type V = [F64x2; H];
/// LANE[j]: 1 for order j of a block, 0 for the others.
const LANE: [[f64; L]; L] = {
    let mut a = [[0.0; L]; L];
    let mut j = 0;
    while j < L {
        a[j][j] = 1.0;
        j += 1;
    }
    a
};

/// One degree's constants for the orders m0..m0 + L of a block; 0 where m > n. With p(n, m) the scaled function
/// (rho^n A(n, m) = scale(n, m) p(n, m), A fully normalized), C and S the normalized coefficients:
#[derive(Clone, Copy, Default)]
#[repr(C)]
struct Cell {
    /// Recursion p(n, m) = a u rho p(n-1, m) - rho^2 p(n-2, m), for m < n; p(m, m) = rho^m.
    a: [f64; L],
    /// scale C and scale S, and n + 1 times them.
    c: [f64; L],
    s: [f64; L],
    nc: [f64; L],
    ns: [f64; L],
    /// What p(n, m) adds to the sums of order m - 1: dA(n, m-1)/du = d A(n, m), so scale d C(n, m-1) and scale d S(n, m-1).
    dc: [f64; L],
    ds: [f64; L],
}

struct Degree {
    r_in: f64,
    r_out2: f64,
    /// 1 / (r_out - r_in).
    inv: f64,
}

pub struct FineField {
    pub degree: usize,
    /// Degrees above this are left out for now (the drag preview, mission/engine.rs Rough); else `degree`.
    pub upto: usize,
    radius: f64,
    /// Index n; 0 and 1 hold no coefficients.
    degrees: Vec<Degree>,
    /// Block k holds the orders k L..(k + 1) L, for n from max(2, k L) up.
    blocks: Vec<Vec<Cell>>,
    /// Per degree: rho^n and the taper.
    lead: Vec<f64>,
    w: Vec<f64>,
    /// Sums over n, per order.
    pc: Vec<f64>,
    ps: Vec<f64>,
    nc: Vec<f64>,
    ns: Vec<f64>,
    qc: Vec<f64>,
    qs: Vec<f64>,
}

impl FineField {
    pub fn new(spec: &FineSpec) -> Self {
        let degree = spec.tapers.len() + 1;
        assert!(degree >= 2, "a fine field needs a taper per degree from 2 up");
        for w in spec.tapers.windows(2) {
            assert!(w[1].0 <= w[0].0 && w[1].1 <= w[0].1, "taper radii must not rise with the degree");
        }
        let mut degrees = Vec::with_capacity(degree + 1);
        for n in 0..=degree {
            let (r_in, r_out) = if n >= 2 { spec.tapers[n - 2] } else { (f64::INFINITY, f64::INFINITY) };
            assert!(n < 2 || (r_in > 0.0 && r_out > r_in), "degree {n}: a taper needs 0 < r_in < r_out");
            degrees.push(Degree { r_in, r_out2: r_out * r_out, inv: 1.0 / (r_out - r_in) });
        }
        // Coefficients by (n, m); order degree + 1 stays 0.
        let at = |n: usize, m: usize| n * (degree + 2) + m;
        let (mut c, mut s) = (vec![0.0; at(degree + 1, 0)], vec![0.0; at(degree + 1, 0)]);
        for t in &spec.terms {
            let (n, m) = (t.n as usize, t.m as usize);
            assert!(n >= 2 && m <= n, "term ({n}, {m})");
            if n <= degree {
                c[at(n, m)] = t.c;
                s[at(n, m)] = t.s;
            }
        }
        let mut blocks: Vec<Vec<Cell>> = (0..=degree / L).map(|k| vec![Cell::default(); degree + 1 - first(k)]).collect();
        // A(m, m), a constant, is the scale of p(m, m).
        let mut diag = 1.0;
        for m in 0..=degree {
            let mf = m as f64;
            if m == 1 {
                diag = 3.0f64.sqrt();
            } else if m > 1 {
                diag *= ((2.0 * mf + 1.0) / (2.0 * mf)).sqrt();
            }
            let (mut scale, mut s1, mut s2) = (diag, 0.0, 0.0);
            for n in m..=degree {
                let nf = n as f64;
                let mut a = 0.0;
                if n > m {
                    // A(n, m) = f u A(n-1, m) - g A(n-2, m); g = 0 for m = n - 1.
                    let f = (((2.0 * nf + 1.0) * (2.0 * nf - 1.0)) / ((nf - mf) * (nf + mf))).sqrt();
                    scale = if n == m + 1 { f * s1 } else { (((2.0 * nf + 1.0) * (nf - mf - 1.0) * (nf + mf - 1.0)) / ((2.0 * nf - 3.0) * (nf - mf) * (nf + mf))).sqrt() * s2 };
                    a = f * s1 / scale;
                }
                (s2, s1) = (s1, scale);
                if n < 2 {
                    continue;
                }
                let x = &mut blocks[m / L][n - first(m / L)];
                let j = m % L;
                (x.a[j], x.c[j], x.s[j]) = (a, scale * c[at(n, m)], scale * s[at(n, m)]);
                (x.nc[j], x.ns[j]) = ((nf + 1.0) * x.c[j], (nf + 1.0) * x.s[j]);
                if m > 0 {
                    let d = if m == 1 { (nf * (nf + 1.0) / 2.0).sqrt() } else { ((nf - mf + 1.0) * (nf + mf)).sqrt() };
                    (x.dc[j], x.ds[j]) = (scale * d * c[at(n, m - 1)], scale * d * s[at(n, m - 1)]);
                }
            }
        }
        let z = || vec![0.0; degree + 1 + L];
        FineField { degree, upto: degree, radius: spec.radius, degrees, blocks, lead: z(), w: z(), pc: z(), ps: z(), nc: z(), ns: z(), qc: z(), qs: z() }
    }

    /// The highest degree in use at distance squared r2 (below 2: none).
    #[inline]
    pub fn degree_at(&self, r2: f64) -> usize {
        let mut n = self.upto;
        while n >= 2 && r2 >= self.degrees[n].r_out2 {
            n -= 1;
        }
        n
    }

    /// The sums over n of block k, up to degree top. TAPER false: every weight is 1, and is not multiplied by.
    #[inline(always)]
    fn block<const TAPER: bool>(&mut self, k: usize, top: usize, ur: f64, rho2: f64, p1: [f64; L], p2: [f64; L]) {
        let (n0, m0) = (first(k), k * L);
        let len = top + 1 - n0;
        let cells = &self.blocks[k][..len];
        let (lead, w) = (&self.lead[n0..][..len], &self.w[n0..][..len]);
        let (ur, rho2) = (F64x2::splat(ur), F64x2::splat(rho2));
        let zero = [F64x2::splat(0.0); H];
        let (mut pc, mut ps, mut nc, mut ns, mut qc, mut qs) = (zero, zero, zero, zero, zero, zero);
        let (mut p1, mut p2) = (pairs(&p1), pairs(&p2));
        let mut add = |x: &Cell, w: f64, p: &V| {
            let w = F64x2::splat(w);
            for j in 0..H {
                let q = if TAPER { w.mul(p[j]) } else { p[j] };
                pc[j] = pc[j].add(q.mul(pair(&x.c, j)));
                ps[j] = ps[j].add(q.mul(pair(&x.s, j)));
                nc[j] = nc[j].add(q.mul(pair(&x.nc, j)));
                ns[j] = ns[j].add(q.mul(pair(&x.ns, j)));
                qc[j] = qc[j].add(q.mul(pair(&x.dc, j)));
                qs[j] = qs[j].add(q.mul(pair(&x.ds, j)));
            }
        };
        let next = |x: &Cell, p1: &V, p2: &V| -> V { std::array::from_fn(|j| pair(&x.a, j).mul(ur).mul(p1[j]).sub(rho2.mul(p2[j]))) };
        // The first rows end inside the block, at m = n: that value is rho^n, and the recursion gives 0 for it.
        let head = (m0 + L - n0).min(len);
        for i in 0..head {
            let lead = F64x2::splat(lead[i]);
            let mut p = next(&cells[i], &p1, &p2);
            for j in 0..H {
                p[j] = p[j].add(lead.mul(pair(&LANE[n0 + i - m0], j)));
            }
            add(&cells[i], w[i], &p);
            p2 = p1;
            p1 = p;
        }
        for (x, &w) in cells[head..].iter().zip(&w[head..]) {
            let p = next(x, &p1, &p2);
            add(x, w, &p);
            p2 = p1;
            p1 = p;
        }
        for (to, from) in [(&mut self.pc, pc), (&mut self.ps, ps), (&mut self.nc, nc), (&mut self.ns, ns), (&mut self.qc, qc), (&mut self.qs, qs)] {
            to[m0..m0 + L].copy_from_slice(&singles(&from));
        }
    }

    /// gm * acceleration at body-fixed (x, y, z), added to out.
    pub fn add(&mut self, gm: f64, x: f64, y: f64, z: f64, out: &mut [f64; 3]) {
        let r2 = x * x + y * y + z * z;
        let top = self.degree_at(r2);
        let floor = DEPTH * self.radius;
        if top < 2 || r2 <= floor * floor {
            return;
        }
        let r = r2.sqrt();
        let ir = 1.0 / r;
        let s = x * ir;
        let t = y * ir;
        let u = z * ir;
        let rho = self.radius * ir;
        let ur = u * rho;
        let rho2 = rho * rho;
        let mut rn = rho;
        for n in 2..=top {
            let g = &self.degrees[n];
            rn *= rho;
            self.lead[n] = rn;
            let mut w = 1.0;
            if r > g.r_in {
                let sx = (r - g.r_in) * g.inv;
                w = 1.0 - sx * sx * sx * (10.0 - sx * (15.0 - 6.0 * sx));
            }
            self.w[n] = w;
        }
        // The top degree is the first to taper.
        let taper = r > self.degrees[top].r_in;
        for k in 0..=top / L {
            let (mut p1, mut p2) = ([0.0; L], [0.0; L]);
            if k == 0 {
                p2[0] = 1.0;
                p1[0] = ur;
                p1[1] = rho;
            }
            if taper {
                self.block::<true>(k, top, ur, rho2, p1, p2);
            } else {
                self.block::<false>(k, top, ur, rho2, p1, p2);
            }
        }
        // Orders: (cm, sm) = Re, Im (s + i t)^m, (co, so) the ones before. qc and qs of order m are sums of order m - 1.
        let mut a1 = 0.0;
        let mut a2 = 0.0;
        let mut a3 = 0.0;
        let mut a4 = self.nc[0];
        let mut co = 1.0;
        let mut so = 0.0;
        for m in 1..=top {
            let mf = m as f64;
            let cm = co * s - so * t;
            let sm = co * t + so * s;
            let (pc, ps) = (mf * self.pc[m], mf * self.ps[m]);
            a1 += pc * co + ps * so;
            a2 += ps * co - pc * so;
            a3 += self.qc[m] * co + self.qs[m] * so;
            a4 += (self.nc[m] + pc) * cm + (self.ns[m] + ps) * sm;
            co = cm;
            so = sm;
        }
        a4 += u * a3;
        let mut g = gm * ir * ir;
        if r < self.radius {
            let sx = (self.radius - r) / (self.radius - floor);
            g *= 1.0 - sx * sx * sx * (10.0 - sx * (15.0 - 6.0 * sx));
        }
        out[0] += g * (a1 - s * a4);
        out[1] += g * (a2 - t * a4);
        out[2] += g * (a3 - u * a4);
    }

    /// gm * acceleration at the ICRF offset r, with body-fixed -> ICRF matrix m (row-major).
    #[allow(clippy::too_many_arguments)]
    pub fn add_icrf(&mut self, gm: f64, rx: f64, ry: f64, rz: f64, m: &[f64], out: &mut [f64; 3]) {
        let x = m[0] * rx + m[3] * ry + m[6] * rz;
        let y = m[1] * rx + m[4] * ry + m[7] * rz;
        let z = m[2] * rx + m[5] * ry + m[8] * rz;
        let mut a = [0.0f64; 3];
        self.add(gm, x, y, z, &mut a);
        out[0] += m[0] * a[0] + m[1] * a[1] + m[2] * a[2];
        out[1] += m[3] * a[0] + m[4] * a[1] + m[5] * a[2];
        out[2] += m[6] * a[0] + m[7] * a[1] + m[8] * a[2];
    }

    pub fn radius(&self) -> f64 {
        self.radius
    }

    /// Outer radius of the lowest degree, squared: beyond it the field is exactly zero.
    pub fn reach2(&self) -> f64 {
        self.degrees[2].r_out2
    }
}

/// The first degree of block k.
fn first(k: usize) -> usize {
    (k * L).max(2)
}

#[inline(always)]
fn pair(a: &[f64; L], j: usize) -> F64x2 {
    F64x2::load(&a[2 * j..2 * j + 2])
}

#[inline(always)]
fn pairs(a: &[f64; L]) -> V {
    std::array::from_fn(|j| pair(a, j))
}

#[inline(always)]
fn singles(v: &V) -> [f64; L] {
    std::array::from_fn(|m| if m % 2 == 0 { v[m / 2].lo() } else { v[m / 2].hi() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gravity::HarmonicField;

    /// Against the unnormalized Cunningham recursion, with made-up coefficients, poles included.
    #[test]
    fn agrees_with_cunningham() {
        for n_max in [2, 4, 12, 50, 80] {
            compare(n_max);
        }
    }

    /// Fades out below the reference radius, without a jump, however high the degree.
    #[test]
    fn fades_out_inside_the_body() {
        let radius = 1738e3;
        let terms = (2..=50).map(|n| FineTerm { n, m: n / 2, c: 1e-6, s: -1e-6 }).collect();
        let mut f = FineField::new(&FineSpec { radius, terms, tapers: vec![(1e12, 2e12); 49] });
        let mut at = |r: f64| {
            let mut a = [0.0; 3];
            f.add(4.9e12, 0.6 * r, 0.48 * r, 0.64 * r, &mut a);
            (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
        };
        let surface = at(radius);
        assert!(surface > 0.0);
        assert!((at(radius - 0.01) / surface - 1.0).abs() < 1e-5);
        for i in 1..100 {
            assert!(at(radius * (1.0 - 0.001 * i as f64)) < 20.0 * surface);
        }
        assert_eq!(at(0.9 * radius), 0.0);
        assert_eq!(at(1.0), 0.0);
    }

    fn compare(n_max: u32) {
        let radius = 1738e3;
        let mut seed = 7u64;
        let mut rnd = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64 - 0.5
        };
        let (mut jn, mut tess, mut terms) = (vec![0.0; n_max as usize - 1], vec![], vec![]);
        for n in 2..=n_max {
            for m in 0..=n {
                let (c, s) = (1e-4 * rnd() / (n * n) as f64, if m == 0 { 0.0 } else { 1e-4 * rnd() / (n * n) as f64 });
                terms.push(FineTerm { n, m, c, s });
                let mut k = (2 * n + 1) as f64 * if m == 0 { 1.0 } else { 2.0 };
                for j in n - m + 1..=n + m {
                    k /= j as f64;
                }
                let k = k.sqrt();
                if m == 0 {
                    jn[n as usize - 2] = -c * k;
                } else {
                    tess.push((n, m, c * k, s * k));
                }
            }
        }
        let mut old = HarmonicField::new(&jn, &tess, radius);
        let mut new = FineField::new(&FineSpec { radius, terms, tapers: vec![(1e12, 2e12); n_max as usize - 1] });
        for i in 0..200 {
            let r = radius * (1.01 + 3.0 * (rnd() + 0.5));
            let v = if i < 2 { [0.0, 0.0, if i == 0 { r } else { -r }] } else { [r * rnd(), r * rnd(), r * rnd()] };
            let k = r / (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            let v = [k * v[0], k * v[1], k * v[2]];
            let (mut a, mut b) = ([0.0; 3], [0.0; 3]);
            old.add(4.9e12, v[0], v[1], v[2], &mut a, 1.0);
            new.add(4.9e12, v[0], v[1], v[2], &mut b);
            for j in 0..3 {
                assert!((a[j] - b[j]).abs() < 1e-13 * 4.9e12 / (r * r), "degree {n_max}, {i} {j}: {a:?} {b:?}");
            }
        }
    }
}
