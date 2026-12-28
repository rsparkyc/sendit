/** Going to another frame of the map without losing the side of the body in view. Pure. */

/** From the noon side of the body, in the frame turning with the Sun: no farther from above noon than this, rad. */
const DAYLIGHT = (65 * Math.PI) / 180;

/**
 * The camera's angles in a frame with the axes `to` that look from where the camera is now, `d` from what it looks at in
 * a frame with the axes `from` (rows, ICRF). `day`: x points at the Sun there; a view of the night side is brought round
 * to where there is light, the short way.
 */
export function sameView(d: ArrayLike<number>, from: ArrayLike<number>, to: ArrayLike<number>, day: boolean): { azimuth: number; elevation: number } {
  const icrf = [0, 1, 2].map((k) => from[k] * d[0] + from[3 + k] * d[1] + from[6 + k] * d[2]);
  const q = [0, 1, 2].map((k) => to[3 * k] * icrf[0] + to[3 * k + 1] * icrf[1] + to[3 * k + 2] * icrf[2]);
  const azimuth = Math.atan2(q[1], q[0]), elevation = Math.asin(Math.max(-1, Math.min(1, q[2] / Math.hypot(q[0], q[1], q[2]))));
  return { azimuth: day ? Math.max(-DAYLIGHT, Math.min(DAYLIGHT, azimuth)) : azimuth, elevation: Math.max(-1.55, Math.min(1.55, elevation)) };
}
