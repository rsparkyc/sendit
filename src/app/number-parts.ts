/**
 * A number as the number field (number-field.ts) shows it: where each digit stands in its text, what a step of one of
 * them makes of the number, and what a typed one is. Pure: no DOM.
 *
 * A step moves the number itself, never the text: digits too fine to be shown stay as they were.
 */
import { parseDecimal } from './decimal';
import type { ShownPart } from './time-parts';

/** A digit, by its power of ten: '2' the hundreds, '0' the ones, '-1' the tenths. */
export type Place = `${number}`;
/** Digits after the point: always shown, and shown at most. */
export type Digits = readonly [number, number];

/** Not a number: empty. */
export function showNumber(v: number, [least, most]: Digits): { text: string; parts: ShownPart<Place>[] } {
  if (!Number.isFinite(v)) return { text: '', parts: [] };
  let text = v.toFixed(most);
  for (let spare = most - least; spare > 0 && text.endsWith('0'); spare--) text = text.slice(0, -1);
  text = text.replace(/\.$/, '');
  if (Number(text) === 0) text = text.replace('-', '');
  const point = text.includes('.') ? text.indexOf('.') : text.length;
  const parts: ShownPart<Place>[] = [];
  for (let i = 0; i < text.length; i++) if (/\d/.test(text[i])) parts.push({ part: `${i < point ? point - i - 1 : point - i}`, from: i, to: i + 1 });
  return { text, parts };
}

/** The nearest digit shown to the left (-1) or right of a place, whether that one is shown or not; at the end, the last one that way. */
export function digitBeside(parts: readonly ShownPart<Place>[], place: Place, way: -1 | 1): Place {
  const that = way < 0 ? parts.filter((p) => Number(p.part) > Number(place)).at(-1) : parts.find((p) => Number(p.part) < Number(place));
  return (that ?? parts[way < 0 ? 0 : parts.length - 1]).part;
}

/** v with `n` more of one digit, without the noise that adding floats leaves (0.1 + 0.2). */
export function stepNumber(v: number, place: Place, n: number): number {
  const by = n * Number(`1e${place}`), to = v + by;
  // (To the 15 digits a float holds for sure, counted from the largest of the three.)
  const top = Math.floor(Math.log10(Math.max(Math.abs(v), Math.abs(by), Math.abs(to), Number.MIN_VALUE)));
  return Number(to.toFixed(Math.max(0, Math.min(100, 14 - top)))) + 0;
}

/** An angle stepped past the end of the circle comes in again at the other: [0, 360). */
export const wrapDegrees = (v: number): number => (v >= 0 && v < 360 ? v : stepNumber(v, '0', -360 * Math.floor(v / 360)));

/** A typed number, with or without its unit, or null when it is none. `grouped`: its commas can be between thousands. */
export function readNumber(text: string, unit: string, grouped = false): number | null {
  let s = text.trim().replace(/^−/, '-');
  for (const u of unit === '°' ? ['°', 'degrees', 'deg'] : [unit]) {
    if (u && s.toLowerCase().endsWith(u.toLowerCase())) {
      s = s.slice(0, -u.length).trim();
      break;
    }
  }
  if (grouped && /^[-+]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replaceAll(',', '');
  const v = s === '' ? NaN : parseDecimal(s);
  return Number.isFinite(v) ? v : null;
}

/** "90°", "185 km", "3". */
export const withUnit = (text: string, unit: string): string => (unit === '°' || !unit ? text + unit : `${text} ${unit}`);
