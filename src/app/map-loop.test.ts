import { describe, expect, it } from 'vitest';
import { MapLoop, MapRest, REST_AFTER_MS, REST_EASE_MS, REST_POLL_MS, WAKE_EASE_MS, type LoopHost } from './map-loop';

const FRAME = 1000 / 60;

describe('MapRest', () => {
  /** Step on from `from` to `to` at 60 fps; the clock's largest step, s. */
  const run = (r: MapRest, from: number, to: number): number => {
    let most = 0;
    for (let t = from; t <= to; t += FRAME) {
      const was = r.seconds;
      r.step(t);
      expect(r.seconds).toBeGreaterThanOrEqual(was);
      most = Math.max(most, r.seconds - was);
    }
    return most;
  };

  it('runs at full strength until some time after the last sign of use, then stops gently', () => {
    const r = new MapRest(0);
    run(r, 0, REST_AFTER_MS - FRAME);
    expect(r.level).toBe(1);
    expect(r.seconds).toBeCloseTo(REST_AFTER_MS / 1000, 1);
    run(r, REST_AFTER_MS, REST_AFTER_MS + REST_EASE_MS / 2);
    expect(r.level).toBeGreaterThan(0.3);
    expect(r.level).toBeLessThan(0.7);
    expect(r.atRest(REST_AFTER_MS + REST_EASE_MS / 2)).toBe(false);
    const end = REST_AFTER_MS + REST_EASE_MS + 100;
    run(r, REST_AFTER_MS + REST_EASE_MS / 2, end);
    expect(r.level).toBe(0);
    expect(r.atRest(end)).toBe(true);
  });

  it('a sign of use keeps it going, and brings it back from where its clock stopped', () => {
    const r = new MapRest(0);
    run(r, 0, 5000);
    r.stir(5000);
    run(r, 5000, 5000 + REST_AFTER_MS - 100);
    expect(r.level).toBe(1);
    run(r, 4900 + REST_AFTER_MS, 30_000);
    const stopped = r.seconds;
    r.stir(3_600_000); // an hour later
    expect(r.atRest(3_600_000)).toBe(false);
    r.step(3_600_000, false);
    expect(r.seconds).toBe(stopped);
    expect(run(r, 3_600_000, 3_600_000 + WAKE_EASE_MS + 100)).toBeLessThanOrEqual(FRAME / 1000 + 1e-9);
    expect(r.level).toBe(1);
    expect(r.seconds - stopped).toBeLessThan((WAKE_EASE_MS + 100) / 1000);
  });
});

/** A browser whose time is moved by hand. */
function fake() {
  let now = 0, id = 0, hidden = false;
  let frames: ((t: number) => void)[] = [];
  const timers = new Map<number, { at: number; f: () => void }>();
  const host: LoopHost = {
    now: () => now,
    frame: (f) => { frames.push(f); },
    later: (f, ms) => { timers.set(++id, { at: now + ms, f }); return id; },
    cancel: (t) => { timers.delete(t as number); },
    hidden: () => hidden,
  };
  return {
    host,
    hide: (x: boolean) => { hidden = x; },
    waiting: () => ({ frames: frames.length, timers: timers.size }),
    pass(ms: number) {
      for (const end = now + ms; now < end;) {
        now += FRAME;
        if (!hidden) {
          const f = frames;
          frames = [];
          for (const g of f) g(now);
        }
        for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); t.f(); }
      }
    },
  };
}

describe('MapLoop', () => {
  const setup = () => {
    const b = fake(), turns: boolean[] = [];
    let more = false, during = (): void => {};
    const loop = new MapLoop(b.host);
    return { b, turns, loop, more: (x: boolean) => { more = x; }, during: (f: () => void) => { during = f; }, start: () => loop.start((_, steady) => { turns.push(steady); during(); return more; }) };
  };
  const REST = REST_AFTER_MS + REST_EASE_MS + 500;

  it('asks for no animation frames at rest, only looks now and then', () => {
    const { b, turns, start } = setup();
    start();
    b.pass(REST);
    expect(b.waiting()).toEqual({ frames: 0, timers: 1 });
    turns.length = 0;
    b.pass(10_000);
    expect(b.waiting().frames).toBe(0);
    expect(turns.length).toBeGreaterThan(30);
    expect(turns.length).toBeLessThanOrEqual(10_000 / REST_POLL_MS);
    expect(turns.every((steady) => !steady), 'no look counts as a frame').toBe(true);
  });

  it('is woken on the next animation frame, once however often it is asked', () => {
    const { b, turns, loop, start } = setup();
    start();
    b.pass(REST);
    turns.length = 0;
    for (let i = 0; i < 5; i++) loop.wake();
    expect(b.waiting()).toEqual({ frames: 1, timers: 0 });
    b.pass(FRAME);
    expect(turns).toEqual([false]);
    b.pass(FRAME);
    expect(turns).toEqual([false, true]);
    b.pass(REST_AFTER_MS / 2);
    expect(b.waiting().frames).toBe(1);
  });

  it('a look at rest that finds a change goes on with animation frames', () => {
    const { b, loop, during, start } = setup();
    start();
    b.pass(REST);
    during(() => { during(() => {}); loop.rest.stir(b.host.now()); });
    b.pass(REST_POLL_MS + FRAME);
    expect(b.waiting()).toEqual({ frames: 1, timers: 0 });
    // And one that wakes the loop itself (the store was set) asks for one frame, not two.
    b.pass(REST);
    during(() => { during(() => {}); loop.wake(); });
    b.pass(REST_POLL_MS + FRAME);
    expect(b.waiting()).toEqual({ frames: 1, timers: 0 });
  });

  it('goes on while something has frames left to draw', () => {
    const { b, more, start } = setup();
    start();
    more(true);
    b.pass(2 * REST);
    expect(b.waiting()).toEqual({ frames: 1, timers: 0 });
    more(false);
    b.pass(2 * FRAME);
    expect(b.waiting()).toEqual({ frames: 0, timers: 1 });
  });

  it('a hidden page does nothing until it is woken', () => {
    const { b, turns, loop, start } = setup();
    start();
    b.pass(REST);
    b.hide(true);
    turns.length = 0;
    b.pass(60_000);
    expect(turns).toEqual([]);
    expect(b.waiting()).toEqual({ frames: 0, timers: 0 });
    b.hide(false);
    loop.wake();
    b.pass(FRAME);
    expect(turns).toEqual([false]);
  });

  it('a wake before the start is no turn of the loop', () => {
    const { b, turns, loop, start } = setup();
    loop.wake();
    expect(b.waiting()).toEqual({ frames: 0, timers: 0 });
    start();
    b.pass(FRAME);
    expect(turns.length).toBe(1);
  });
});
