/**
 * Variants of a mission: the `variants` list of a mission file (data/missions/<id>.json), turned into one raw
 * mission each before anything is resolved or checked (mission-file.ts does that, so a variant is held to every
 * rule a mission is). The rules are described in docs/mission-format.md.
 *
 * One variant is the default: the mission as the file gives it, under the file's id and version. Its entry only
 * names it, so adding variants to a mission cannot change the mission. Every other variant has the id
 * `<mission>.<variant>`, its own version, and the file's fields except where its entry says otherwise.
 */
import { Field, show } from './mission-field';

/** One mission of a file: the file itself, or one of its variants. */
export interface RawVariant {
  /** Where it comes from, for error messages: "geo-from-leo.json", or "geo-from-leo.json, variant comsat". */
  readonly source: string;
  /** What follows the dot in its id; null for the default variant, and for a mission without variants. */
  readonly variant: string | null;
  /** The variant's own title; null for a mission without variants. */
  readonly title: string | null;
  /** The mission's fields with the variant's in place; still to be checked. */
  readonly raw: unknown;
}

/** An id without a dot: a mission's, or a variant's within its mission. */
export const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const MAX_ID_LENGTH = 64;

/** Sections a variant changes one field at a time. Any other field is replaced whole. */
const SECTIONS: readonly string[] = ['launch', 'limits', 'briefingDistances', 'solver'];
/** Fields that say where a mission is listed and how it opens: the same for all its variants. */
const MISSION_ONLY: readonly string[] = ['order', 'chapter', 'view', 'variants'];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The missions a file defines, in the file's order. */
export function expandVariants(file: string, raw: unknown): RawVariant[] {
  if (!isObject(raw) || !Object.hasOwn(raw, 'variants')) return [{ source: file, variant: null, title: null, raw }];
  const { variants: _, ...mission } = raw;
  void _;
  const list = new Field(file, '', raw).get('variants');
  const titles = new Set<string>();
  const ids = new Set<string>();
  let defaults = 0;
  const out = list.list().map((entry: Field): RawVariant => {
    const fields = entry.value;
    if (!isObject(fields)) entry.fail(`expected an object, got ${show(fields)}`);
    const isDefault = entry.has('default') && entry.get('default').flag();
    let variant: string | null = null;
    let at = entry;
    if (isDefault) defaults++;
    else {
      if (!entry.has('id')) entry.get('id').fail('missing (or "default": true for the mission as the file gives it)');
      variant = entry.get('id').text();
      const length = `${String(mission.id)}.${variant}`.length;
      if (!ID.test(variant) || length > MAX_ID_LENGTH) entry.get('id').fail(`expected lower-case letters, digits and single hyphens, at most ${MAX_ID_LENGTH} with the mission's id and a dot, got "${variant}"`);
      if (ids.has(variant)) entry.get('id').fail(`duplicate variant id "${variant}"`);
      ids.add(variant);
      at = new Field(`${file}, variant ${variant}`, '', fields);
    }
    if (!at.has('title')) at.get('title').fail('missing');
    const title = at.get('title').text();
    if (titles.has(title)) at.get('title').fail(`another variant is also called "${title}"`);
    titles.add(title);
    if (isDefault) {
      for (const k of Object.keys(fields)) if (!['default', 'title', 'notes'].includes(k)) entry.get(k).fail('the default variant is the mission as the file gives it, so it takes only a title and notes');
      if (entry.has('notes')) entry.get('notes').text();
      return { source: file, variant: null, title, raw: mission };
    }
    return { source: at.file, variant, title, raw: merge(mission, at) };
  });
  if (defaults !== 1) list.fail(`expected exactly one variant with "default": true, got ${defaults}`);
  return out;
}

/** The mission with a variant's fields in place of its own. Fields keep the mission's order; null leaves one out. */
function merge(mission: Json, entry: Field): Json {
  for (const k of MISSION_ONLY) if (entry.has(k)) entry.get(k).fail('belongs to the mission: a variant cannot change it');
  if (!entry.has('version')) entry.get('version').fail('missing (a variant has a version of its own)');
  const { id: _id, title: _title, default: _default, ...changes } = entry.value as Json;
  void [_id, _title, _default];
  return put(mission, new Field(entry.file, '', changes), (k, f) => {
    const own = mission[k];
    // Another strategy has other parameters: a solver that names one is complete.
    if (!SECTIONS.includes(k) || !isObject(f.value) || !isObject(own) || (k === 'solver' && f.has('strategy'))) return f.value;
    return put(own, f, (_k, x) => x.value);
  });
}

/** `into` with each field of `changes` set to what `value` makes of it, or removed where it is null. */
function put(into: Json, changes: Field, value: (key: string, f: Field) => unknown): Json {
  const out = { ...into };
  for (const k of Object.keys(changes.value as Json)) {
    const f = changes.get(k);
    if (f.value !== null) out[k] = value(k, f);
    else if (Object.hasOwn(into, k)) delete out[k];
    else f.fail('nothing to leave out: the mission does not have it');
  }
  return out;
}
