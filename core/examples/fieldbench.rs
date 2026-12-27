//! ns per evaluation of a planet's field, and of its frame, by degree.
use sendit_core::{data, fine_field::FineField, orientation::*};
use std::{hint::black_box, time::Instant};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let text = std::fs::read_to_string(&a[1]).unwrap();
    let w = data::world();
    let mut fr = BodyFrame::new(w.model("mars").clone(), PrimeMeridianKind::Iau, POLE_NODE_SPACING);
    let mut fe = BodyFrame::new(w.model("earth").clone(), PrimeMeridianKind::EarthRotationAngle, POLE_NODE_SPACING);
    let mut time = |name: String, f: &mut dyn FnMut(usize)| {
        let mut best = f64::INFINITY;
        for _ in 0..15 { let t = Instant::now(); for i in 0..20000 { f(i); } best = best.min(t.elapsed().as_nanos() as f64 / 20000.0); }
        println!("{name}: {best:.0} ns");
    };
    let mut m = [0.0; 9];
    time("mars frame.at".into(), &mut |i| { fr.at(8.5e8 + 10.0 * i as f64, &mut m); black_box(&m); });
    time("earth frame.at".into(), &mut |i| { fe.at(8.5e8 + 10.0 * i as f64, &mut m); black_box(&m); });
    time("sincos".into(), &mut |i| { black_box(sendit_core::dmath::sincos(black_box(i as f64 * 1e-4))); });
    for n in [2u32, 4, 8, 12, 16, 18, 20, 24, 30, 40, 50] {
        let cut: String = text.lines().filter(|l| l.split(' ').next().unwrap().parse::<u32>().map_or(true, |k| k <= n)).map(|l| format!("{l}\n")).collect();
        let mut f = FineField::new(&data::gravity(&cut, 0.0));
        let r = f.radius() * 1.05;
        time(format!("degree {n}"), &mut |i| { let u = (i % 100) as f64 * 0.005; let mut o = [0.0; 3]; f.add(1e14, r * 0.6, r * (0.64 - u * 0.1), r * 0.48, &mut o); black_box(o); });
    }
}
