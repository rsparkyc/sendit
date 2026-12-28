/**
 * The chain the Flyby chain tab opens with: Earth, Venus, Earth, on the first dates from the mission's start on which it can be
 * flown as it stands, with a small launch and Venus passed well above its atmosphere. So the first thing shown is a chain that
 * works, to change from there.
 *
 * Earth and Venus come around to the same places after 8 years less 2.4 days, five times a launch window to Venus. The five here
 * are the cheapest of 2025 to 2031 (from searchChainDates, to whole days). Looked at over all dates there are planet positions for,
 * 1950 to 2100: every one can be flown, for 3.5 to 6 km/s (3.5 to 3.8 up to 2040; test/opening-chain.test.ts).
 */
const DAY = 86400;
const CYCLE = 2919.6;
/** Departure, days after 2000-01-01 00:00, and the two flight times, days. */
const WINDOWS = [[9133, 114, 272], [9706, 123, 267], [10313, 170, 338], [10889, 154, 309], [11456, 156, 291]] as const;
/** 2000-01-01 00:00 in TDB seconds after J2000, about: the dates need no better. */
const DAY0 = -0.5 * DAY;
/** Left to get ready between the mission's start and the departure, days. */
const READY = 5;

export function openingChain(epoch: number): { seq: string[]; times: number[] } {
  const now = (epoch - DAY0) / DAY + READY;
  const next = WINDOWS.map(([d, out, back]) => ({ d: Math.round(d + CYCLE * Math.ceil((now - d) / CYCLE)), out, back }));
  const { d, out, back } = next.reduce((a, b) => (b.d < a.d ? b : a));
  return { seq: ['earth', 'venus', 'earth'], times: [d, d + out, d + out + back].map((t) => DAY0 + t * DAY) };
}
