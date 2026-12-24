/**
 * To geostationary orbit by way of a higher apogee (issue #252): the first burn raises apogee well above it, the second, there,
 * turns the plane and raises perigee to it, the third, at that perigee, brings apogee down. From a launch site far from the equator that takes
 * less delta-v than turning at geostationary height. For the campaign solver (campaign-solvers.ts, `geostationary`).
 *
 * Finite burns on the core's replay, exact ones: the caller runs it inside dispersion-repair.ts exactly(). The times, sizes and
 * directions of the burns are searched together (sequential quadratic programming) for the least delta-v that ends circular at
 * `radius` with inclination `inc`; the height of the first apogee is given. A local search: started again from
 * elsewhere it can end some m/s higher or lower.
 */
import type { CompleteMission } from '../../src/mission/objectives';
import type { MissionPlan } from '../../src/mission/plan';
import { appendLeg, cross, DAY, dot, MU_EARTH, norm, poleAt, relState, replay, separateAfter, toOrbital, unitv } from './campaign-solver';

const D = 180 / Math.PI;
const dotN = (a: number[], b: number[]) => a.reduce((q, v, i) => q + v * b[i], 0);

/** Gauss-Jordan with partial pivoting. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

function orbit(rel: number[], pole: number[]) {
  const r = rel.slice(0, 3), v = rel.slice(3, 6), h = cross(r, v), hn = norm(h);
  const a = 1 / (2 / norm(r) - dot(v, v) / MU_EARTH), e = Math.sqrt(Math.max(0, 1 - (hn * hn) / MU_EARTH / a));
  return { a, rp: a * (1 - e), inc: Math.acos(dot(h, pole) / hn) * D };
}

const dir = (yaw: number, pitch: number) => [Math.cos(pitch / D) * Math.cos(yaw / D), Math.cos(pitch / D) * Math.sin(yaw / D), Math.sin(pitch / D)];

/** The three burns from the parking orbit `base`, which crosses the equator at `tNode`. The upper stage flies the first as far as it can. */
export function highApogeeTransfer(mission: CompleteMission, base: MissionPlan, tNode: number, highApogee: number, radius: number, inc: number): MissionPlan {
  // The search flies a satellite with a bottomless tank (same wet mass): a plan on the way may need more than there is.
  const m = { ...mission, spacecraft: { ...mission.spacecraft, dryMass: 200 } };
  const pole = poleAt('earth', tNode + DAY);
  const long = { ...base, spacecraft: m.spacecraft, duration: 5 * DAY };
  const firstBurn = (t: number, dv: number, yaw: number) => separateAfter(m, appendLeg(m, long, t, dv, dir(yaw, 0)));
  const event = (p: MissionPlan, kind: string, after: number) => replay(p).events.find((e) => e.body === 'earth' && e.kind === kind && e.t > after);
  const endOf = (p: MissionPlan) => { const b = p.burns[p.burns.length - 1]; return b.start + b.duration; };

  // The first burn's size: apogee where it is wanted.
  const r1 = norm(relState({ ...long, duration: DAY }, 'earth', tNode).slice(0, 3));
  const dvGuess = Math.sqrt(MU_EARTH * (2 / r1 - 2 / (r1 + highApogee))) - Math.sqrt(MU_EARTH / r1);
  let lo = dvGuess - 60, hi = dvGuess + 150;
  for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2, e = event(firstBurn(tNode, mid, 0), 'apoapsis', tNode + 1800); if (!e || e.distance > highApogee) hi = mid; else lo = mid; }
  const dv1 = lo, raised = firstBurn(tNode, dv1, 0), top = event(raised, 'apoapsis', tNode + 1800)!;

  // x: [t1, yaw1, t2, dv2, yaw2, pitch2, t3, dv3, yaw3, pitch3], in units of 100 s, 10 m/s and degrees; times from the guesses.
  const UNIT_T = 100, UNIT_DV = 10;
  let t3 = 0;
  const plan = (y: number[]): MissionPlan => {
    let p = appendLeg(m, firstBurn(tNode + y[0] * UNIT_T, dv1, y[1]), top.t + y[2] * UNIT_T, y[3] * UNIT_DV, dir(y[4], y[5]));
    if (y.length > 6) p = appendLeg(m, p, t3 + y[6] * UNIT_T, y[7] * UNIT_DV, dir(180 + y[8], y[9]));
    return { ...p, duration: endOf(p) + 1 };
  };
  const after = (y: number[]) => { const p = plan(y); return relState(p, 'earth', p.epoch + p.duration); };
  /** Delta-v after the first burn, and the orbit after the last one as constraints that are smooth at a circular orbit: size, eccentricity vector, inclination. */
  const flown = (y: number[]) => {
    const rel = after(y), o = orbit(rel, pole), r = rel.slice(0, 3), v = rel.slice(3, 6), hv = cross(r, v);
    const ev = cross(v, hv).map((q, i) => q / MU_EARTH - r[i] / norm(r));
    return { f: y[3] + y[7], g: [(o.a - radius) / 20e3, dot(ev, unitv(r)) / 5e-4, dot(ev, unitv(cross(hv, r))) / 5e-4, (o.inc - inc) / 0.02] };
  };
  const H = 0.1;
  const central = (y: number[], f: (z: number[]) => number[]) => {
    const c = y.map((_, i) => [H, -H].map((d) => { const z = y.slice(); z[i] += d; return f(z); }));
    return c[0][0].map((_, k) => c.map(([p, q]) => (p[k] - q[k]) / (2 * H)));
  };
  /** Smallest damped steps that bring f to zero, over the variables `free`. */
  const newton = (y: number[], free: number[], f: (z: number[]) => number[], tol: number) => {
    let g = f(y);
    for (let it = 0; it < 40 && Math.hypot(...g) > tol; it++) {
      const J = central(y, f).map((r) => r.map((v, i) => (free.includes(i) ? v : 0))), scale = J.reduce((q, r) => q + dotN(r, r), 0);
      let done = false;
      for (let d = 1e-6; d < 1e9 && !done; d *= 8) {
        const mult = solve(J.map((r, i) => J.map((q, j) => dotN(r, q) + (i === j ? d * scale : 0))), g);
        const step = y.map((_, i) => -J.reduce((q, r, k) => q + r[i] * mult[k], 0)), z = y.map((v, i) => v + step[i]);
        if (Math.max(...step.map(Math.abs)) > 20) continue;
        const q = f(z);
        if (Math.hypot(...q) < Math.hypot(...g)) { y = z; g = q; done = true; }
      }
      if (!done) break;
    }
    return y;
  };

  // Impulsive guess at apogee, aimed about two thirds of the way: the engine turns with the velocity as the plane turns.
  const relTop = relState(raised, 'earth', top.t), east = unitv(cross(pole, relTop.slice(0, 3))), vTop = Math.sqrt(MU_EARTH * (2 / top.distance - 2 / (top.distance + radius)));
  const turn = toOrbital(relTop, east.map((v, i) => v * vTop - relTop[3 + i])), size = norm(turn);
  let x = newton([0, 0, 0, size / UNIT_DV, 0.65 * Math.atan2(turn[1], turn[0]) * D, Math.asin(turn[2] / size) * D], [3, 4], (y) => { const o = orbit(after(y), pole); return [(o.rp - radius) / 100e3, (o.inc - inc) / 0.2]; }, 0.05);
  const p2 = { ...plan(x), duration: 5 * DAY };
  t3 = event(p2, 'periapsis', p2.epoch + endOf(p2) + 600)!.t;
  x = newton([...x, 0, (Math.sqrt(MU_EARTH * (2 / radius - 2 / (radius + top.distance))) - Math.sqrt(MU_EARTH / radius)) / UNIT_DV, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], (y) => flown(y).g, 0.3);

  let now = flown(x), damp = 0.01, w = 0.5, lam = [0, 0, 0, 0];
  const merit = (q: { f: number; g: number[] }) => q.f + w * q.g.reduce((s, v) => s + Math.abs(v), 0);
  for (let it = 0; it < 130; it++) {
    const at = (...is: number[]) => { const y = x.slice(); for (const i of is) y[i] += H; return flown(y); };
    const plus = x.map((_, i) => at(i)), minus = x.map((_, i) => { const y = x.slice(); y[i] -= H; return flown(y); });
    const df = x.map((_, i) => (plus[i].f - minus[i].f) / (2 * H)), J = lam.map((_, c) => x.map((_v, i) => (plus[i].g[c] - minus[i].g[c]) / (2 * H)));
    const L = (q: { f: number; g: number[] }) => q.f + dotN(lam, q.g);
    const hess = x.map(() => x.map(() => 0));
    for (let i = 0; i < x.length; i++) for (let j = 0; j <= i; j++) hess[i][j] = hess[j][i] = i === j ? (L(plus[i]) + L(minus[i]) - 2 * L(now)) / (H * H) : (L(at(i, j)) - L(plus[i]) - L(plus[j]) + L(now)) / (H * H);
    let gain = 0;
    for (let q = 0; q < 14 && !gain; q++) {
      const K = [...hess.map((r, i) => [...r.map((v, j) => v + (i === j ? damp : 0)), ...J.map((c) => c[i])]), ...J.map((c) => [...c, 0, 0, 0, 0])];
      const s = solve(K, [...df.map((v) => -v), ...now.g.map((v) => -v)]), d = s.slice(0, x.length);
      // Shorter as well as more damped after a failure: damping alone leaves the step onto the constraints as it is.
      const short = Math.min(8 / Math.max(...d.map(Math.abs)), 0.7 ** q, 1), y = x.map((v, i) => v + d[i] * short), next = flown(y);
      if (merit(next) < merit(now)) {
        gain = merit(now) - merit(next);
        x = y; now = next; lam = s.slice(x.length);
        w = Math.max(0.2, 1.5 * Math.max(...lam.map(Math.abs)));
        damp = Math.max(1e-5, damp / 5);
      } else damp *= 6;
    }
    if (gain < 1e-4) break;
  }
  const miss = Math.hypot(...now.g);
  if (!(miss < 0.5)) throw new Error(`no transfer by way of ${highApogee / 1e3} km found (off by ${miss.toFixed(1)})`);
  return { ...plan(x), spacecraft: mission.spacecraft };
}
