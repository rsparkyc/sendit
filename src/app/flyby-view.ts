/**
 * Pure helpers for the planner's Flyby chain tab: the body picker's list and
 * default dates, the flyby maths the close-up draws (turn angles, periapsis,
 * feasibility), and the two SVG diagrams (top-down heliocentric sketch of the
 * chain, and a close-up of one flyby). Planning aids only: nothing here
 * touches the simulation, and none of it feeds back into the replay.
 */
import { keplerPropagate, type ChainResult, type FlybyReport } from './planning-layer';

const DEG = 180 / Math.PI;
const OBLIQUITY = (84381.406 / 3600) * (Math.PI / 180);
type V3 = readonly number[];
const mag = (v: V3) => Math.hypot(v[0], v[1], v[2]);

// -- Flyby maths ---------------------------------------------------------------

/** Angle between two vectors, rad (0..pi). */
export function turnAngle(vIn: V3, vOut: V3): number {
  const c = (vIn[0] * vOut[0] + vIn[1] * vOut[1] + vIn[2] * vOut[2]) / (mag(vIn) * mag(vOut));
  return Math.acos(Math.max(-1, Math.min(1, c)));
}

/** Hyperbola eccentricity for a periapsis radius rp at excess speed vinf. */
export const eccentricity = (vinf: number, mu: number, rp: number): number => 1 + (rp * vinf * vinf) / mu;

/** Largest turn a ballistic flyby at vinf can make with periapsis no lower than rp, rad. */
export function maxTurn(vinf: number, mu: number, rp: number): number {
  return 2 * Math.asin(1 / eccentricity(vinf, mu, rp));
}

/** Largest turn of a powered flyby (v∞ in, v∞ out, burn at periapsis) with periapsis rp, rad. */
export function maxTurnPowered(vin: number, vout: number, mu: number, rp: number): number {
  return Math.asin(1 / eccentricity(vin, mu, rp)) + Math.asin(1 / eccentricity(vout, mu, rp));
}

/** Periapsis radius of a ballistic flyby at vinf that turns by `turn` rad (Infinity with no turn, 0 at 180°). */
export function ballisticPeriapsis(vinf: number, mu: number, turn: number): number {
  const s = Math.sin(turn / 2);
  return s > 0 ? (mu / (vinf * vinf)) * (1 / s - 1) : Infinity;
}

/** Periapsis burn that changes the excess speed from vin to vout at periapsis rp, m/s. */
export function periapsisBurn(vin: number, vout: number, mu: number, rp: number): number {
  return Math.abs(Math.sqrt(vout * vout + (2 * mu) / rp) - Math.sqrt(vin * vin + (2 * mu) / rp));
}

export type Verdict = 'ok' | 'powered' | 'low' | 'surface';
/** A periapsis burn below this is called ballistic, m/s. */
export const BALLISTIC_DV = 1;

/**
 * Plain feasibility of a flyby from its report: through the planet ("surface"),
 * into the atmosphere or below the minimum altitude ("low"), clear but needing a
 * periapsis burn ("powered"), or a free ballistic pass ("ok").
 */
export function verdict(f: Pick<FlybyReport, 'rpPowered' | 'radius' | 'minRadius' | 'periapsisDv'>): Verdict {
  if (!(f.rpPowered >= f.radius)) return 'surface';
  if (f.rpPowered < f.minRadius) return 'low';
  return f.periapsisDv > BALLISTIC_DV ? 'powered' : 'ok';
}

export const VERDICT_TEXT: Record<Verdict, string> = {
  ok: 'Feasible: a free (ballistic) flyby',
  powered: 'Feasible with a periapsis burn',
  low: 'Too low: periapsis inside the atmosphere / below the minimum altitude',
  surface: 'Impossible: periapsis below the surface',
};
export const VERDICT_COLOR: Record<Verdict, string> = { ok: '#5fd38a', powered: '#e8c050', low: '#ff9a4a', surface: '#ff6b6b' };

// -- Sequence defaults ----------------------------------------------------------

export interface PickBody {
  id: string;
  name: string;
  /** Heliocentric J2000 state, m and m/s. */
  helio: readonly number[];
}

/** Semi-major axis about the sun from a heliocentric state (vis-viva), m. */
export function semiMajorAxis(s: readonly number[], muSun: number): number {
  const r = Math.hypot(s[0], s[1], s[2]);
  const v2 = s[3] * s[3] + s[4] * s[4] + s[5] * s[5];
  return 1 / (2 / r - v2 / muSun);
}

/** Hohmann transfer time between circular orbits of radii a1 and a2, s. */
export function hohmannTime(a1: number, a2: number, muSun: number): number {
  const a = (a1 + a2) / 2;
  return Math.PI * Math.sqrt((a * a * a) / muSun);
}

/**
 * A leg's reference time of flight between two bodies, s, rounded to whole days: the Hohmann transfer time
 * between circular orbits at their semi-major axes, or one orbital period of the body (at least a year) for a
 * return to the same body (a half-period Lambert leg back to the same point is degenerate).
 */
export function legReference(from: PickBody, to: PickBody, muSun: number): number {
  const a1 = semiMajorAxis(from.helio, muSun);
  const a2 = semiMajorAxis(to.helio, muSun);
  const t = from.id === to.id ? 365.25 * 86400 * Math.max(1, Math.sqrt((a1 / 1.496e11) ** 3)) : hohmannTime(a1, a2, muSun);
  return Math.round(t / 86400) * 86400;
}

/** A starting date for the next encounter: the previous one plus the leg's reference time (at least 30 days). */
export function nextDate(prevT: number, from: PickBody, to: PickBody, muSun: number): number {
  return prevT + Math.max(30 * 86400, legReference(from, to, muSun));
}

/** Shortest flight time a chain leg's slider allows, days. */
export const MIN_TOF_DAYS = 5;

/**
 * A leg's flight-time slider around its reference time `ref` (s) with ± `halfDays`: slider values are whole days
 * from `ref`, from `min` (raised so the flight time stays at least MIN_TOF_DAYS) to `max`; lo and hi are the flight
 * times (s) at the ends.
 */
export function tofSlider(ref: number, halfDays: number): { min: number; max: number; lo: number; hi: number } {
  const min = Math.max(-halfDays, Math.ceil(MIN_TOF_DAYS - ref / 86400));
  return { min, max: halfDays, lo: ref + min * 86400, hi: ref + halfDays * 86400 };
}

/** The encounter times with encounter i moved to `t` and every later one moved with it (each later leg keeps its flight time). */
export function rippleTimes(times: readonly number[], i: number, t: number): number[] {
  const d = t - times[i];
  return times.map((x, j) => (j >= i ? x + d : x));
}

// -- Diagrams -----------------------------------------------------------------------

/** ICRF to ecliptic x, y (the top-down view). */
export function toEcliptic(r: V3): [number, number] {
  return [r[0], Math.cos(OBLIQUITY) * r[1] + Math.sin(OBLIQUITY) * r[2]];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fx = (x: number) => x.toFixed(1);

export interface ChainPicture {
  seq: readonly string[];
  names: readonly string[];
  times: readonly number[];
  /** Heliocentric ICRF state of each encounter body at its encounter, m and m/s. */
  states: readonly (readonly number[])[];
  result: ChainResult;
  muSun: number;
}

/** Colors per body for the sketch (fallback grey). */
const BODY_COLOR: Record<string, string> = { mercury: '#b0a99f', venus: '#e6c27a', earth: '#5aa8ff', mars: '#e0704a', jupiter: '#d9a66b', saturn: '#e8d08a', uranus: '#8fe3e3', neptune: '#5c7cff', pluto: '#c9b49a' };
export const bodyColor = (id: string) => BODY_COLOR[id] ?? '#aaa';

/** Points (ecliptic x, y) along a Kepler arc from state (r, v) over dt seconds. */
function arc(r: V3, v: V3, dt: number, mu: number, n: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const p = i === 0 ? r : keplerPropagate(r, v, (dt * i) / n, mu).r;
    pts.push(toEcliptic(p));
  }
  return pts;
}

/** Top-down (ecliptic) SVG of the chain: sun, planet orbits, Lambert legs, encounter markers. */
export function chainSvg(p: ChainPicture, size = 420): string {
  const legs = p.result.legs;
  const orbits: { id: string; pts: [number, number][] }[] = [];
  const seen = new Set<string>();
  p.seq.forEach((id, i) => {
    if (seen.has(id)) return;
    seen.add(id);
    const s = p.states[i];
    const a = semiMajorAxis(s, p.muSun);
    const period = a > 0 ? 2 * Math.PI * Math.sqrt((a * a * a) / p.muSun) : 0;
    if (period > 0) orbits.push({ id, pts: arc(s.slice(0, 3), s.slice(3, 6), period, p.muSun, 120) });
  });
  const legPts = legs.map((l, i) => {
    const r0 = p.states[i].slice(0, 3);
    // Enough points per revolution that multi-revolution loops and resonant orbits stay smooth.
    return Number.isFinite(l.v1[0]) ? arc(r0, l.v1, l.t1 - l.t0, p.muSun, 80 * (1 + l.revs)) : [toEcliptic(r0), toEcliptic(p.states[i + 1])];
  });
  let ext = 0;
  for (const o of [...orbits.map((o) => o.pts), ...legPts]) for (const [x, y] of o) if (Number.isFinite(x) && Number.isFinite(y)) ext = Math.max(ext, Math.abs(x), Math.abs(y));
  ext = ext > 0 ? ext * 1.12 : 1;
  const h = size / 2;
  const sx = (x: number) => h + (x / ext) * h;
  const sy = (y: number) => h - (y / ext) * h;
  const path = (pts: [number, number][]) => pts.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).map(([x, y], i) => `${i ? 'L' : 'M'}${fx(sx(x))},${fx(sy(y))}`).join('');
  const out: string[] = [];
  out.push(`<svg class="pl-chain-map" viewBox="0 0 ${size} ${size}" width="100%" role="img" aria-label="Top-down view of the chain: ${esc(p.names.join(' to '))}" xmlns="http://www.w3.org/2000/svg">`);
  out.push(`<rect width="${size}" height="${size}" fill="#0b0f18" rx="6"/>`);
  for (const o of orbits) out.push(`<path d="${path(o.pts)}" fill="none" stroke="${bodyColor(o.id)}" stroke-opacity="0.35" stroke-dasharray="3 4"/>`);
  out.push(`<circle cx="${h}" cy="${h}" r="6" fill="#ffd24a"/><text x="${h + 8}" y="${h - 8}" class="lbl">Sun</text>`);
  const flyIdx = new Map(p.result.flybys.map((f, i) => [i + 1, f]));
  legPts.forEach((pts, i) => {
    const l = legs[i];
    const ok = Number.isFinite(l.v1[0]);
    const res = l.resonant;
    // Resonant returns in green (a 2 pi return draws a closed loop: the spacecraft's whole orbit); multi-revolution legs loop too.
    const col = !ok ? '#ff6b6b' : res ? '#7fe0c0' : '#ffffff';
    const kind = res ? 'resonant' : l.revs > 0 ? 'multirev' : 'lambert';
    out.push(`<path class="pl-leg" data-leg="${i + 1}" data-kind="${kind}" d="${path(pts)}${res && res.ratio !== 'half' && ok ? 'Z' : ''}" fill="none" stroke="${col}" stroke-width="2"${ok ? '' : ' stroke-dasharray="6 4"'}/>`);
    const m = pts[Math.floor(pts.length / (res && res.ratio !== 'half' ? 4 : 2))];
    const tag = res ? ` (${res.ratio === 'half' ? 'half-period' : res.ratio})` : l.revs > 0 ? ` (${l.revs} rev${l.revs > 1 ? 's' : ''})` : '';
    if (m && Number.isFinite(m[0] + m[1])) out.push(`<text x="${fx(sx(m[0]) + 6)}" y="${fx(sy(m[1]) - 6)}" class="lbl leg">Leg ${i + 1}${esc(tag)}</text>`);
  });
  p.seq.forEach((id, i) => {
    const [x, y] = toEcliptic(p.states[i]);
    const f = flyIdx.get(i);
    const ring = f ? VERDICT_COLOR[verdict(f)] : i === 0 ? '#8fd0ff' : '#c9a0ff';
    const role = i === 0 ? 'depart' : f ? 'flyby' : 'arrive';
    out.push(`<g class="pl-enc" data-role="${role}"><circle cx="${fx(sx(x))}" cy="${fx(sy(y))}" r="6" fill="${bodyColor(id)}" stroke="${ring}" stroke-width="3"/>`);
    out.push(`<text x="${fx(sx(x) + 9)}" y="${fx(sy(y) + 14)}" class="lbl">${i + 1}. ${esc(p.names[i])} (${role})</text></g>`);
  });
  const au = 1.495978707e11;
  const bar = (au / ext) * h;
  if (bar > 20 && bar < size - 40) out.push(`<path d="M12,${size - 14}h${fx(bar)}" stroke="#889" stroke-width="2"/><text x="12" y="${size - 20}" class="lbl">1 AU</text>`);
  out.push(`<text x="${size - 10}" y="18" text-anchor="end" class="lbl">Top-down (ecliptic), dashed: planet orbits</text>`);
  out.push('</svg>');
  return out.join('');
}

/**
 * Close-up of one flyby in its own plane, periapsis to the right: the planet,
 * its minimum-altitude ring, the incoming and outgoing hyperbola branches (the
 * powered-flyby model's periapsis), and the v∞ in / out arrows.
 */
export function flybySvg(f: FlybyReport, mu: number, name: string, size = 260): string {
  if (!(Number.isFinite(f.vInfInMag) && Number.isFinite(f.vInfOutMag) && f.vInfInMag > 0 && f.vInfOutMag > 0 && mu > 0)) {
    // A leg with no Lambert solution (e.g. dates out of order while editing): nothing to draw.
    return `<svg class="pl-flyby-svg" data-verdict="none" viewBox="0 0 ${size} ${size / 3}" width="100%" role="img" aria-label="${esc(name)} flyby: no solution" xmlns="http://www.w3.org/2000/svg"><rect width="${size}" height="${size / 3}" fill="#0b0f18" rx="6"/><text x="10" y="${size / 6}" class="lbl">No transfer for these dates</text></svg>`;
  }
  const v = verdict(f);
  const col = VERDICT_COLOR[v];
  const rp = Number.isFinite(f.rpPowered) && f.rpPowered > 0 ? f.rpPowered : f.radius * 0.5;
  const eIn = eccentricity(f.vInfInMag, mu, rp);
  const eOut = eccentricity(f.vInfOutMag, mu, rp);
  // Scale: show the planet and a generous stretch of the asymptotes.
  const ext = Math.max(rp, f.minRadius) * 4;
  const h = size / 2;
  const cx = h - size * 0.12;
  const k = (h * 0.95) / ext;
  const P = (x: number, y: number) => `${fx(cx + x * k)},${fx(h - y * k)}`;
  const branch = (e: number, sign: 1 | -1) => {
    // r(nu) = p / (1 + e cos nu), nu from 0 to just short of the asymptote; sign picks the branch.
    const p = rp * (1 + e);
    const nuInf = Math.acos(-1 / e);
    const pts: string[] = [];
    for (let i = 0; i <= 60; i++) {
      const nu = (nuInf * 0.985 * i) / 60;
      const r = p / (1 + e * Math.cos(nu));
      if (r > ext * 1.6) break;
      pts.push(P(r * Math.cos(nu), sign * r * Math.sin(nu)));
    }
    return pts;
  };
  // Incoming below the axis heading up (nu < 0), outgoing above.
  const inPts = branch(eIn, -1).reverse();
  const outPts = branch(eOut, 1);
  const asym = (e: number, sign: 1 | -1): [number, number] => {
    const nu = Math.acos(-1 / e);
    // Velocity direction along the asymptote: for nu -> nuInf the flight direction is (-sin nu, e + cos nu) normalised.
    const dx = -Math.sin(nu);
    const dy = e + Math.cos(nu);
    const n = Math.hypot(dx, dy);
    return [dx / n, (sign * dy) / n];
  };
  const din = asym(eIn, -1);
  const dIn: [number, number] = [-din[0], din[1]];
  const dOut = asym(eOut, 1);
  const out: string[] = [];
  out.push(`<svg class="pl-flyby-svg" data-verdict="${v}" viewBox="0 0 ${size} ${size}" width="100%" role="img" aria-label="${esc(name)} flyby close-up: ${esc(VERDICT_TEXT[v])}" xmlns="http://www.w3.org/2000/svg">`);
  out.push(`<rect width="${size}" height="${size}" fill="#0b0f18" rx="6" stroke="${col}" stroke-opacity="0.6"/>`);
  out.push(`<defs><marker id="ah-${esc(f.body)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#ddd"/></marker></defs>`);
  if (f.minRadius > f.radius) out.push(`<circle cx="${fx(cx)}" cy="${fx(h)}" r="${fx(f.minRadius * k)}" fill="#6aa0ff" fill-opacity="0.15" stroke="#6aa0ff" stroke-opacity="0.5" stroke-dasharray="3 3"/>`);
  out.push(`<circle cx="${fx(cx)}" cy="${fx(h)}" r="${fx(f.radius * k)}" fill="${bodyColor(f.body)}" fill-opacity="0.85"/>`);
  out.push(`<polyline points="${[...inPts, ...outPts].join(' ')}" fill="none" stroke="${col}" stroke-width="2.5"/>`);
  out.push(`<circle cx="${fx(cx + rp * k)}" cy="${fx(h)}" r="3.5" fill="${col}"/>`);
  out.push(`<text x="${fx(cx + rp * k + 6)}" y="${fx(h + 4)}" class="lbl">periapsis</text>`);
  // v∞ arrows: incoming at the start of the incoming branch, outgoing at the end of the outgoing one.
  const L = size * 0.18;
  const [ix, iy] = inPts[0].split(',').map(Number);
  const [ox, oy] = outPts[outPts.length - 1].split(',').map(Number);
  out.push(`<line x1="${fx(ix)}" y1="${fx(iy)}" x2="${fx(ix + dIn[0] * L)}" y2="${fx(iy - dIn[1] * L)}" stroke="#ddd" stroke-width="2" marker-end="url(#ah-${esc(f.body)})"/>`);
  out.push(`<line x1="${fx(ox - dOut[0] * L)}" y1="${fx(oy + dOut[1] * L)}" x2="${fx(ox)}" y2="${fx(oy)}" stroke="#ddd" stroke-width="2" marker-end="url(#ah-${esc(f.body)})"/>`);
  out.push(`<text x="${fx(ix + 4)}" y="${fx(iy - 6)}" class="lbl">v∞ in ${(f.vInfInMag / 1e3).toFixed(2)} km/s</text>`);
  out.push(`<text x="${fx(Math.min(ox, size - 120))}" y="${fx(Math.max(oy + 16, 14))}" class="lbl">v∞ out ${(f.vInfOutMag / 1e3).toFixed(2)} km/s</text>`);
  out.push(`<text x="8" y="${size - 8}" class="lbl">Turn ${(f.turnAngle * DEG).toFixed(1)}°</text>`);
  out.push('</svg>');
  return out.join('');
}
