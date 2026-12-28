import { nextDate } from './flyby-view';
import { memberOf } from './planning-layer';
import { systemView, type SystemView } from './system-view';

/**
 * The chain the Flyby chain tab opens with: Earth, Venus, Earth, on the first dates from the mission's start on which it can be
 * flown as it stands, with a small launch and Venus passed well above its atmosphere. So the first thing shown is a chain that
 * works, to change from there.
 *
 * Earth and Venus come around to the same places after 8 years less 2.4 days, five times a launch window to Venus. The five here
 * are the cheapest of 2025 to 2031 (from searchChainDates, to whole days). Looked at over all dates there are planet positions for,
 * 1950 to 2100: every one can be flown, for 3.5 to 6 km/s (3.5 to 3.8 up to 2040; test/opening-chain.test.ts).
 *
 * In a system without such an Earth and Venus: from the member that turns a ship most to its neighbor and back, on guessed dates.
 */
const DAY = 86400;
const CYCLE = 2919.6;
/** Departure, days after 2000-01-01 00:00, and the two flight times, days. */
const WINDOWS = [[9133, 114, 272], [9706, 123, 267], [10313, 170, 338], [10889, 154, 309], [11456, 156, 291]] as const;
/** 2000-01-01 00:00 in TDB seconds after J2000, about: the dates need no better. */
const DAY0 = -0.5 * DAY;
/** Left to get ready between the mission's start and the departure, days. */
const READY = 5;

/** Turns of the Earth and of Venus in a cycle. */
const TURNS = [['earth', 8], ['venus', 13]] as const;

export function openingChain(epoch: number, view: SystemView = systemView()): { seq: string[]; times: number[] } {
  const { system, tick } = view;
  if (!TURNS.every(([id, n]) => Math.abs((CYCLE * DAY) / (memberOf(system, id)?.period ?? 0) - n) < 0.02)) return guessed(epoch, view, tick);
  const now = (epoch - DAY0) / DAY + READY;
  const next = WINDOWS.map(([d, out, back]) => ({ d: Math.round(d + CYCLE * Math.ceil((now - d) / CYCLE)), out, back }));
  const { d, out, back } = next.reduce((a, b) => (b.d < a.d ? b : a));
  return { seq: ['earth', 'venus', 'earth'], times: [d, d + out, d + out + back].map((t) => DAY0 + t * DAY) };
}

function guessed(epoch: number, { system, picks, mu }: SystemView, tick: number): { seq: string[]; times: number[] } {
  const usable = system.members.filter((m) => m.useful && m.flat);
  const all = usable.length ? usable : system.members;
  if (!all.length) throw new Error(`nothing goes around ${system.center.name}`);
  const first = all.reduce((a, b) => (b.turn > a.turn ? b : a));
  const at = all.indexOf(first);
  const next = all[at - 1] ?? all[at + 1] ?? first;
  const pick = (id: string) => picks.find((p) => p.id === id)!;
  const seq = [first.id, next.id, first.id];
  const times = [(Math.ceil(epoch / tick) + READY) * tick];
  for (let i = 1; i < 3; i++) times.push(nextDate(times[i - 1], pick(seq[i - 1]), pick(seq[i]), mu, tick));
  return { seq, times };
}
