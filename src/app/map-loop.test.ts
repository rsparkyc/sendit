import { describe, expect, it } from 'vitest';
import { ANIMATION_MS, AWAY_AFTER_MS, MapLoop, MapRest, NEXT_FRAME, NOTHING_DUE, REST_AFTER_MS, REST_EASE_MS, REST_POLL_MS, WAKE_EASE_MS, type LoopHost } from './map-loop';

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
function fake(FRAME = 1000 / 60, atOnce = false) {
  let now = 0, id = 0, hidden = false, focused = true;
  let frames: ((t: number) => void)[] = [], given = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const host: LoopHost = {
    now: () => now,
    frame: (f) => { frames.push(f); },
    later: (f, ms) => { timers.set(++id, { at: now + ms, f }); return id; },
    cancel: (t) => { timers.delete(t as number); },
    hidden: () => hidden,
    focused: () => focused,
  };
  return {
    host,
    hide: (x: boolean) => { hidden = x; },
    focus: (x: boolean) => { focused = x; },
    /** Animation frames given so far. */
    given: () => given,
    waiting: () => ({ frames: frames.length, timers: timers.size }),
    pass(ms: number) {
      for (const end = now + ms; now < end;) {
        now += FRAME;
        if (!hidden) {
          const f = frames;
          frames = [];
          given += f.length;
          for (const g of f) g(now);
        }
        // (Timers between this animation frame and the next.)
        const frame = now;
        for (const [k, t] of [...timers].sort((a, c) => a[1].at - c[1].at)) if (t.at < frame + FRAME) { timers.delete(k); now = Math.max(frame, t.at); t.f(); }
        // (Chrome after a pause: the frame comes at once, with the time of the last refresh.)
        if (atOnce && now > frame && !hidden) {
          const f = frames;
          frames = [];
          given += f.length;
          for (const g of f) g(frame);
        }
        now = frame;
      }
    },
  };
}

describe('MapLoop', () => {
  const setup = (frame?: number, atOnce?: boolean) => {
    const b = fake(frame, atOnce), turns: boolean[] = [], at: number[] = [];
    let next = (_: number): number => NOTHING_DUE, during = (): void => {};
    const loop = new MapLoop(b.host);
    return { b, turns, at, loop, next: (f: typeof next) => { next = f; }, during: (f: () => void) => { during = f; }, start: () => loop.start((now, steady) => { turns.push(steady); at.push(now); during(); return next(now); }) };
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
    b.pass(2 * FRAME);
    expect(turns).toEqual([false, true]);
    b.pass(REST_AFTER_MS / 2);
    expect(turns.slice(1).every((steady) => steady), 'the animations\' pace is no break').toBe(true);
  });

  it.each([[60, false], [60, true], [120, false], [120, true]])('awake but still, it asks for an animation frame only when the animations are due one: evenly, at %i Hz (frames at once after a pause: %s)', (hz, atOnce) => {
    const { b, at, loop, next, during, start } = setup(1000 / hz, atOnce);
    const clock: number[] = [];
    during(() => clock.push(b.host.now()));
    let drawn = -Infinity;
    next((now) => { if (now - drawn > ANIMATION_MS - 5) drawn = now; return drawn + ANIMATION_MS; }); // as the glow does
    start();
    b.pass(5000);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    for (const g of gaps) expect(g).toBeCloseTo(ANIMATION_MS, 6);
    for (let i = 3; i < clock.length; i++) expect(Math.abs(clock[i] - clock[i - 1] - ANIMATION_MS), 'by the clock too').toBeLessThan(1);
    expect(b.given(), 'of 120 or 60 a second').toBeLessThanOrEqual((atOnce ? 2 : 1) * at.length + 2);
    // Use gets the very next frame.
    at.length = 0;
    loop.wake();
    b.pass(1000 / hz);
    expect(at.length).toBe(1);
  });

  it('what changes gets every animation frame', () => {
    const { b, turns, next, start } = setup(1000 / 120);
    next(() => NEXT_FRAME);
    start();
    b.pass(1000);
    expect(turns.length).toBeGreaterThanOrEqual(119);
  });

  it('a turn in between (the pointer moved) does not put off the animations\' next frame', () => {
    const { b, at, loop, next, start } = setup(1000 / 120);
    let drawn = -Infinity;
    const draws: number[] = [];
    next((now) => { if (now - drawn > ANIMATION_MS - 5) draws.push(drawn = now); return drawn + ANIMATION_MS; });
    start();
    for (let i = 0; i < 100; i++) { b.pass(23); loop.wake(); }
    expect(at.length).toBeGreaterThan(draws.length);
    for (let i = 1; i < draws.length; i++) expect(draws[i] - draws[i - 1]).toBeCloseTo(ANIMATION_MS, 6);
  });

  it('a look at rest that finds a change goes on with animation frames', () => {
    const { b, loop, during, next, start } = setup();
    next((now) => (loop.rest.atRest(now) ? NOTHING_DUE : NEXT_FRAME));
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
    const { b, next, start } = setup();
    start();
    next(() => NEXT_FRAME);
    b.pass(2 * REST);
    expect(b.waiting()).toEqual({ frames: 1, timers: 0 });
    next((now) => now + ANIMATION_MS); // the animations' last, at their pace
    b.pass(1000);
    expect(b.waiting().frames + b.waiting().timers).toBe(1);
    next(() => NOTHING_DUE);
    b.pass(3 * FRAME);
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

  describe('in a window without the focus', () => {
    const HZ = 120, F = 1000 / HZ;
    /** Turns in `ms`. */
    const count = (s: ReturnType<typeof setup>, ms: number) => { s.turns.length = 0; s.b.pass(ms); return s.turns.length; };

    it('the animations stop at once, and go on from there when it has the focus again', () => {
      const s = setup(F);
      s.start();
      s.b.pass(1000);
      s.b.focus(false);
      s.b.pass(REST_EASE_MS + AWAY_AFTER_MS);
      expect(s.loop.rest.level).toBe(0);
      expect(s.loop.rest.atRest(s.b.host.now())).toBe(true);
      expect(s.b.waiting()).toEqual({ frames: 0, timers: 1 });
      const at = s.loop.rest.seconds;
      s.b.pass(60_000);
      expect(s.loop.rest.seconds).toBe(at);
      s.b.focus(true);
      s.loop.use();
      s.b.pass(F);
      expect(s.loop.rest.seconds).toBe(at);
      s.b.pass(1000);
      expect(s.loop.rest.level).toBe(1);
      expect(s.loop.rest.seconds - at).toBeLessThan(1.05);
    });

    it('a change is drawn without starting them, and it is at rest soon after', () => {
      const s = setup(F);
      s.start();
      s.b.focus(false);
      s.b.pass(REST);
      const at = s.loop.rest.seconds;
      s.turns.length = 0;
      s.loop.wake();
      s.b.pass(ANIMATION_MS + 2 * F);
      expect(s.turns.length).toBeGreaterThan(0);
      s.b.pass(AWAY_AFTER_MS + 100);
      expect(s.loop.rest.seconds).toBe(at);
      expect(s.loop.rest.atRest(s.b.host.now())).toBe(true);
    });

    it('a running clock has 30 even frames a second, with all of the time in them', () => {
      const s = setup(F);
      // As in main.ts: the clock moves with the time between turns, and the store it is in wakes the loop.
      let last = 0, clock = 0;
      s.next((now) => { clock += now - last; last = now; s.loop.wake(); return NEXT_FRAME; });
      s.start();
      expect(count(s, 1000)).toBeGreaterThan(HZ - 3);
      s.b.focus(false);
      s.b.pass(100);
      const from = [clock, s.b.host.now()];
      s.at.length = 0;
      expect(Math.abs(count(s, 2000) - 60)).toBeLessThanOrEqual(1);
      for (let i = 1; i < s.at.length; i++) expect(s.at[i] - s.at[i - 1]).toBeCloseTo(ANIMATION_MS, 6);
      expect(s.turns.every((steady) => steady)).toBe(true);
      expect(Math.abs(clock - from[0] - (s.b.host.now() - from[1]))).toBeLessThan(ANIMATION_MS + 1);
    });

    it('input has every frame while it lasts', () => {
      const s = setup(F);
      s.next(() => NEXT_FRAME);
      s.start();
      s.b.focus(false);
      s.b.pass(AWAY_AFTER_MS);
      s.loop.use();
      expect(count(s, AWAY_AFTER_MS - 50)).toBeGreaterThan(0.9 * HZ);
      s.b.pass(100);
      expect(count(s, 1000)).toBeLessThanOrEqual(31);
    });

    it('with the setting off it is like any other', () => {
      const s = setup(F);
      s.loop.savePower = false;
      s.start();
      s.b.focus(false);
      s.b.pass(REST_AFTER_MS - 100);
      expect(s.loop.rest.level).toBe(1);
      s.loop.savePower = true;
      s.b.pass(REST_EASE_MS + AWAY_AFTER_MS);
      expect(s.loop.rest.level).toBe(0);
    });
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
