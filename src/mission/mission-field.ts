/**
 * Reading values out of a mission file (data/missions/<id>.json): quantities with units, dates and ids, with
 * errors that name the file and the field. Used by mission-file.ts (the mission) and mission-solver.ts (how
 * its references are made).
 *
 * EXACT NUMBERS. Resolved values are pinned (scores, core/data/mission-data.json), so a quantity must become
 * the double an author would have typed in SI units: the digits are read as an integer, multiplied by the
 * unit's integer factor (exact below 2^53) and divided once by a power of ten (correctly rounded). "4.1 km"
 * is 4100, not 4.1 * 1000 = 4099.999...
 */
import { J2000_BODIES } from '../physics/solar-system';

export class MissionFileError extends Error {
  constructor(readonly file: string, readonly field: string, problem: string) {
    super(`${file}: ${field ? `${field}: ` : ''}${problem}`);
    this.name = 'MissionFileError';
  }
}

/** SI value of one of each unit. Integers, see EXACT NUMBERS. */
const UNITS = {
  distance: { m: 1, km: 1000 },
  speed: { 'm/s': 1, 'km/s': 1000 },
  // A year is 365.25 days.
  duration: { s: 1, min: 60, h: 3600, day: 86400, days: 86400, year: 31_557_600, years: 31_557_600 },
  mass: { kg: 1, t: 1000 },
  force: { N: 1, kN: 1000 },
  'specific impulse': { s: 1 },
  angle: { deg: 1 },
} as const satisfies Record<string, Record<string, number>>;
export type Dimension = keyof typeof UNITS;

/** TDB seconds from J2000 for UTC milliseconds (TT - UTC = 69.184 s from 2017; TDB - TT < 2 ms ignored). */
const utcMsToTdb = (ms: number) => (ms - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184;

/** TDB seconds from J2000 for a UTC calendar time, from 2017 on. */
export function utcTdb(year: number, month: number, day: number, hour = 0): number {
  return utcMsToTdb(Date.UTC(year, month - 1, day, hour));
}

/** A value in a mission file, with the path to it for error messages. */
export class Field {
  constructor(readonly file: string, readonly path: string, readonly value: unknown) {}

  fail(problem: string): never {
    throw new MissionFileError(this.file, this.path, problem);
  }

  /** Checks that this is an object with every required key and none but the known ones. */
  object(required: readonly string[], optional: readonly string[] = []): this {
    const v = this.value;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) this.fail(`expected an object, got ${show(v)}`);
    const known = [...required, ...optional];
    for (const k of Object.keys(v)) if (!known.includes(k)) this.get(k).fail(`unknown field (known here: ${known.join(', ')})`);
    for (const k of required) if (!this.has(k)) this.get(k).fail('missing');
    return this;
  }

  has(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.value, key);
  }

  get(key: string): Field {
    return new Field(this.file, this.path ? `${this.path}.${key}` : key, (this.value as Record<string, unknown>)[key]);
  }

  list(): Field[] {
    if (!Array.isArray(this.value) || this.value.length === 0) this.fail(`expected a non-empty list, got ${show(this.value)}`);
    return this.value.map((x, i) => new Field(this.file, `${this.path}[${i}]`, x));
  }

  text(): string {
    if (typeof this.value !== 'string' || this.value.trim() === '') this.fail(`expected text, got ${show(this.value)}`);
    return this.value;
  }

  /** A whole number, 1 or more. */
  count(): number {
    if (typeof this.value !== 'number' || !Number.isSafeInteger(this.value) || this.value < 1) this.fail(`expected a whole number of at least 1, got ${show(this.value)}`);
    return this.value;
  }

  /** A plain number above zero (a ratio or a fraction; anything with a unit is a quantity). */
  ratio(): number {
    if (typeof this.value !== 'number' || !Number.isFinite(this.value) || this.value <= 0) this.fail(`expected a number above zero, got ${show(this.value)}`);
    return this.value;
  }

  /** A plain number, zero or more. */
  weight(): number {
    if (typeof this.value !== 'number' || !Number.isFinite(this.value) || this.value < 0) this.fail(`expected a number of at least 0, got ${show(this.value)}`);
    return this.value;
  }

  flag(): boolean {
    if (typeof this.value !== 'boolean') this.fail(`expected true or false, got ${show(this.value)}`);
    return this.value;
  }

  oneOf<T extends string>(what: string, ids: readonly T[]): T {
    if (!ids.includes(this.value as T)) this.fail(`unknown ${what} ${show(this.value)} (known: ${ids.join(', ')})`);
    return this.value as T;
  }

  body(): string {
    return this.oneOf('body', J2000_BODIES.map((b) => b.id));
  }

  /** "<number> <unit>" in SI units (degrees for angles). */
  quantity(dimension: Dimension): number {
    const units: Record<string, number> = UNITS[dimension];
    const expected = `expected a ${dimension} such as "10 ${Object.keys(units).at(-1)}" (units: ${Object.keys(units).join(', ')})`;
    const m = typeof this.value === 'string' ? /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))? (\S+)$/.exec(this.value) : null;
    if (!m) this.fail(`${expected}, got ${show(this.value)}`);
    const [, whole, decimals = '', unit] = m;
    if (!Object.prototype.hasOwnProperty.call(units, unit)) this.fail(`unknown unit "${unit}": ${expected}`);
    const scaled = Number(whole.replaceAll(',', '') + decimals) * units[unit];
    if (!Number.isSafeInteger(scaled) || decimals.length > 15) this.fail(`${show(this.value)} has too many digits`);
    return scaled / 10 ** decimals.length;
  }

  positive(dimension: Dimension): number {
    const v = this.quantity(dimension);
    if (v === 0) this.fail('must be more than zero');
    return v;
  }

  /** A pair [low, high], each read by `read`. */
  range(read: (f: Field) => number): [number, number] {
    const items = this.list();
    if (items.length !== 2) this.fail(`expected [lowest, highest], got ${items.length} value${items.length === 1 ? '' : 's'}`);
    const [lo, hi] = items.map(read);
    if (!(lo < hi)) this.fail(`the first value must be below the second, got ${show(this.value)}`);
    return [lo, hi];
  }

  /** A UTC date, "2028-03-20" or "2027-01-10T12:00Z", as TDB seconds from J2000. */
  date(): number {
    const v = this.value;
    const m = typeof v === 'string' ? /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d)Z)?$/.exec(v) : null;
    if (!m) this.fail(`expected a UTC date such as "2028-03-20" or "2027-01-10T12:00Z", got ${show(v)}`);
    const iso = `${m[1]}T${m[2] ?? '00:00'}:00.000Z`;
    const ms = Date.parse(iso);
    // Some engines roll February 30 over into March.
    if (Number.isNaN(ms) || new Date(ms).toISOString() !== iso) this.fail(`no such date: ${show(v)}`);
    if (ms < Date.UTC(2017, 0, 1)) this.fail(`dates before 2017 are not supported (leap seconds), got ${show(v)}`);
    return utcMsToTdb(ms);
  }
}

export const show = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));
