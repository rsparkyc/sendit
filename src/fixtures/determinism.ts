/**
 * Canonical determinism scenario: Earth fixed at the origin, a 7000 km x ~13 700 km
 * orbit (e ~ 0.32, i ~ 8 deg) from periapsis [7e6, 0, 0, 0, 8600, 1200, 1500], a
 * 400 s, 2 kN, Isp 315 s burn in the orbital frame (direction [1, 0.25, -0.5]) at
 * t = 20 000 s, rtol 1e-12, dry mass 1000 kg, flown to t = 50 000 s. The Rust core
 * runs it (core/src/parity.rs determinism_scenario, wasm `determinism`): the check
 * page in every browser and test/determinism.test.ts in Node compare the final
 * state bit for bit with EXPECTED_HEX, recorded on V8 with the retired TypeScript
 * integrator, so any engine whose physics drifts by one ulp is caught.
 *
 * EXPECTED_HEX lives in test/fixtures/golden.json ("determinism"), shared with the
 * Rust core. Never re-record it to make a test pass.
 */
import GOLDEN from '../../test/fixtures/golden.json';

/** Big-endian hex of the IEEE-754 bytes of each component. */
export function toHex(values: ArrayLike<number>): string[] {
  const view = new DataView(new ArrayBuffer(8));
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) {
    view.setFloat64(0, values[i]);
    let s = '';
    for (let b = 0; b < 8; b++) s += view.getUint8(b).toString(16).padStart(2, '0');
    out.push(s);
  }
  return out;
}

/** Final [x, y, z, vx, vy, vz, mass] at t1, recorded on V8 (Node, vitest). */
export const EXPECTED_HEX: readonly string[] = GOLDEN.determinism;
