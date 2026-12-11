#!/usr/bin/env python3
"""
Regenerate the campaign's per-site reference solutions from solver logs.

Reads the SITE_SOLUTION lines that the campaign reference solver
(test/campaign-solve.test.ts, SOLVE=1; scripts/solve-campaign.sh runs it and
then this) writes to LOGS_DIR/solve/*.log (default LOGS_DIR:
campaign-solve-logs/ at the repository root, not committed), and writes:
  - test/fixtures/campaign-solutions.json (the reference plans; tests only);
  - the CAMPAIGN_SITES table in src/mission/campaign-sites.ts (reference
    delta-v, ascent, time and the per-site limits).
Only the missions that have logs are rewritten; every other mission keeps its
committed table rows and fixture entries, so one mission can be regenerated
on its own. NOT_OFFERED below (plus an optional LOGS_DIR/not-offered.json,
{mission: {site: reason}}) marks sites that are not offered. Later logs win
(sorted by name); a failed solution never replaces a good one. Prints a
summary table. See README "Regenerating the campaign references".

  --check   write nothing: compare what would be written with the committed
            files, print every difference, exit 1 if there is one.
  --refly   read LOGS_DIR/refly/*.log (REFLY=1: the committed solutions
            re-flown) instead of LOGS_DIR/solve/.

Usage: python3 scripts/gen-campaign-sites.py [--check] [--refly] [LOGS_DIR]
"""
import glob, json, math, os, re, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
CHECK = '--check' in sys.argv[1:]
SUB = 'refly' if '--refly' in sys.argv[1:] else 'solve'
S = os.path.abspath(ARGS[0]) if ARGS else os.path.join(REPO, 'campaign-solve-logs')
if not os.path.isdir(os.path.join(S, SUB)):
    sys.exit(f'no solver logs: expected {os.path.join(S, SUB)}/*.log (see the docstring)')
DAY = 86400
ORDER = ['plane-change', 'geo-from-leo', 'earth-escape', 'lunar-flyby', 'lunar-free-return', 'lunar-orbit', 'venus-flyby', 'mars-flyby', 'mars-orbit', 'venus-to-mercury', 'solar-escape', 'jupiter-saturn']
SITES = ['cape-canaveral', 'vandenberg', 'kourou', 'baikonur', 'tanegashima', 'mahia', 'equator']
NEAR = {'plane-change', 'geo-from-leo', 'earth-escape', 'lunar-flyby', 'lunar-free-return', 'lunar-orbit'}
# Samples keep their original ratio of limit to par (Kourou, version 1), now applied to the flight's delta-v.
RATIO = {'geo-from-leo': 4500 / 3931.5, 'lunar-flyby': 3500 / 3167.2, 'lunar-free-return': 3300 / 3167.2}
SAMPLE_TIME = {'geo-from-leo': 6 * DAY, 'lunar-flyby': 7 * DAY, 'lunar-free-return': 12 * DAY}
MAXDUR = {'plane-change': DAY, 'geo-from-leo': 6 * DAY, 'earth-escape': 4 * DAY, 'lunar-flyby': 7 * DAY, 'lunar-free-return': 12 * DAY, 'lunar-orbit': 6 * DAY,
          'venus-flyby': 260 * DAY, 'mars-flyby': 400 * DAY, 'mars-orbit': 400 * DAY, 'venus-to-mercury': 450 * DAY, 'solar-escape': 4 * 365.25 * DAY, 'jupiter-saturn': 8 * 365.25 * DAY}
PLANE_REASON = 'its corridor reaches 64-66° directly, so there is no plane change to make; the mission is about the Cape corridor’s 60° limit'
# Sites a mission is not offered from (besides plane-change's, PLANE_REASON), with the reason shown to players.
NOT_OFFERED = {
    'geo-from-leo': {'vandenberg': 'its corridor’s lowest inclination is about 56°: removing that at apogee costs more than the Ariane’s upper stage and the satellite carry together'},
}
if os.path.exists(os.path.join(S, 'not-offered.json')):
    for k, v in json.load(open(os.path.join(S, 'not-offered.json'))).items():
        NOT_OFFERED.setdefault(k, {}).update(v)

sol = {m: {} for m in ORDER}
for f in sorted(glob.glob(os.path.join(S, SUB, '*.log')), key=lambda f: (f.count('.'), f)):
    for line in open(f):
        mm = re.match(r'SITE_SOLUTION (\S+) (.*)$', line.strip())
        if not mm:
            continue
        for site, v in json.loads(mm.group(2)).items():
            if 'failed' in v and site in sol[mm.group(1)] and 'failed' not in sol[mm.group(1)][site]:
                continue
            sol[mm.group(1)][site] = v

# Upper-stage propellant left in each reference (the last lower stage's report: "[k: dv .. left N kg sep T]").
LEFT = {}
for f in glob.glob(os.path.join(S, SUB, '*.log')):
    for line in open(f):
        mm = re.match(r'([a-z-]+): ([a-z-]+): .*success=\w+ dv=([\d.]+)', line)
        if not mm:
            continue
        st = re.findall(r'\[(\d+): dv (\d+) left (-?[\d.]+) kg( sep [\d.]+)?\]', line)
        lower = [x for x in st if x[3]]
        LEFT.setdefault((mm.group(2), mm.group(1), mm.group(3)), (float(lower[-1][2]), int(lower[-1][1])))
ceil10 = lambda x: int(math.ceil(x / 10 - 1e-9) * 10)
# References are stored in the leaderboard's quantised units (core/src/mission/objectives.rs delta_v_key / time_key:
# delta-v rounded UP to 0.1 m/s, time UP to the whole second), so flying a reference scores exactly
# PAR_SCORE (10 000). Rounding to nearest left par 0.1 m/s below what its own flight is scored at.
dv_key = lambda x: math.ceil(x * 10) / 10
t_key = lambda x: int(math.ceil(x))
FIXTURE = os.path.join(REPO, 'test/fixtures/campaign-solutions.json')
committed_fixture = json.load(open(FIXTURE))
# Missions with no solver log keep everything they have.
SOLVED = [m for m in ORDER if sol[m]]
if not SOLVED:
    sys.exit(f'no SITE_SOLUTION lines in {os.path.join(S, SUB)}/*.log')
fixture = {m: dict(committed_fixture.get(m, {})) for m in ORDER}
rows = {}
for m in SOLVED:
    fixture[m] = {}
    rows[m] = []
    for site in SITES:
        v = sol[m].get(site)
        if m == 'plane-change' and site != 'cape-canaveral':
            rows[m].append({'site': site, 'offered': False, 'reason': PLANE_REASON})
            continue
        if site in NOT_OFFERED.get(m, {}):
            rows[m].append({'site': site, 'offered': False, 'reason': NOT_OFFERED[m][site]})
            continue
        if v is None or 'failed' in v:
            print(f'MISSING {m} {site}: {None if v is None else v["failed"][:300]}', file=sys.stderr)
            # Placeholder so the module loads while solving (limits wide open); never shipped.
            rows[m].append({'site': site, 'offered': True, 'deltaV': 99999, 'ascentDeltaV': 0, 'time': DAY, 'maxDeltaV': 99999, 'maxTime': MAXDUR[m], '_flight': 0})
            continue
        fixture[m][site] = {k: v[k] for k in ['params', 'duration', 'rtol', 'burns', 'separations']}
        r = RATIO.get(m, 1.08)
        maxdv = ceil10(v['ascent'] + v['flight'] * r)
        t = v['time']
        if m in SAMPLE_TIME:
            maxt = SAMPLE_TIME[m]
        elif m in NEAR:
            maxt = int(math.ceil(t * 1.25 / 600) * 600)
        else:
            maxt = int(math.ceil(t * 1.15 / DAY)) * DAY
        maxt = min(maxt, MAXDUR[m])
        rows[m].append({'site': site, 'offered': True, 'deltaV': dv_key(v['dv']), 'ascentDeltaV': round(v['ascent'], 1), 'time': t_key(t), 'maxDeltaV': maxdv, 'maxTime': maxt,
                        '_flight': v['flight'], '_upper_left': LEFT.get((m, site, f"{v['dv']:.1f}"))})


def fmt_time(x):
    return f'{x // DAY} * DAY' if x % DAY == 0 else str(x)

p = os.path.join(REPO, 'src/mission/campaign-sites.ts')
src = open(p).read()
a = src.index('export const CAMPAIGN_SITES')
b = src.index('\n};', a) + 1


def block(m):
    """The committed rows of mission m, verbatim."""
    i = src.index(f"  '{m}': [\n", a)
    return src[i:src.index('  ],\n', i) + 4].rstrip('\n').split('\n')


out = []
for m in ORDER:
    if m not in SOLVED:
        out.extend(block(m))
        continue
    out.append(f"  '{m}': [")
    for r in rows[m]:
        if r['offered']:
            out.append(f"    {{ site: '{r['site']}', offered: true, deltaV: {r['deltaV']}, ascentDeltaV: {r['ascentDeltaV']}, time: {r['time']}, maxDeltaV: {r['maxDeltaV']}, maxTime: {fmt_time(r['maxTime'])} }},")
        else:
            out.append(f"    {{ site: '{r['site']}', offered: false, reason: {json.dumps(r['reason'], ensure_ascii=False).replace(chr(34), chr(39)) if chr(39) not in r['reason'] else json.dumps(r['reason'], ensure_ascii=False)} }},")
    out.append('  ],')
new_src = src[:a] + 'export const CAMPAIGN_SITES: Readonly<Record<string, readonly SiteOption[]>> = {\n' + '\n'.join(out) + '\n' + src[b:]
new_fixture = json.dumps(fixture, indent=1)

# Report table
for m in SOLVED:
    for r in rows[m]:
        if r['offered']:
            print(f"{m:18} {r['site']:15} total {r['deltaV']:8.1f} ascent {r['ascentDeltaV']:7.1f} flight {r['_flight']:7.1f} time {r['time']/DAY:9.3f} d  maxDv {r['maxDeltaV']} maxT {r['maxTime']/DAY:.3f} d  upper left {r['_upper_left']}")
        else:
            print(f"{m:18} {r['site']:15} not offered: {r['reason'][:80]}")

if CHECK:
    import difflib
    bad = False
    for name, old, new in [('src/mission/campaign-sites.ts', src, new_src), ('test/fixtures/campaign-solutions.json', open(FIXTURE).read(), new_fixture)]:
        if old.rstrip('\n') != new.rstrip('\n'):
            bad = True
            sys.stdout.writelines(difflib.unified_diff(old.splitlines(True), new.splitlines(True), name, name + ' (regenerated)', n=0))
    for m in SOLVED:
        for site, v in fixture[m].items():
            if site not in committed_fixture.get(m, {}):
                continue
            c = committed_fixture[m][site]
            if json.dumps(c) != json.dumps(v):
                keys = [k for k in v if json.dumps(v[k]) != json.dumps(c.get(k))]
                print(f'fixture {m} {site}: differs in {keys}')
    print(f"check ({', '.join(SOLVED)}): {'DIFFERENT' if bad else 'identical to the committed tables'}")
    sys.exit(1 if bad else 0)
open(p, 'w').write(new_src)
open(FIXTURE, 'w').write(new_fixture)
