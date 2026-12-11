/**
 * Burn (maneuver node) names. Pure.
 *
 * Names are COSMETIC and live outside the MissionPlan: the editor keeps one
 * string per plan burn (same index as plan.burns, '' for unnamed), and a
 * disabled node carries its name on the parked node. Nothing here ever enters
 * the plan, so the plan encoding, the replay, golden digests and leaderboard
 * verification (which all read only the plan) cannot see a name.
 *
 * Names are untrusted text (they come in through share links and storage):
 * they are sanitized here and must only be rendered with textContent.
 */

/** Longest name kept, in UTF-16 code units. */
export const NAME_MAX = 40;

/** Control characters (C0, DEL, C1) and the line / paragraph separators. */
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]', 'g');

/** Clean a name: a string, control characters removed, whitespace collapsed, trimmed, at most NAME_MAX. */
export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let s = raw.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > NAME_MAX) s = s.slice(0, NAME_MAX).trimEnd();
  // Do not leave half a surrogate pair at the cut.
  if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1);
  return s;
}

/** The label a burn is identified by: its name, or the default "Burn N". */
export function burnLabel(names: readonly string[], i: number): string {
  return names[i] || `Burn ${i + 1}`;
}

/** Names fitted to `count` burns (missing ones '', extra ones dropped), sanitized; the same array if nothing changes. */
export function fitNames(names: readonly unknown[] | null | undefined, count: number): readonly string[] {
  const src = Array.isArray(names) ? names : [];
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(sanitizeName(src[i]));
  if (src.length === count && out.every((x, i) => x === src[i])) return src as readonly string[];
  return trimTrailing(out);
}

/** Drop trailing empty names (an all-unnamed plan is []). */
function trimTrailing(a: string[]): string[] {
  let n = a.length;
  while (n > 0 && !a[n - 1]) n--;
  return n === a.length ? a : a.slice(0, n);
}

export function setName(names: readonly string[], i: number, name: string): readonly string[] {
  const a = [...names];
  while (a.length <= i) a.push('');
  a[i] = sanitizeName(name);
  return trimTrailing(a);
}

export function insertName(names: readonly string[], i: number, name = ''): readonly string[] {
  if (i < 0) return names;
  const a = [...names];
  while (a.length < i) a.push('');
  a.splice(i, 0, sanitizeName(name));
  return trimTrailing(a);
}

export function removeName(names: readonly string[], i: number): readonly string[] {
  if (i < 0 || i >= names.length) return names;
  const a = [...names];
  a.splice(i, 1);
  return trimTrailing(a);
}

/** A node moved from index `from` to `to` (a time edit re-sorts the burns): its name moves with it. */
export function moveName(names: readonly string[], from: number, to: number): readonly string[] {
  if (from === to || to < 0) return names;
  const name = names[from] ?? '';
  return insertName(removeName(names, from), to, name);
}

/**
 * Names for a plan replaced wholesale (a planning aid): a burn kept as the same object keeps its name;
 * otherwise, with the same number of burns, names stay by index; anything else is unnamed.
 */
export function remapNames<B>(names: readonly string[], oldBurns: readonly B[], newBurns: readonly B[]): readonly string[] {
  if (!names.some(Boolean)) return names;
  if (oldBurns.length === newBurns.length) return names;
  const out = newBurns.map((b) => {
    const j = oldBurns.indexOf(b);
    return j >= 0 ? names[j] ?? '' : '';
  });
  return trimTrailing(out);
}

// ---------------------------------------------------------------------------
// Share-link encoding: `n=` holds a JSON array of strings (URL-encoded by URLSearchParams).

export function encodeNames(names: readonly string[]): string | null {
  const a = trimTrailing(names.map(sanitizeName));
  return a.length ? JSON.stringify(a) : null;
}

/** Decode `n=`; anything unusable is no names (an old link without `n=` is the common case). */
export function decodeNames(text: string | null): string[] {
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return [];
    return trimTrailing(v.slice(0, 1000).map(sanitizeName));
  } catch {
    return [];
  }
}
