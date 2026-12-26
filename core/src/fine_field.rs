//! A spherical-harmonic field whose degree falls with distance (issue #281; opt-in: no field of
//! data/world.txt uses it yet, `BodyField::fine`).
//!
//! Every degree n has its own taper: 1 inside r_in(n), 0 (and not computed) from r_out(n), the C2
//! quintic step of the older fields between. Both radii fall as n rises, so the degree needed at a
//! distance is the largest n with r < r_out(n), and the force is a C2 function of position alone.
//!
//! Evaluation: Pines' form with fully normalized coefficients, row by row (n rising, all orders of a
//! row at once). Nothing over- or underflows at any usable degree (the derived Legendre functions
//! stay near 1 to 1e3) and there is no singularity at the poles. No sum runs across orders inside a
//! row: each order has its own running sums, so a compiler may take several orders at a time without
//! changing the order of any operation, and scalar and SIMD builds agree bit for bit.
//! Operations: + - * / sqrt, as everywhere in the core.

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

/// One degree's constants, one entry per order m = 0..=n.
struct Row {
    /// Recursion A(n, m) = a u A(n-1, m) - b A(n-2, m), for m < n.
    a: Vec<f64>,
    b: Vec<f64>,
    /// dA(n, m)/du = d A(n, m+1).
    d: Vec<f64>,
    c: Vec<f64>,
    s: Vec<f64>,
    /// A(n, n), a constant.
    diag: f64,
    r_in: f64,
    r_out: f64,
    r_out2: f64,
    /// 1 / (r_out - r_in).
    inv: f64,
}

pub struct FineField {
    pub degree: usize,
    radius: f64,
    /// Index n; rows 0 and 1 hold no coefficients.
    rows: Vec<Row>,
    /// Radius^n A(n, m) / r^n of the current row and the two before it.
    p0: Vec<f64>,
    p1: Vec<f64>,
    p2: Vec<f64>,
    /// Running sums over n, per order.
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
        let mut rows: Vec<Row> = Vec::with_capacity(degree + 1);
        let mut diag = 1.0;
        for n in 0..=degree {
            let nf = n as f64;
            if n == 1 {
                diag = 3.0f64.sqrt();
            } else if n > 1 {
                diag *= ((2.0 * nf + 1.0) / (2.0 * nf)).sqrt();
            }
            let (mut a, mut b, mut d) = (vec![0.0; n + 1], vec![0.0; n + 1], vec![0.0; n + 1]);
            for m in 0..n {
                let mf = m as f64;
                a[m] = (((2.0 * nf + 1.0) * (2.0 * nf - 1.0)) / ((nf - mf) * (nf + mf))).sqrt();
                if m + 1 < n {
                    b[m] = (((2.0 * nf + 1.0) * (nf - mf - 1.0) * (nf + mf - 1.0)) / ((2.0 * nf - 3.0) * (nf - mf) * (nf + mf))).sqrt();
                }
                d[m] = if m == 0 { (nf * (nf + 1.0) / 2.0).sqrt() } else { ((nf - mf) * (nf + mf + 1.0)).sqrt() };
            }
            let (r_in, r_out) = if n >= 2 { spec.tapers[n - 2] } else { (f64::INFINITY, f64::INFINITY) };
            assert!(n < 2 || (r_in > 0.0 && r_out > r_in), "degree {n}: a taper needs 0 < r_in < r_out");
            rows.push(Row { a, b, d, c: vec![0.0; n + 1], s: vec![0.0; n + 1], diag, r_in, r_out, r_out2: r_out * r_out, inv: 1.0 / (r_out - r_in) });
        }
        for t in &spec.terms {
            let (n, m) = (t.n as usize, t.m as usize);
            assert!(n >= 2 && m <= n, "term ({n}, {m})");
            if n <= degree {
                rows[n].c[m] = t.c;
                rows[n].s[m] = t.s;
            }
        }
        let z = || vec![0.0; degree + 2];
        FineField { degree, radius: spec.radius, rows, p0: z(), p1: z(), p2: z(), pc: z(), ps: z(), nc: z(), ns: z(), qc: z(), qs: z() }
    }

    /// The highest degree in use at distance squared r2 (below 2: none).
    #[inline]
    pub fn degree_at(&self, r2: f64) -> usize {
        let mut n = self.degree;
        while n >= 2 && r2 >= self.rows[n].r_out2 {
            n -= 1;
        }
        n
    }

    /// gm * acceleration at body-fixed (x, y, z), added to out.
    pub fn add(&mut self, gm: f64, x: f64, y: f64, z: f64, out: &mut [f64; 3]) {
        let r2 = x * x + y * y + z * z;
        let top = self.degree_at(r2);
        if top < 2 {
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
        let k = top + 2;
        for v in [&mut self.p0, &mut self.p1, &mut self.p2, &mut self.pc, &mut self.ps, &mut self.nc, &mut self.ns, &mut self.qc, &mut self.qs] {
            v[..k].fill(0.0);
        }
        let mut rn = rho;
        self.p2[0] = 1.0;
        self.p1[0] = self.rows[1].a[0] * ur;
        self.p1[1] = self.rows[1].diag * rho;
        for n in 2..=top {
            let row = &self.rows[n];
            rn *= rho;
            {
                let (a, b) = (&row.a[..n], &row.b[..n]);
                let (p0, p1, p2) = (&mut self.p0[..n], &self.p1[..n], &self.p2[..n]);
                for m in 0..n {
                    p0[m] = a[m] * p1[m] * ur - b[m] * p2[m] * rho2;
                }
            }
            self.p0[n] = row.diag * rn;
            self.p0[n + 1] = 0.0;
            let mut w = 1.0;
            if r > row.r_in {
                let sx = (r - row.r_in) * row.inv;
                w = 1.0 - sx * sx * sx * (10.0 - sx * (15.0 - 6.0 * sx));
            }
            let w1 = w * (n as f64 + 1.0);
            let l = n + 1;
            let (c, sn, d) = (&row.c[..l], &row.s[..l], &row.d[..l]);
            let p = &self.p0[..l];
            let q = &self.p0[1..l + 1];
            let (pc, ps) = (&mut self.pc[..l], &mut self.ps[..l]);
            let (nc, ns) = (&mut self.nc[..l], &mut self.ns[..l]);
            let (qc, qs) = (&mut self.qc[..l], &mut self.qs[..l]);
            for m in 0..l {
                let e = p[m] * c[m];
                let f = p[m] * sn[m];
                let g = w * (d[m] * q[m]);
                pc[m] += w * e;
                ps[m] += w * f;
                nc[m] += w1 * e;
                ns[m] += w1 * f;
                qc[m] += g * c[m];
                qs[m] += g * sn[m];
            }
            // Rotate: the row just made becomes the one before the next.
            std::mem::swap(&mut self.p2, &mut self.p1);
            std::mem::swap(&mut self.p1, &mut self.p0);
        }
        // Orders: (cm, sm) = Re, Im (s + i t)^m, (co, so) the ones before.
        let mut a1 = 0.0;
        let mut a2 = 0.0;
        let mut a3 = self.qc[0];
        let mut a4 = self.nc[0];
        let mut co = 1.0;
        let mut so = 0.0;
        for m in 1..=top {
            let mf = m as f64;
            let cm = co * s - so * t;
            let sm = co * t + so * s;
            let (pc, ps) = (self.pc[m], self.ps[m]);
            a1 += mf * (pc * co + ps * so);
            a2 += mf * (ps * co - pc * so);
            a3 += self.qc[m] * cm + self.qs[m] * sm;
            a4 += (self.nc[m] + mf * pc) * cm + (self.ns[m] + mf * ps) * sm;
            co = cm;
            so = sm;
        }
        a4 += u * a3;
        let g = gm * ir * ir;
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

    /// Outer radius of the lowest degree, squared: beyond it the field is exactly zero.
    pub fn reach2(&self) -> f64 {
        self.rows[2].r_out2
    }

    /// (r_in, r_out) of degree n.
    pub fn taper(&self, n: usize) -> (f64, f64) {
        (self.rows[n].r_in, self.rows[n].r_out)
    }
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
