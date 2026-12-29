/** What "Use this chain" did, leg by leg, for the Flyby chain tab. */
import { orbitText } from './capture-orbit';
import type { ChainFlight, ChainRow } from './chain-flight';
import { chainRemedies, needsOf, noneText, remedyButton, remedyTexts, shortText } from './chain-remedy';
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
    if (r.finish) said.push(`burn #${r.finish.index + 1} by the next stage finishes the departure, ${r.finish.dv.toFixed(1)} m/s, ${Math.max(1, Math.round(r.finish.duration / 60))} min`);
    if (r.pass?.impact) said.push('<b class="bad">enters the atmosphere or impacts</b>');
    if (r.capture && Math.abs(r.capture.higher) >= 1e3) said.push(`aimed ${Math.round(Math.abs(r.capture.higher) / 1e3).toLocaleString('en-US')} km ${r.capture.higher > 0 ? 'higher' : 'lower'} than the periapsis asked for, so that the orbit comes back to a safe height near it`);
    if (r.capture?.pass != null) said.push(`closest approach with the burn <b>${esc(fromSurface(r.capture.pass, r.body))}</b>`);
    if (r.capture?.strays) said.push('<b class="bad">so large an orbit is soon pulled out of shape</b>: correct it at the apoapsis');
    return `${r.ok ? '' : '<b class="bad">failed</b>: '}${said.join('; ')}${r.error ? `${said.length ? ': ' : ''}${esc(convertText(r.error, r.body))}` : ''}`;
  };
  const rows = f.rows.map((r) => `<tr data-leg="${r.leg}" data-ok="${r.ok}"><td>${r.leg === 'capture' ? 'Capture' : `Leg ${r.leg}`}<br><small>${r.leg === 'capture' ? `at ${esc(name(r.body))}` : `${esc(name(r.from))} → ${esc(name(r.body))}`}</small></td><td>${text(r)}</td></tr>`);
  return `<table class="pl-table pl-apply-legs"><tr><th>Leg</th><th>Result</th></tr>${rows.join('')}</table>`;
}

const ms = (v: number) => Math.round(v).toLocaleString('en-US');

/**
 * How it ended, which comes before the rows and is always in view: the orbit or the pass reached and the burns against
 * those planned, or the part that failed and what to choose, and what is in the plan. `choose`: the ship is the player's
 * to choose (the sandbox). `changed`: the plan was edited meanwhile, so nothing was applied.
 */
export function chainOutcome(f: ChainFlight, choose: boolean, changed = false): string {
  const say = (cls: string, head: string, ...rest: string[]) => `<div class="${cls} pl-outcome"><b>${esc(head)}</b> ${rest.filter(Boolean).map(esc).join(' ')}</div>`;
  if (f.state === 'canceled') return say('pl-note', 'Canceled.', 'The plan is unchanged.');
  const last = f.rows.at(-1)!;
  const at = name(last.body);
  const kept = changed ? 'Not applied: the plan changed while the chain was being flown.'
    : f.applied === 0 ? 'Nothing was applied; the plan is unchanged.'
      : f.state === 'done' ? ''
        : f.applied === f.legs ? `The legs are in the plan, the capture burn is not: as it is, the ship flies past ${at}.`
          : `In the plan: ${f.applied === 1 ? 'leg 1' : `legs 1 to ${f.applied}`} of ${f.legs}.`;
  if (f.state === 'done') {
    const { capture, pass } = last;
    const hit = f.rows.find((r) => r.pass?.impact);
    const spent = f.rows.reduce((s, r) => s + (r.burn?.dv ?? 0) + (r.finish?.dv ?? 0), 0);
    return say(changed || hit ? 'pl-fail' : 'pl-ok', capture ? `In orbit about ${at}, ${orbitText(last.body, capture.orbit)}.` : `Passes ${at} at ${fromSurface(pass!.altitude, last.body)}.`,
      `Burns ${ms(spent)} m/s in all, ${ms(f.needs.departure + f.needs.after)} m/s planned.`,
      hit ? `It enters the atmosphere or impacts at ${name(hit.body)}.` : '', capture?.strays ? 'So large an orbit is soon pulled out of shape.' : '', kept);
  }
  const where = last.leg === 'capture' ? `the capture at ${at}` : `leg ${last.leg}, ${name(last.from)} → ${at}`;
  const remedies = chainRemedies(f, choose);
  const needs = needsOf(f);
  const past = last.leg === 'capture' && f.applied === f.legs;
  // A button each, for what the player may want of it; nothing changes without a click (chain-editor.ts).
  const offers = remedyTexts(remedies, needs, choose, past).map((t, i) => {
    const r = remedies[i];
    const button = !changed && (r.vehicle || r.preset || r.capture || (r.capture === null && !past)) ? ` <button type="button" class="ui-btn small" data-remedy="${i}">${esc(remedyButton(r))}</button>` : '';
    return ` <div class="pl-remedy">${esc(t)}${button}</div>`;
  }).join('');
  const looser = last.low ? 'An orbit with a higher periapsis or a lower apoapsis stays clear of it.' : last.leg === 'capture' && !remedies.some((r) => r.capture !== undefined) ? 'A looser orbit (a higher apoapsis) takes less.' : '';
  const box = (cls: string, head: string, ...rest: string[]) => `<div class="${cls} pl-outcome"><b>${esc(head)}</b> ${rest.filter(Boolean).map(esc).join(' ')}${offers} ${esc([looser, kept].filter(Boolean).join(' '))}</div>`;
  if (!last.short) return box('pl-fail', `${where[0].toUpperCase()}${where.slice(1)}, failed.`, convertText(last.error ?? '', last.body).replace(/^./, (c) => c.toUpperCase()).replace(/\.*$/, '.'));
  return box('pl-fail pl-short', `Falls short at ${where}.`, shortText(f.plan, last.short, needs), choose && !remedies.length ? noneText(needs) : '');
}

/** What else to know of the flight. */
export function chainNote(f: ChainFlight): string {
  const last = f.rows.at(-1);
  const by = stagesText(f);
  const out = by && f.applied ? `<div class="hint pl-by-stage">${esc(by)}</div>` : '';
  return out + (last?.leg === 'capture' && last.ok
    ? '<div class="hint">The capture burn is worked out for the flight as planned. Correct course moves it along with the closest approach; look at its size once more before you fire it.</div>'
    : '');
}

/** Which stage flies which burns, and what that leaves it: "Falcon 9 Block 5 upper stage: burn #1, 3,749 of 5,236 m/s. Spacecraft: burns #2 to #5, 869 of 2,506 m/s." '' for a ship of one stage. */
export function stagesText(f: ChainFlight): string {
  const rows = stageRows(f.plan);
  const infos = nodesOf(f.plan).map((x, i) => ({ ...x, i }));
  if (rows.length < 2 || !infos.length) return '';
  const said = rows.flatMap((row) => {
    const own = infos.filter((x) => x.stage === row.index);
    if (!own.length) return [];
    const ve = row.isp * G0;
    const used = own.reduce((s, x) => s + dvMagnitude(x.node.dv), 0);
    const has = ve * Math.log(own[0].m0 / stageCutoffMass(f.plan, own[0].i));
    const n = own.map((x) => x.i + 1);
    return [`${row.name}: ${n.length > 1 ? `burns #${n[0]} to #${n[n.length - 1]}` : `burn #${n[0]}`}, ${ms(used)} of the ${ms(has)} m/s it has.`];
  });
  const [row] = f.rows;
  if (row?.finish && row.burn) {
    // The stages shared the departure: who flew how much of it.
    const whole = row.burn.dv + row.finish.dv;
    const [low, high] = [row.burn, row.finish].map((b) => rows[b.stage].name);
    const share = `The departure, ${ms(whole)} m/s, is shared: the ${low} burns out after ${ms(row.burn.dv)} m/s of it and is dropped, and ${high === 'Spacecraft' ? 'the spacecraft' : `the ${high}`} finishes the last ${ms(row.finish.dv)} m/s in ${Math.max(1, Math.round(row.finish.duration / 60))} min.`;
    return `${share} ${said.join(' ')}`;
  }
  const drop = separationsOf(f.plan).find((x) => x.dropped === infos[f.first ?? 0]?.stage);
  return `${said[0] ?? ''}${drop ? ' It is dropped a day later.' : ''} ${said.slice(1).join(' ')}`.trim();
}
