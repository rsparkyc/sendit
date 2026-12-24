/**
 * Exploratory (issue #252), not a check: is a supersynchronous transfer (apogee far above geostationary, the plane turned
 * there, apogee lowered at the 42,164 km perigee) cheaper than the direct one? Burns are exact and finite, on the core's
 * replay with the ascent model and the real stages. Each plan is optimized by SQP over the times, sizes and
 * directions of all its burns, for a given first apogee.
 *
 *   SUPERSYNC=<mission>[:<site>[:<apogee km>,...]] [INC=0.9] [LAUNCH_H=<hours after the epoch>] [SUPERSYNC_OUT=<file>] scripts/lease.sh --cpu 1 --mem 2G -- npx vitest run test/supersync-geo.test.ts
 *
 * An apogee of 0 is the direct transfer (two burns). SUPERSYNC_OUT appends each plan as a JSON line. INC: the inclination
 * the plans end at, degrees. ITERS: SQP iterations (default 40; the last 20 m/s can take 130).
 *
 *   SUPERSYNC_FLY=<file of such lines> PILOT=60 [PILOT_OUT=<file>] ... flies each three-burn plan with the burns' errors, by the
 * test pilot's tools (helpers/pilot.ts): re-tune the burn at apogee, then the one at perigee, on the estimate; then trim.
 */
import { describe, it } from 'vitest';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;

describe.skipIf(!ENV.SUPERSYNC)('supersynchronous transfer to geostationary orbit', { timeout: 3_600_000 }, async () => {
  if (!ENV.SUPERSYNC) { it.skip('explores (SUPERSYNC=...)', () => {}); return; }
  const { CAMPAIGN } = await import('../src/mission/campaign');
  const S = await import('./helpers/campaign-solver');
  const { lowestInclination, nodeTime } = await import('./helpers/campaign-solvers');
  const { exact } = await import('./helpers/dispersion-repair');
  const { appendFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as { appendFileSync(p: string, s: string): void };
  const [id, site = 'baikonur', list = '0,60000,80000,100000,130000'] = ENV.SUPERSYNC.split(':');
  const real = CAMPAIGN.find((x) => x.id === id)!;
  // The search flies a satellite with a bottomless tank (same wet mass), so that every plan can be costed; the result is flown on the real one.
  const m = { ...real, spacecraft: { ...real.spacecraft, dryMass: 200 } };
  const tank = real.spacecraft.engines[0].isp * 9.80665 * Math.log(real.spacecraft.wetMass / real.spacecraft.dryMass);
  const RG = 42164e3, INC = Number(ENV.INC ?? 0.9), D = 180 / Math.PI, mu = S.MU_EARTH;
  const say = (s: string) => console.log(`SS ${s}`);

  const orbit = (rel: number[], pole: number[]) => {
    const r = rel.slice(0, 3), v = rel.slice(3, 6), h = S.cross(r, v), hn = S.norm(h), rn = S.norm(r);
    const a = 1 / (2 / rn - S.dot(v, v) / mu), e = Math.sqrt(Math.max(0, 1 - (hn * hn) / mu / a));
    return { rp: a * (1 - e), ra: a * (1 + e), inc: Math.acos(S.dot(h, pole) / hn) * D };
  };
  const dotN = (a: number[], b: number[]) => a.reduce((q, v, i) => q + v * b[i], 0);
  const solve = (A: number[][], b: number[]) => {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
    }
    return M.map((r, i) => r[n] / r[i]);
  };

  it(ENV.SUPERSYNC, () => exact(() => {
    const low = lowestInclination(site);
    const l = { site, t: real.epoch + Number(ENV.LAUNCH_H ?? 0) * 3600, az: low.az, alt: 180e3 };
    const base = S.launchPlan(m, l, [], 3 * 3600);
    const t0 = nodeTime(base, S.insertion(base).t + 600, false);
    const pole = S.poleAt('earth', t0 + S.DAY);
    say(`${id} @ ${site}: inclination ${low.inc.toFixed(2)}, upper stage has ${S.stageDvLeft(m, base, t0).toFixed(0)} m/s with the satellite on (${S.stackAt(m, base, t0).propellant.toFixed(0)} kg); satellite's tank ${tank.toFixed(0)} m/s`);
    const long = { ...base, duration: 5 * S.DAY };
    const dir = (yaw: number, pitch: number) => [Math.cos(pitch / D) * Math.cos(yaw / D), Math.cos(pitch / D) * Math.sin(yaw / D), Math.sin(pitch / D)];
    const firstBurn = (t: number, dv: number, yaw: number) => S.separateAfter(m, S.appendLeg(m, long, t, dv, dir(yaw, 0)));
    const event = (p: typeof base, kind: string, after: number) => S.replay(p).events.find((e) => e.body === 'earth' && e.kind === kind && e.t > after)!;

    for (const km of list.split(',').map(Number)) {
      const direct = km === 0, RA = direct ? RG : km * 1e3, began = Date.now();
      const r1 = 6558e3, dvGuess = Math.sqrt(mu * (2 / r1 - 2 / (r1 + RA))) - Math.sqrt(mu / r1);
      let lo = dvGuess - 60, hi = dvGuess + 150;
      for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2, a = event(firstBurn(t0, mid, 0), 'apoapsis', t0 + 1800); if (!a || a.distance > RA) hi = mid; else lo = mid; }
      const dv1 = lo, p1 = firstBurn(t0, dv1, 0), a = event(p1, 'apoapsis', t0 + 1800);
      // Impulsive guesses for the burns at apogee and at perigee.
      const relA = S.relState(p1, 'earth', a.t), east = S.unitv(S.cross(pole, relA.slice(0, 3)));
      const va = Math.sqrt(mu * (2 / a.distance - 2 / (a.distance + RG)));
      const want = (rel: number[], v: number) => { const o = S.toOrbital(rel, S.unitv(rel.slice(0, 3)).length ? east.map((x, i) => x * v - rel[3 + i]) : []); return { dv: S.norm(o), yaw: Math.atan2(o[1], o[0]) * D, pitch: Math.asin(o[2] / S.norm(o)) * D }; };
      const g = want(relA, va);
      // x: [t1, yaw1, t2, dv2, yaw2, pitch2, (t3, dv3, yaw3, pitch3)] in units of 100 s, degrees and 10 m/s.
      let x = [0, 0, 0, g.dv / 10, g.yaw, g.pitch];
      const unitT = 100;
      let t3 = 0;
      const plan = (y: number[], mm = m) => {
        let p = firstBurn(Math.max(t0 + y[0] * unitT, base.epoch + 900), dv1, y[1]);
        p = S.appendLeg(mm, p, a.t + y[2] * unitT, y[3] * 10, dir(y[4], y[5]));
        if (y.length > 6) p = S.appendLeg(mm, p, t3 + y[6] * unitT, y[7] * 10, dir(180 + y[8], y[9]));
        const b = p.burns[p.burns.length - 1];
        return { ...p, duration: b.start + b.duration + 1 };
      };
      const h = 0.1;
      /** The orbit after the last burn, as constraints that are smooth at a circular orbit: size, eccentricity vector, inclination. */
      const flew = (y: number[]) => {
        const p = plan(y), rel = S.relState(p, 'earth', p.epoch + p.duration), o = orbit(rel, pole), r = rel.slice(0, 3), v = rel.slice(3, 6);
        const hv = S.cross(r, v), ev = S.cross(v, hv).map((q, i) => q / mu - r[i] / S.norm(r));
        const e1 = S.unitv(r), e2 = S.unitv(S.cross(hv, r)), aa = (o.rp + o.ra) / 2;
        return { f: y[3] + (y.length > 6 ? y[7] : 0), g: [(aa - RG) / 20e3, S.dot(ev, e1) / 5e-4, S.dot(ev, e2) / 5e-4, (o.inc - INC) / 0.02], o };
      };
      const count = (y: number[]) => { evals++; return flew(y); };
      let evals = 0;
      const jacobian = (y: number[], f: (z: number[]) => number[]) => {
        const c = y.map((_, i) => [h, -h].map((d) => { const z = y.slice(); z[i] += d; return f(z); }));
        return c[0][0].map((_, k) => c.map(([p, q]) => (p[k] - q[k]) / (2 * h)));
      };
      /** Smallest steps that bring f to zero, over the variables `free`. */
      const newton = (y: number[], free: number[], f: (z: number[]) => number[], tol: number) => {
        const size = (q: number[]) => Math.hypot(...q);
        let g = f(y);
        for (let it = 0; it < 40 && size(g) > tol; it++) {
          const J = jacobian(y, f).map((r) => r.map((v, i) => (free.includes(i) ? v : 0)));
          const scale = J.reduce((q, r) => q + dotN(r, r), 0);
          let done = false;
          for (let d = 1e-6; d < 1e9 && !done; d *= 8) {
            const mult = solve(J.map((r, i) => J.map((q, j) => dotN(r, q) + (i === j ? d * scale : 0))), g);
            const step = y.map((_, i) => -J.reduce((q, r, k) => q + r[i] * mult[k], 0));
            const z = y.map((v, i) => v + step[i]);
            if (Math.max(...step.map(Math.abs)) > 20) continue;
            const q = f(z);
            if (size(q) < size(g)) { y = z; g = q; done = true; }
          }
          if (ENV.TRACE && it % 5 === 0) say(`    newton ${it}: ${g.map((v) => v.toFixed(2)).join(' ')} at ${y.map((v) => v.toFixed(2)).join(' ')}`);
          if (!done) break;
        }
        return { y, miss: size(g) };
      };
      // First the turn at apogee alone (aiming about halfway: the engine turns with the velocity), then what follows.
      const turned = (y: number[]) => { const p = plan(y), o = orbit(S.relState(p, 'earth', p.epoch + p.duration), pole); evals++; return [(o.rp - (direct ? RG - 100e3 : RG)) / 100e3, (o.inc - INC) / 0.2]; };
      x[4] *= 0.65;
      x = newton(x, [3, 4], turned, 0.05).y;
      if (!direct) {
        const p2 = { ...plan(x), duration: 5 * S.DAY }, b = p2.burns[p2.burns.length - 1], pe = event(p2, 'periapsis', p2.epoch + b.start + b.duration + 600);
        t3 = pe.t;
        x.push(0, (Math.sqrt(mu * (2 / RG - 2 / (RG + a.distance))) - Math.sqrt(mu / RG)) / 10, 0, 0);
      }
      const start = newton(x, x.map((_, i) => i), (y) => count(y).g, 0.3);
      x = start.y;
      if (ENV.TRACE) say(`  start: miss ${start.miss.toFixed(2)} after ${evals} flights: ${x.map((v) => v.toFixed(2)).join(' ')}`);
      const n = x.length;
      let now = flew(x), damp = 0.01, w = 0.5;
      const merit = (q: { f: number; g: number[] }) => q.f + w * q.g.reduce((q, v) => q + Math.abs(v), 0);
      let lam = [0, 0, 0, 0];
      for (let it = 0; it < Number(ENV.ITERS ?? 40); it++) {
        const at = (i: number, j = -1) => { const y = x.slice(); y[i] += h; if (j >= 0) y[j] += h; evals++; return flew(y); };
        const one = x.map((_, i) => at(i)), minus = x.map((_, i) => { const y = x.slice(); y[i] -= h; evals++; return flew(y); });
        const df = x.map((_, i) => (one[i].f - minus[i].f) / (2 * h)), J = [0, 1, 2, 3].map((c) => x.map((_, i) => (one[i].g[c] - minus[i].g[c]) / (2 * h)));
        const L = (q: { f: number; g: number[] }) => q.f + lam.reduce((s, v, c) => s + v * q.g[c], 0);
        const H = x.map(() => Array(n).fill(0) as number[]);
        for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) H[i][j] = H[j][i] = i === j ? (L(one[i]) + L(minus[i]) - 2 * L(now)) / (h * h) : (L(at(i, j)) - L(one[i]) - L(one[j]) + L(now)) / (h * h);
        let moved = false, gain = 0;
        for (let q = 0; q < 14 && !moved; q++) {
          const K = [...H.map((r, i) => [...r.map((v, j) => v + (i === j ? damp : 0)), ...J.map((c) => c[i])]), ...J.map((c) => [...c, 0, 0, 0, 0])];
          const s = solve(K, [...df.map((v) => -v), ...now.g.map((v) => -v)]);
          let d = s.slice(0, n);
          const size = Math.max(...d.map(Math.abs)), cap = 8;
          // Shorter as well as more damped after a failure: damping alone leaves the step onto the constraints as it is.
          const short = Math.min(cap / size, 0.7 ** q, 1);
          d = d.map((v) => v * short);
          let next;
          try { next = flew(x.map((v, i) => v + d[i])); evals++; } catch { next = null; }
          if (next && merit(next) < merit(now)) { gain = merit(now) - merit(next); x = x.map((v, i) => v + d[i]); now = next; lam = s.slice(n); w = Math.max(0.2, 1.5 * Math.max(...lam.map(Math.abs))); damp = Math.max(1e-5, damp / 5); moved = true; } else damp *= 6;
        }
        if (ENV.TRACE) say(`  ${it}: f ${now.f.toFixed(3)} rp ${(now.o.rp / 1e3).toFixed(0)} ra ${(now.o.ra / 1e3).toFixed(0)} inc ${now.o.inc.toFixed(3)} damp ${damp.toExponential(1)} moved ${moved} x ${x.map((v) => v.toFixed(2)).join(' ')}`);
        if (!moved || gain < 1e-4) break;
      }
      const best = plan(x), last = best.burns[best.burns.length - 1], arrive = last.start + last.duration;
      const sat = 10 * now.f + Math.max(0, dv1 - S.stageDvLeft(m, base, t0));
      say(`${direct ? 'direct' : `${km} km`}: flight ${(dv1 + 10 * now.f).toFixed(1)} = ${dv1.toFixed(0)} + ${(x[3] * 10).toFixed(0)}${direct ? '' : ` + ${(x[7] * 10).toFixed(0)}`}; satellite ${sat.toFixed(0)} (tank spare ${(tank - sat).toFixed(0)} m/s); in place after ${(arrive / 3600).toFixed(1)} h; rp ${(now.o.rp / 1e3).toFixed(0)} ra ${(now.o.ra / 1e3).toFixed(0)} inc ${now.o.inc.toFixed(3)}; ${evals} flights, ${((Date.now() - began) / 1e3).toFixed(0)} s; x ${x.map((v) => v.toFixed(2)).join(' ')}`);
      const finished = { ...best, spacecraft: real.spacecraft, duration: Math.min(real.maxDuration, arrive + 4.5 * S.DAY) };
      say(S.describeRun(real, S.fly(real, finished)));
      if (ENV.SUPERSYNC_OUT) appendFileSync(ENV.SUPERSYNC_OUT, `${JSON.stringify({ id, site, km, plan: finished })}\n`);
    }
  }));
});

describe.skipIf(!ENV.SUPERSYNC_FLY)('the pilot flies supersynchronous transfers', { timeout: 3_600_000 }, async () => {
  if (!ENV.SUPERSYNC_FLY) { it.skip('flies (SUPERSYNC_FLY=...)', () => {}); return; }
  const { CAMPAIGN } = await import('../src/mission/campaign');
  const { loadTestCore } = await import('../src/app/core-test-module');
  const { nodesOf } = await import('../src/app/nodes');
  const { Pilot, seedStream, apsisAfter, coastingAfter, off, tuneOrbit, trimOrbit } = await import('./helpers/pilot');
  const { appendFileSync, readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as { appendFileSync(p: string, s: string): void; readFileSync(p: string, e: string): string };
  const engine = (await loadTestCore())!;
  type Line = { id: string; site: string; km: number; plan: import('../src/mission/plan').MissionPlan };
  const lines = readFileSync(ENV.SUPERSYNC_FLY, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line).filter((l) => l.km > 0);
  for (const { id, site, km, plan } of lines) {
    it(`${id} ${km}`, () => {
      const m = CAMPAIGN.find((x) => x.id === id)!, goal = m.objectives.find((o) => o.kind === 'orbit')!;
      const limit = m.launchSites!.find((s) => s.site === site)!;
      const design = { ...plan, duration: Math.min(m.maxDuration, limit.offered ? limit.maxTime : Infinity) };
      const P = design.burns.length - 1, A = P - 1, RG = (goal.periapsis[0] + goal.periapsis[1]) / 2;
      for (let n = Number(ENV.PILOT_FROM ?? 0); n < Number(ENV.PILOT_FROM ?? 0) + Number(ENV.PILOT ?? 5); n++) {
        engine.setExact(false);
        engine.setTracking(null);
        const p = new Pilot(engine, m, design, seedStream(n));
        for (let k = 0; k < A; k++) { p.advance(p.plan.burns[k].start); p.advance(coastingAfter(p, k)); }
        // At apogee: perigee up to the geostationary height and the plane turned, an hour before, on the estimate.
        p.advance(p.plan.burns[A].start - 3600);
        const size = (k: number) => Math.hypot(...nodesOf(p.plan)[k].node.dv), was = size(A);
        p.tune(A, [600, 10, 10, 10], ({ flight }) => {
          if (flight.result.outcome !== 'completed') return 1e6;
          const o = p.orbitAtEnd('earth', flight.result.finalT);
          return Math.abs(o.rp - RG) / 2e3 + 10 * off(o.inc, goal.inclination!) + flight.result.stages.reduce((s, x) => s + x.deltaV, 0) / 20;
        }, 10);
        p.say(`apogee burn re-tuned: ${was.toFixed(1)} → ${size(A).toFixed(1)} m/s`);
        p.advance(p.plan.burns[A].start);
        p.advance(coastingAfter(p, A));
        // At perigee: apogee down, centered on perigee as tracking has it two hours before, then re-tuned.
        p.advance(p.plan.burns[P].start - 2 * 3600);
        const at = apsisAfter(p, 'periapsis', p.met).t;
        p.plan = { ...p.plan, burns: p.plan.burns.map((b, i) => (i === P ? { ...b, start: at - b.duration / 2 } : b)) };
        p.advance(p.plan.burns[P].start - 900);
        tuneOrbit(p, P, goal, [300, 10, 10, 10]);
        p.advance(p.plan.burns[P].start);
        p.advance(coastingAfter(p, P));
        trimOrbit(p, goal);
        const f = p.score(), left = engine.replayFull(f.plan, m.id, m, 1).result.stages.at(-1)!.propellantLeft;
        const line = { id, site, km, n, success: f.success, goals: f.goals, dv: f.ev.deltaV, time: f.ev.missionTime, left, score: f.ev.score, detail: f.ev.objectives.map((o) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`), corrections: f.corrections, log: f.log };
        if (ENV.PILOT_OUT) appendFileSync(ENV.PILOT_OUT, `${JSON.stringify(line)}\n`);
        else console.log(`SS ${JSON.stringify(line)}`);
      }
    });
  }
});
