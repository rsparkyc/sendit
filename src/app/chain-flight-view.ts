/** What "Use this chain" did, leg by leg, for the Flyby chain tab. */
import { orbitText } from './capture-orbit';
import type { ChainFlight, ChainRow } from './chain-flight';
import { shortText } from './chain-remedy';
import { esc } from './dom';
import { dvMagnitude, G0, nodesOf, separationsOf, stageCutoffMass } from './nodes';
import { BODIES } from './physics';
import { plannerDate } from './timefmt';
import { convertText, fromSurface } from './units';
import { stageRows } from './vehicle';

const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

/** Dates count T+ from the flight just worked out: its launch may not be the plan's yet (#320). */
export function chainTable(f: ChainFlight): string {
  if (!f.rows.length) return '';
  const date = (t: number) => esc(plannerDate(t, true, undefined, f.plan.epoch));
  const text = (r: ChainRow): string => {
    const said: string[] = [];
    if (r.pass) said.push(`closest approach <b>${esc(fromSurface(r.pass.altitude, r.body))}</b> (asked ${esc(fromSurface(r.asked!, r.body))}) at ${date(r.pass.t)}`);
    if (r.capture) said.push(`burn #${r.burn!.index + 1} ${r.burn!.dv.toFixed(0)} m/s, ${Math.max(1, Math.round(r.capture.duration / 60))} min; then in orbit, <b>${esc(orbitText(r.body, r.capture.orbit))}</b> (asked ${esc(orbitText(r.body, r.capture.asked))})`);
    else if (r.pass) said.push(r.burn ? `burn #${r.burn.index + 1} ${r.burn.dv.toFixed(1)} m/s` : 'no burn needed');
    if (r.pass?.impact) said.push('<b class="bad">enters the atmosphere or impacts</b>');
    if (r.capture?.strays) said.push('<b class="bad">so large an orbit is soon pulled out of shape</b>: correct it at the apoapsis');
    return `${r.ok ? '' : '<b class="bad">failed</b>: '}${said.join('; ')}${r.error ? `${said.length ? ': ' : ''}${esc(convertText(r.error, r.body))}` : ''}`;
  };
  const rows = f.rows.map((r) => `<tr data-leg="${r.leg}" data-ok="${r.ok}"><td>${r.leg === 'capture' ? 'Capture' : `Leg ${r.leg}`}<br><small>${r.leg === 'capture' ? `at ${esc(name(r.body))}` : `${esc(name(r.from))} → ${esc(name(r.body))}`}</small></td><td>${text(r)}</td></tr>`);
  return `<table class="pl-table pl-apply-legs"><tr><th>Leg</th><th>Result</th></tr>${rows.join('')}</table>`;
}

/** What to know of the flight as a whole. `choose`: the ship is the player's to choose (the sandbox). */
export function chainNote(f: ChainFlight, choose: boolean): string {
  const last = f.rows.at(-1);
  let out = '';
  const by = stagesText(f);
  if (by && f.applied) out += `<div class="hint pl-by-stage">${esc(by)}</div>`;
  if (last?.short) {
    // (What the flight took so far, if that is more; and what a small engine's long burns and the corrections add.)
    const needs = { departure: Math.max(f.needs.departure, last.short.part === 'departure' ? last.short.needs : 0), after: Math.max(1.2 * f.needs.after + 50, last.short.part === 'after' ? last.short.needs : 0) };
    out += `<div class="pl-fail pl-short">${esc(shortText(f.plan, last.short, needs, choose))}</div>`;
  }
  if (last?.leg !== 'capture') return out;
  return out + (last.ok
    ? '<div class="hint">The capture burn is worked out for the flight as planned. Correct course moves it along with the closest approach; look at its size once more before you fire it.</div>'
    : `<div class="pl-fail">The capture burn is not in the plan: as it is, the ship flies past ${esc(name(last.body))}. Ask for a looser orbit (a higher apoapsis) or use a stage that can do it.</div>`);
}

/** Which stage flies which burns, and what that leaves it: "Falcon 9 Block 5 upper stage: burn #1, 3,749 of 5,236 m/s. Spacecraft: burns #2 to #5, 869 of 2,506 m/s." '' for a ship of one stage. */
export function stagesText(f: ChainFlight): string {
  const rows = stageRows(f.plan);
  const infos = nodesOf(f.plan).map((x, i) => ({ ...x, i }));
  if (rows.length < 2 || !infos.length) return '';
  const ms = (v: number) => Math.round(v).toLocaleString('en-US');
  const said = rows.flatMap((row) => {
    const own = infos.filter((x) => x.stage === row.index);
    if (!own.length) return [];
    const ve = row.isp * G0;
    const used = own.reduce((s, x) => s + dvMagnitude(x.node.dv), 0);
    const has = ve * Math.log(own[0].m0 / stageCutoffMass(f.plan, own[0].i));
    const n = own.map((x) => x.i + 1);
    return [`${row.name}: ${n.length > 1 ? `burns #${n[0]} to #${n[n.length - 1]}` : `burn #${n[0]}`}, ${ms(used)} of the ${ms(has)} m/s it has.`];
  });
  const drop = separationsOf(f.plan).find((x) => x.dropped === infos[f.first ?? 0]?.stage);
  return `${said[0] ?? ''}${drop ? ' It is dropped a day later.' : ''} ${said.slice(1).join(' ')}`.trim();
}
