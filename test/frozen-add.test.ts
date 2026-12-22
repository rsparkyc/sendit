/** scripts/add-frozen.sh can only add a new mission's answers (src/fixtures/frozen-add.ts), checked on the committed files. */
import { describe, expect, it } from 'vitest';
import engineFull from '../core/fixtures/frozen/engine-full.json' with { type: 'json' };
import lambdaParity from '../core/fixtures/frozen/lambda-parity.json' with { type: 'json' };
import coreCheck from '../src/fixtures/core-check.json' with { type: 'json' };
import { addOnly } from '../src/fixtures/frozen-add';

const files: [string, Map<string, unknown>, string, string][] = [
  ['engine-full.json', new Map(Object.entries(engineFull)), 'geo-from-leo/kourou perStep 2', 'geo-from-leo.light/kourou perStep 2'],
  ['lambda-parity.json', new Map(lambdaParity.map((x) => [x.name, x])), 'geo-from-leo: rtol', 'geo-from-leo.light: rtol'],
  ['core-check.json', new Map(Object.entries(coreCheck.cases)), 'geo-from-leo initial plan', 'geo-from-leo.light initial plan'],
];

describe.each(files)('%s', (file, frozen, entry, added) => {
  const with_ = (edit: (made: Map<string, unknown>) => void) => {
    const made = new Map(frozen);
    edit(made);
    return () => addOnly(file, frozen, made);
  };

  it('has the entries this test edits', () => {
    expect(frozen.has(entry)).toBe(true);
    expect(frozen.has(added)).toBe(false);
  });

  it('adds a new mission’s entries after the frozen ones, which stay as they are', () => {
    // Made first: where the mission is in the campaign makes no difference.
    const all = addOnly(file, frozen, new Map([[added, 'new'], ...frozen]));
    expect([...all]).toEqual([...frozen, [added, 'new']]);
    expect([...addOnly(file, frozen, new Map(frozen))]).toEqual([...frozen]);
  });

  it('refuses to change an entry, also along with an addition', () => {
    expect(with_((m) => m.set(entry, 'other'))).toThrow(`${entry}: differs from the frozen answer`);
    expect(with_((m) => m.set(entry, 'other').set(added, 'new'))).toThrow(/nothing written/);
  });

  it('refuses to remove one', () => {
    expect(with_((m) => m.delete(entry))).toThrow(`${entry}: frozen, but no longer made`);
  });

  it('refuses one more for a mission that has some already', () => {
    expect(with_((m) => m.set(entry.replace(/[/: ].*/, '/new-site'), 'new'))).toThrow('geo-from-leo/new-site: new, but geo-from-leo already has frozen answers');
  });
});
