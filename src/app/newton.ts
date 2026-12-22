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
