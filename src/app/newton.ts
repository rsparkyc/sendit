/**
 * A small Newton solver for delta-v vectors: 3 unknowns (m/s), 2 or 3 equations. The planner's corrections
 * (planner-core.ts) and "Stop relative to ground" (ground.ts) use it. Pure; planning aid, nothing here is scored.
 */
type V3 = [number, number, number];

export const norm3 = (a: readonly number[]) => Math.hypot(...a);

function solve3(J: number[][], e: number[]): V3 | null {
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(J);
  if (!(Math.abs(d) > 0)) return null;
  return [0, 1, 2].map((c) => det(J.map((row, i) => row.map((v, j) => (j === c ? e[i] : v)))) / d) as V3;
}

/** f, or null when it throws (a trial through the body) or is not finite. */
export function tryF(f: (x: V3) => number[], x: V3): number[] | null {
  try {
    const r = f(x);
    return r.every(Number.isFinite) ? r : null;
  } catch {
    return null;
  }
}

/** Forward-difference Jacobian of f at x (fx = f(x)), step h m/s; null if a trial fails. */
export function jacobian(f: (x: V3) => number[], x: V3, fx: number[], h: number): number[][] | null {
  const J = fx.map(() => [0, 0, 0]);
  for (let i = 0; i < 3; i++) {
    const xi = x.slice() as V3;
    xi[i] += h;
    const fi = tryF(f, xi);
    if (!fi) return null;
    for (let k = 0; k < fx.length; k++) J[k][i] = (fi[k] - fx[k]) / h;
  }
  return J;
}

/**
 * Minimum-norm Gauss-Newton on f(x) = 0 (3 unknowns, 2 or 3 equations), slightly damped (Levenberg) and with
 * each step capped at `cap` m/s, backtracking while |f| does not drop; stops below tol. The damping keeps a
 * nearly singular case (a transfer near 180 degrees, where an out-of-plane miss is expensive to fix early)
 * from taking absurd steps: such a trim fixes what it cheaply can and leaves the rest to the next one.
 */
export function newton3(f: (x: V3) => number[], x0: V3, tol: number, maxIt = 15, h = 0.01, cap = 100): { x: V3; f: number[]; miss: number; iterations: number } | null {
  let x = x0;
  let fx = tryF(f, x);
  if (!fx) return null;
  let it = 0;
  for (; it < maxIt && norm3(fx) > tol; it++) {
    const J = jacobian(f, x, fx, h);
    const dx = J && minNormStep(J, fx);
    if (!dx) break;
    const n = norm3(dx);
    if (n > cap) for (let i = 0; i < 3; i++) dx[i] *= cap / n;
    let a = 1;
    let accepted = false;
    for (let ls = 0; ls < 10; ls++, a /= 2) {
      const xn = [x[0] + a * dx[0], x[1] + a * dx[1], x[2] + a * dx[2]] as V3;
      const fn = tryF(f, xn);
      if (fn && norm3(fn) < norm3(fx)) {
        x = xn;
        fx = fn;
        accepted = true;
        break;
      }
    }
    if (!accepted) break;
  }
  return { x, f: fx, miss: norm3(fx), iterations: it };
}

/** dx = -J^T (J J^T + mu I)^-1 f, mu = 1e-9 of the largest diagonal of J J^T; null if singular. */
export function minNormStep(J: number[][], f: number[]): V3 | null {
  const m = f.length;
  const A = J.map((ri) => J.map((rj) => ri[0] * rj[0] + ri[1] * rj[1] + ri[2] * rj[2]));
  const mu = 1e-9 * Math.max(...A.map((r, i) => r[i]));
  for (let i = 0; i < m; i++) A[i][i] += mu;
  let lam: number[] | null;
  if (m === 3) lam = solve3(A, f.map((v) => -v));
  else {
    const d = A[0][0] * A[1][1] - A[0][1] * A[1][0];
    lam = Math.abs(d) > 0 ? [(-f[0] * A[1][1] + f[1] * A[0][1]) / d, (-f[1] * A[0][0] + f[0] * A[1][0]) / d] : null;
  }
  if (!lam) return null;
  return [0, 1, 2].map((k) => J.reduce((s, row, q) => s + row[k] * lam![q], 0)) as V3;
}

export interface LeastNorm {
  x: number[];
  f: number[];
  /** |f|. */
  miss: number;
  J: number[][];
  iterations: number;
}

/**
 * The smallest x (|x|) with f(x) = 0, for fewer equations than unknowns: Gauss-Newton steps to the least-norm solution of
 * f linearized at x, so that also what the equations leave free (when to arrive) ends where it costs least, not where the
 * search began. A step is taken when |x| plus three times what the miss would take to bring in goes down. `h`: the
 * difference step of each unknown; `cap`: the longest step. Null when f(x0) or its differences fail.
 */
export function leastNorm(f: (x: number[]) => number[], x0: readonly number[], tol: number, h: readonly number[], cap = 300, maxIt = 20): LeastNorm | null {
  const n = x0.length;
  const at = (x: number[]): number[] | null => {
    try {
      const r = f(x);
      return r.every(Number.isFinite) ? r : null;
    } catch {
      return null;
    }
  };
  let x = [...x0];
  let fx = at(x);
  if (!fx) return null;
  for (let it = 0; ; it++) {
    const J: number[][] = fx.map(() => Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
      // (Backwards, where forwards ends in the body.)
      let d = h[i];
      const step = (e: number) => at(x.map((v, k) => (k === i ? v + e : v)));
      const fi = step(d) ?? step((d = -d));
      if (!fi) return null;
      for (let k = 0; k < fx.length; k++) J[k][i] = (fi[k] - fx[k]) / d;
    }
    const pinv = pseudoInverse(J);
    if (!pinv) return null;
    const times = (e: readonly number[]) => pinv.map((row) => row.reduce((s, v, k) => s + v * e[k], 0));
    const here: number[] = fx;
    const goal = times(J.map((row, k) => row.reduce((s, v, i) => s + v * x[i], 0) - here[k]));
    // What brings the miss in, and what then makes x smaller along what the equations leave free.
    const bring = times(here).map((v) => -v);
    const along = goal.map((v, i) => v - x[i] - bring[i]);
    const size = norm3(goal.map((v, i) => v - x[i]));
    const miss = norm3(here);
    if (it >= maxIt || (miss < tol && size < 0.02 + 0.005 * norm3(x))) return { x, f: here, miss, J, iterations: it };
    // (Bringing the miss in may lengthen x by what it takes.)
    const merit = (y: number[], e: readonly number[]) => norm3(y) + 3 * norm3(times(e));
    const m0 = merit(x, here);
    const [p, q] = [bring, along].map((d) => Math.min(1, cap / norm3(d)));
    let next: { x: number[]; f: number[] } | null = null;
    // (The second part bends away first, so it is shortened first.)
    for (const [a, b] of [[1, 1], [1, 0.5], [1, 0.2], [1, 0], [0.5, 0], [0.2, 0], [0.05, 0], [0.01, 0]]) {
      const y = x.map((v, i) => v + a * p * bring[i] + b * q * along[i]);
      const fy = at(y);
      if (fy && merit(y, fy) < m0) { next = { x: y, f: fy }; break; }
    }
    if (!next) return { x, f: here, miss, J, iterations: it };
    x = next.x;
    fx = next.f;
  }
}

/** J^T (J J^T + mu I)^-1 (n x m), mu = 1e-12 of the largest diagonal; null if singular. */
export function pseudoInverse(J: readonly number[][]): number[][] | null {
  const m = J.length;
  const A = J.map((a, i) => [...J.map((b) => a.reduce((s, v, k) => s + v * b[k], 0)), ...J.map((_, k) => (k === i ? 1 : 0))]);
  const mu = 1e-12 * Math.max(...A.map((r, i) => r[i]));
  for (let i = 0; i < m; i++) A[i][i] += mu;
  for (let c = 0; c < m; c++) {
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (!(Math.abs(A[p][c]) > 0)) return null;
    [A[c], A[p]] = [A[p], A[c]];
    A[c] = A[c].map((v) => v / A[c][c]);
    for (let r = 0; r < m; r++) if (r !== c) { const k = A[r][c]; A[r] = A[r].map((v, q) => v - k * A[c][q]); }
  }
  return J[0].map((_, i) => J.map((_r, k) => J.reduce((s, row, q) => s + row[i] * A[q][m + k], 0)));
}
