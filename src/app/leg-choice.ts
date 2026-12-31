/**
 * An orbit picked on the Tisserand Graph as a leg of the chain: which of the planets it meets to fly between, and where in the chain
 * that leg goes. Pure; pass-map.ts offers the choices and chain-editor.ts makes the one taken.
 */

/** v∞ at a planet (or moon) the orbit meets, m/s; `a`: its distance from the central body, m. */
interface Met { id: string; a: number; w: number }

/** A leg from one planet to another with the v∞ to aim for at each, and the chain with it: the first `keep` stops, `add`, and the stops from `rest` on. */
export interface LegChoice {
  from: string;
  to: string;
  out: number;
  in: number;
  keep: number;
  add: string[];
  rest: number;
  /** Where the leg is in the new chain, 0-based. */
  leg: number;
  /** In words: "Venus to Mercury: leg 2", or what is added and what follows. */
  text: string;
}

const MOST = 8;

/**
 * The ways to use an orbit in the chain `seq`, looking on from stop `stop` (0-based), the likeliest first. `ids`: only
 * between these two (where their lines were seen to cross). `body`: its name and distance from the central body, m.
 */
export function legChoices(seq: readonly string[], stop: number, met: readonly Met[], ids: readonly [string, string] | null, body: (id: string) => { name: string; a: number }): LegChoice[] {
  const all = ids ? met.filter((m) => ids.includes(m.id)) : met;
  const name = (id: string) => body(id).name;
  const here = body(seq[stop]).a;
  const out: (LegChoice & { rank: number })[] = [];
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    const title = `${name(a.id)} to ${name(b.id)}`;
    // (The nearer the planets, the likelier: up to one place in the order.)
    const far = Math.abs(Math.log(a.a / here)) + Math.abs(Math.log(b.a / a.a));
    const add = (rank: number, keep: number, ids: string[], rest: number, leg: number) => {
      const stops = ids.map((id, i) => `${name(id)} as stop ${keep + i + 1}`).join(', ');
      const then = rest < seq.length ? `then ${name(seq[rest])}` : 'the last';
      out.push({ from: a.id, to: b.id, out: a.w, in: b.w, keep, add: ids, rest, leg, rank: rank + far / 10, text: `${title}: ${ids.length ? `${stops}, ${then}` : `leg ${leg + 1}`}` });
    };
    const legs = seq.slice(1).flatMap((id, i) => (seq[i] === a.id && id === b.id ? [i] : []));
    const now = legs.find((i) => i >= stop) ?? legs[0];
    if (now !== undefined) {
      add(now >= stop ? 0 : 5, seq.length, [], seq.length, now);
      if (now >= stop) continue;
    }
    const at = seq.findIndex((id, i) => i >= stop && id === a.id);
    if (at >= 0) {
      const first = at === stop ? 1 : 2;
      if (at + 1 < seq.length) add(first, at + 1, [b.id], at + 1, at);
      add(first + 0.5, at + 1, [b.id], seq.length, at);
    } else if (seq[stop + 1] === b.id) add(0.7, stop + 1, [a.id], stop + 1, stop + 1);
    else {
      if (stop + 1 < seq.length) add(3, stop + 1, [a.id, b.id], stop + 1, stop + 1);
      add(3.5, stop + 1, [a.id, b.id], seq.length, stop + 1);
    }
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, MOST).map(({ rank: _, ...c }) => c);
}
