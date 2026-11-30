/**
 * The real ephemeris for tests: Chebyshev evaluation (src/physics/chebyshev-ephemeris.ts)
 * over chunks the Rust core builds from the shipped checkpoint asset. Null without a
 * core module (src/app/core-test-module.ts): tests that need it skip.
 */
import { loadTestCore } from '../../src/app/core-test-module';
import { sourcedEphemeris } from '../../src/app/physics';
import type { ChebyshevEphemeris } from '../../src/physics/chebyshev-ephemeris';
import { corePropagator } from '../../src/app/core-propagate';
import { setPropagator } from '../../src/planning/propagator';

const engine = await loadTestCore();

/** The core engine itself (null without a module). */
export const coreEngine = engine;

export const realEphemeris: ChebyshevEphemeris | null = engine
  ? sourcedEphemeris((k) => {
      engine.ensureChunk(k);
      const c = engine.chunk(k);
      if (!c) throw new Error(`the core built no chunk ${k}`);
      return c;
    })
  : null;

/** Install the core's propagator for the planning code (planning/propagator.ts), as the planner worker does. */
export function installCorePropagator(): void {
  if (engine) setPropagator(corePropagator(engine, { core: 0 }));
}
