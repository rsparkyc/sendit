import { describe, expect, it } from 'vitest';
import { legChoices } from './leg-choice';

const [M, V, E, J] = [{ id: 'mercury', a: 0.39, w: 9e3 }, { id: 'venus', a: 0.72, w: 5e3 }, { id: 'earth', a: 1, w: 4e3 }, { id: 'jupiter', a: 5.2, w: 6e3 }];
const name = (id: string) => ({ name: id[0].toUpperCase() + id.slice(1), a: { mercury: 0.39, venus: 0.72, earth: 1, mars: 1.52, jupiter: 5.2 }[id]! });
/** The chain with a choice made, and the leg that is. */
const made = (seq: string[], c: ReturnType<typeof legChoices>[number]) => {
  const all = [...seq.slice(0, c.keep), ...c.add, ...seq.slice(c.rest)];
  expect([all[c.leg], all[c.leg + 1]]).toEqual([c.from, c.to]);
  return all.join(' ');
};

describe('an orbit chosen on the map as a leg', () => {
  it('between two planets that are neighbors in the chain: that leg, with the v∞ of each', () => {
    const c = legChoices(['earth', 'venus', 'mercury'], 1, [M, V], ['mercury', 'venus'], name)[0];
    expect(c).toMatchObject({ from: 'venus', to: 'mercury', out: 5e3, in: 9e3, leg: 1, add: [], text: 'Venus to Mercury: leg 2' });
  });

  it('from the stop looked at to a planet not next: a new stop, with what follows or as the last', () => {
    const seq = ['earth', 'venus', 'earth'];
    const all = legChoices(seq, 1, [M, V], ['mercury', 'venus'], name);
    expect(all.slice(0, 2).map((c) => made(seq, c))).toEqual(['earth venus mercury earth', 'earth venus mercury']);
    expect(all[0].text).toBe('Venus to Mercury: Mercury as stop 3, then Earth');
    expect(all[1].text).toBe('Venus to Mercury: Mercury as stop 3, the last');
  });

  it('to the stop that comes next, from a planet between: only that one is new', () => {
    const seq = ['earth', 'mercury'];
    expect(made(seq, legChoices(seq, 0, [M, V], ['mercury', 'venus'], name)[0])).toBe('earth venus mercury');
  });

  it('that touches no stop of the chain: both are new', () => {
    const seq = ['earth', 'mars'];
    const c = legChoices(seq, 0, [M, V], ['mercury', 'venus'], name)[0];
    expect(made(seq, c)).toBe('earth venus mercury mars');
  });

  it('every choice puts its leg where it says, for any orbit, chain and stop; none for an orbit that meets one planet', () => {
    for (const seq of [['earth', 'venus'], ['earth', 'venus', 'earth', 'jupiter'], ['mercury', 'venus', 'venus', 'earth']]) {
      for (let stop = 0; stop < seq.length - 1; stop++) {
        const all = legChoices(seq, stop, [M, V, E, J], null, name);
        expect(all.length).toBeGreaterThan(3);
        for (const c of all) made(seq, c);
        expect(new Set(all.map((c) => c.text)).size).toBe(all.length);
      }
    }
    expect(legChoices(['earth', 'venus'], 0, [V], null, name)).toEqual([]);
  });
});
