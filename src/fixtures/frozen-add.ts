/**
 * Adding a new mission's answers to a frozen file (core/fixtures/frozen/engine-full.json, lambda-parity.json,
 * src/fixtures/core-check.json) without touching what is there: scripts/add-frozen.sh. A frozen answer is only
 * worth something if nothing re-records it by accident, so an entry that would change, one that is no longer
 * made, or one more for a mission that already has some, stops the whole addition.
 */
import { canonical } from './canonical';

export type Entries<T> = ReadonlyMap<string, T>;

/** Every entry's name starts with its mission's id: "geo-from-leo.comsat/kourou", "lunar-orbit: rtol", "lunar-orbit initial plan". */
const missionOf = (name: string): string => /^[a-z0-9.-]*/.exec(name)![0];

/** `frozen` followed by the entries of `made` that belong to missions it has none of. Throws, naming every problem, rather than change or drop an entry. */
export function addOnly<T>(file: string, frozen: Entries<T>, made: Entries<T>): Map<string, T> {
  const known = new Set([...frozen.keys()].map(missionOf));
  const problems: string[] = [];
  for (const [name, answer] of frozen) {
    if (!made.has(name)) problems.push(`${name}: frozen, but no longer made`);
    else if (canonical(made.get(name)) !== canonical(answer)) problems.push(`${name}: differs from the frozen answer`);
  }
  const added = [...made].filter(([name]) => !frozen.has(name));
  for (const [name] of added) if (known.has(missionOf(name))) problems.push(`${name}: new, but ${missionOf(name)} already has frozen answers`);
  if (problems.length) {
    throw new Error(`${file}: only answers of new missions can be added, and ${problems.length} would change what is frozen (nothing written):\n  ${problems.slice(0, 20).join('\n  ')}${problems.length > 20 ? `\n  and ${problems.length - 20} more` : ''}`);
  }
  return new Map([...frozen, ...added]);
}
