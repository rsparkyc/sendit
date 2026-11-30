/**
 * Venus to Mercury, Mariner 10 style (December 2029): the reference flight
 * from every launch site, with the chain-flight solver (chain-flight.ts).
 * A tool, skipped unless SOLVE=1. Prints one `SITE_SOLUTION venus-to-mercury`
 * line per site (the format scripts/gen-campaign-sites.py reads from
 * LOGS_DIR/solve/*.log) and a summary table.
 *
 *   SOLVE=1 [SITES=kourou,...] [DEP=2029-12-27] [MERCURY_ALT=1000e3] [TRIM_AFTER=5] \
 *     scripts/when-idle.sh pnpm vitest run test/solver/venus-to-mercury.solve.test.ts --silent=false
 */
import { expect, it } from 'vitest';
import { loadTestCore } from '../../src/app/core-test-module';
import { missionById } from '../../src/app/missions';
import { utcTdb } from '../../src/mission/campaign';
import { chainGeometry, iso, makePlanner, solveChainFlight } from './chain-flight';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const DAY = 86400;
const SITES = (ENV.SITES ?? 'cape-canaveral,vandenberg,kourou,baikonur,tanegashima,mahia,equator').split(',');
const [y, mo, d] = (ENV.DEP ?? '2029-12-27').split('-').map(Number);

it.skipIf(ENV.SOLVE !== '1')('venus-to-mercury: Mariner 10-style references from every site', async () => {
  const engine = (await loadTestCore())!;
  expect(engine).not.toBeNull();
  const p = makePlanner(engine);
  const t0 = utcTdb(y, mo, d);
  const g = chainGeometry(p, ['earth', 'venus', 'mercury'], [t0, t0 + 169 * DAY, t0 + 301 * DAY], 4);
  console.log(`CHAIN dep ${iso(g.times[0])} venus ${iso(g.times[1])} mercury ${iso(g.times[2])} C3 ${(g.c3 / 1e6).toFixed(2)} venus vinf ${(g.passVInf / 1e3).toFixed(2)} alt ${(g.passAltitude / 1e3).toFixed(0)} km theta ${g.passTheta.toFixed(1)} mercury vinf ${(g.arrivalVInf / 1e3).toFixed(2)}`);
  const m = missionById('venus-to-mercury')!;
  const rows: string[] = [];
  for (const site of SITES) {
    try {
      const f = await solveChainFlight(p, engine, m, g, site, { parkingAltitude: 200e3, arrivalAltitude: Number(ENV.MERCURY_ALT ?? 1000e3), trimAfterDays: Number(ENV.TRIM_AFTER ?? 5) });
      console.log(`SITE_SOLUTION venus-to-mercury ${JSON.stringify({ [site]: f.solution })}`);
      console.log(`  ${site} (mission v${m.def!.version}): success=${f.success} ${f.detail}`);
      const pass = (x: typeof f.pass) => (x ? `${(x.altitude / 1e3).toFixed(0)} km ${(x.speed / 1e3).toFixed(2)} km/s ${iso(x.t)}` : 'none');
      rows.push(`${site.padEnd(15)} launch ${iso(f.launch.t)} az ${f.launch.azimuthDeg.toFixed(2)} | upper stage ${f.departureDv.toFixed(0)} m/s | venus ${pass(f.pass)} | mercury ${pass(f.arrival)} | probe trim ${f.trimDv.toFixed(1)} m/s | dv ${f.solution.dv.toFixed(1)} (ascent ${f.solution.ascent.toFixed(1)} + flown ${f.solution.flight.toFixed(1)}) | time ${(f.solution.time / DAY).toFixed(2)} d`);
    } catch (e) {
      rows.push(`${site.padEnd(15)} FAILED ${(e as Error).message}`);
    }
    console.log(rows.at(-1));
  }
  console.log(`SUMMARY C3 ${(g.c3 / 1e6).toFixed(2)}\n${rows.join('\n')}`);
}, 6 * 3600_000);
