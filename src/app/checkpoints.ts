/**
 * The checkpoint assets, for the workers that build planet positions in the core. The one from 1950 to 2100 comes with
 * every engine. The one from 2100 to 2500 is three times as large, so an engine is given it the first time something past 2100 is
 * wanted of it (`reach`), and what stays before then never loads it.
 */
import type { CoreEngine } from './core-engine';
import { CHECKPOINT_ASSET_URL, LATER_ASSET_URL, needsLater } from './physics';

const TRIES = 3;
const PAUSE_MS = 1500;

async function load(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`checkpoint asset: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The bytes every engine starts with. */
export const firstCheckpoints = (): Promise<Uint8Array> => load(CHECKPOINT_ASSET_URL);

let later: Promise<Uint8Array> | null = null;

/** A failed load is tried again, here a few times and then the next time something is wanted. */
async function loadLater(): Promise<Uint8Array> {
  for (let i = 1; ; i++) {
    try {
      return await load(LATER_ASSET_URL);
    } catch (e) {
      if (i === TRIES) throw new Error(`the planet positions after 2100 did not load (${e instanceof Error ? e.message : String(e)})`);
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  }
}

/** Before `engine` is asked for chunk k, or anything up to it: its checkpoints. Without them it would integrate there from 2100, chunk after chunk. */
export async function reach(engine: CoreEngine, k: number): Promise<void> {
  if (!needsLater(k) || engine.hasLater) return;
  later ??= loadLater().catch((e: unknown) => {
    later = null;
    throw e;
  });
  const bytes = await later;
  if (!engine.hasLater) engine.addCheckpoints(bytes);
}
