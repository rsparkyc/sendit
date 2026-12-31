//! Moons too small to be integrated with the massive bodies: Phobos and Deimos, from physics model 7 on (#420,
//! docs/mars-moons.md). They move their planet by 0.16 and 0.05 m, and Phobos's 7.7 h would need four times the steps of every
//! flight's ephemeris. So each follows a given path about its planet, a sum of terms fitted to JPL's ephemeris
//! (data/mars-moons.txt, scripts/fit-mars-moons.py), and pulls on the craft only: the massive bodies do not feel it.
//!
//! In a chunk of the ephemeris their series come after those of the massive bodies, whose coefficients are as they were
//! without them. In the lists of bodies too they come last: moon j is body `Layout::count + j`.

use crate::cheb::Layout;
use crate::dmath::sincos;

/// The first physics model whose flights feel, pass and hit them.
pub const SMALL_MOONS_MODEL: u32 = 7;

pub const MARS_MOONS_TXT: &str = include_str!("../data/mars-moons.txt");

const DAY: f64 = 86400.0;
const CENTURY_DAYS: f64 = 36525.0;
const ANGLES: usize = 5;
/// The largest multiple of an angle in a term.
const MOST: usize = 6;

/// One term: re, im times exp(i A), A = k . angles, times T^power.
#[derive(Clone, Debug)]
struct Term {
    k: [i32; ANGLES],
    power: u32,
    re: f64,
    im: f64,
}

/// One moon's path about the center of its planet.
#[derive(Clone, Debug)]
pub struct MoonPath {
    pub id: String,
    pub planet: String,
    pub gm: f64,
    /// Its series: days and degree of a segment.
    pub segment_days: f64,
    pub degree: usize,
    axes: [[f64; 3]; 3],
    /// Turns, turns/day, turns/day^2 from J2000.
    angles: [[f64; 3]; ANGLES],
    /// x + i y, and z (the real part).
    u: Vec<Term>,
    z: Vec<Term>,
}

/// The file of scripts/fit-mars-moons.py, which says what is in it.
pub fn parse(text: &str) -> Vec<MoonPath> {
    let mut axes = Vec::new();
    let mut moons: Vec<MoonPath> = Vec::new();
    for l in text.lines().filter(|l| !l.starts_with('#')) {
        let w: Vec<&str> = l.split_ascii_whitespace().collect();
        let f = |i: usize| -> f64 { w[i].parse().unwrap_or_else(|_| panic!("small moons: {l}")) };
        match w[0] {
            "axis" => axes.push([f(1), f(2), f(3)]),
            "moon" => moons.push(MoonPath { id: w[1].into(), planet: w[2].into(), gm: f(3), segment_days: f(4), degree: f(5) as usize, axes: [axes[0], axes[1], axes[2]], angles: [[0.0; 3]; ANGLES], u: vec![], z: vec![] }),
            "angle" => {
                let i = "LPNRS".find(w[1]).expect("small moons: an angle");
                moons.last_mut().expect("small moons: a moon first").angles[i] = [f(2), f(3), f(4)];
            }
            "u" | "z" => {
                let m = moons.last_mut().expect("small moons: a moon first");
                let k: [i32; ANGLES] = std::array::from_fn(|i| f(1 + i) as i32);
                assert!(k.iter().all(|k| k.unsigned_abs() as usize <= MOST), "small moons: {l}");
                let t = Term { k, power: f(6) as u32, re: f(7) / 1000.0, im: f(8) / 1000.0 };
                if w[0] == "u" { m.u.push(t) } else { m.z.push(t) }
            }
            _ => panic!("small moons: {l}"),
        }
    }
    moons
}

#[inline(always)]
fn times(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]
}

impl MoonPath {
    /// Where it is from its planet's center at t (s from J2000 TDB), ICRF, m.
    pub fn at(&self, t: f64) -> [f64; 3] {
        let d = t / DAY;
        let century = d / CENTURY_DAYS;
        // exp(i n a) of every angle a, for n from 0 to MOST; a negative multiple is the conjugate.
        let powers: [[[f64; 2]; MOST + 1]; ANGLES] = std::array::from_fn(|i| {
            let [a, b, c] = self.angles[i];
            let turns = a + d * (b + d * c);
            let (sin, cos) = sincos((turns - turns.floor()) * (2.0 * std::f64::consts::PI));
            let mut p = [[1.0, 0.0]; MOST + 1];
            for n in 1..=MOST {
                p[n] = times(p[n - 1], [cos, sin]);
            }
            p
        });
        let sum = |terms: &[Term]| {
            let mut s = [0.0; 2];
            for t in terms {
                let mut e = [t.re, t.im];
                for (p, &k) in powers.iter().zip(&t.k) {
                    if k != 0 {
                        let [c, i] = p[k.unsigned_abs() as usize];
                        e = times(e, [c, if k < 0 { -i } else { i }]);
                    }
                }
                let w = if t.power == 1 { century } else { 1.0 };
                s[0] += w * e[0];
                s[1] += w * e[1];
            }
            s
        };
        let [x, y] = sum(&self.u);
        let z = sum(&self.z)[0];
        std::array::from_fn(|j| self.axes[0][j] * x + self.axes[1][j] * y + self.axes[2][j] * z)
    }

    /// More than its acceleration about the planet ever is, m/s^2, for two centuries around J2000: that of all its terms at once.
    pub fn accel_bound(&self) -> f64 {
        let most = |terms: &[Term]| -> f64 {
            terms.iter().map(|t| {
                let rate: f64 = t.k.iter().zip(&self.angles).map(|(&k, a)| k as f64 * a[1]).sum::<f64>() * (2.0 * std::f64::consts::PI / DAY);
                (t.re * t.re + t.im * t.im).sqrt() * rate * rate * if t.power == 1 { 2.0 } else { 1.0 }
            }).sum()
        };
        1.01 * (most(&self.u) + most(&self.z))
    }

    /// Its time around the planet, s.
    pub fn period(&self) -> f64 {
        DAY / self.angles[0][1]
    }
}

/// The small moons of an ephemeris: their paths, and the layout of the series that every chunk has of them.
pub struct SmallMoons {
    pub paths: Vec<MoonPath>,
    /// Per moon: its planet, a body of the massive ones.
    pub planet: Vec<usize>,
    /// As the massive bodies' (cheb.rs), with offsets into the whole chunk; `chunk_length` is the whole chunk's.
    pub layout: Layout,
    /// Per moon: Chebyshev points and the values there of T_0 ... T_degree, times 2 / points (1 / points for T_0).
    fits: Vec<(Vec<f64>, Vec<f64>)>,
}

impl SmallMoons {
    /// `body`: a planet's place among the massive bodies, whose layout is `massive`.
    pub fn new(paths: Vec<MoonPath>, massive: &Layout, body: impl Fn(&str) -> usize) -> Self {
        let n = paths.len();
        let planet: Vec<usize> = paths.iter().map(|p| body(&p.planet)).collect();
        // The page adds a moon to the barycenter of its planet's system (chebyshev-ephemeris.ts reconstruct): here that is the planet.
        assert!(planet.iter().all(|&p| massive.system_of[p] < 0), "small moons of a planet with big ones: not done yet");
        let mut l = Layout {
            count: n, h: massive.h, chunk_steps: massive.chunk_steps, chunk_span: massive.chunk_span, chunk_length: massive.chunk_length,
            seg_len: vec![], two_over_len: vec![], seg_count: vec![], offset: vec![], stride3: vec![], degree: vec![], center: vec![-1; n], weight: vec![0.0; n],
            sys_planet: vec![], sys_start: vec![0], sys_moons: vec![], system_of: vec![-1; n], samples: vec![], sample_stride: vec![],
        };
        let mut fits = Vec::new();
        for p in &paths {
            let len = p.segment_days * DAY;
            let count = l.chunk_span / len;
            assert!(count == count.floor(), "{}: its segments do not divide a chunk", p.id);
            l.seg_len.push(len);
            l.two_over_len.push(2.0 / len);
            l.seg_count.push(count as usize);
            l.degree.push(p.degree);
            l.stride3.push(3 * (p.degree + 1));
            l.offset.push(l.chunk_length);
            l.chunk_length += count as usize * 3 * (p.degree + 1);
            let points = p.degree + 1;
            let x: Vec<f64> = (0..points).map(|i| sincos((2 * i + 1) as f64 * std::f64::consts::PI / (2 * points) as f64).1).collect();
            let mut w = Vec::with_capacity(points * points);
            for &x in &x {
                let (mut t0, mut t1) = (1.0, x);
                for k in 0..points {
                    w.push(t0 * if k == 0 { 1.0 } else { 2.0 } / points as f64);
                    (t0, t1) = (t1, 2.0 * x * t1 - t0);
                }
            }
            fits.push((x, w));
        }
        SmallMoons { paths, planet, layout: l, fits }
    }

    /// Adds the moons' series to chunk k, which has the massive bodies' (`start`: the chunk's, s).
    pub fn append(&self, start: f64, chunk: &mut Vec<f64>) {
        let l = &self.layout;
        for (j, path) in self.paths.iter().enumerate() {
            assert_eq!(chunk.len(), l.offset[j]);
            chunk.resize(chunk.len() + l.seg_count[j] * l.stride3[j], 0.0);
            let (x, w) = &self.fits[j];
            let n = x.len();
            for (s, c) in chunk[l.offset[j]..].chunks_exact_mut(l.stride3[j]).enumerate() {
                for (i, x) in x.iter().enumerate() {
                    let p = path.at(start + (s as f64 + 0.5 + 0.5 * x) * l.seg_len[j]);
                    for (w, c) in w[i * n..(i + 1) * n].iter().zip(c.chunks_exact_mut(3)) {
                        for (c, p) in c.iter_mut().zip(p) {
                            *c += w * p;
                        }
                    }
                }
            }
        }
    }
}
