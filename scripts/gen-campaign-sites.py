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
The solver test also writes LOGS_DIR/solve/missions.json: play order, longest
flight, limit rules and the sites not offered, from the mission files, so
nothing about a mission is written here. Only the missions that have logs are
rewritten; every other mission keeps its committed table rows and fixture
entries, so one mission can be regenerated on its own. A mission with a failed
site is left as committed and the exit status is 1. Prints a summary table.
See README "Regenerating the campaign references".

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
# What the mission files say (play order, longest flight, limit rules, sites not offered and why), written by the
# solver test with its logs: the files are read in one place, src/mission/mission-file.ts.
FILES = json.load(open(os.path.join(S, SUB, 'missions.json')))
SITES = FILES['sites']
MISSIONS = {m['id']: m for m in FILES['missions']}
ORDER = list(MISSIONS)

sol = {m: {} for m in ORDER}
for f in sorted(glob.glob(os.path.join(S, SUB, '*.log'))):
    for line in open(f):
        mm = re.match(r'SITE_SOLUTION (\S+) (.*)$', line.strip())
        if not mm:
            continue
        for site, v in json.loads(mm.group(2)).items():
            if 'failed' in v and 'failed' not in sol[mm.group(1)].get(site, v):
                continue
            sol[mm.group(1)][site] = v

# Upper-stage propellant left in each reference (the last lower stage's report: "[k: dv .. left N kg sep T]").
LEFT = {}
for f in glob.glob(os.path.join(S, SUB, '*.log')):
    for line in open(f):
        mm = re.match(r'(\S+): (\S+): .*success=\w+ dv=([\d.]+)', line)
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
TABLE = os.path.join(REPO, 'src/mission/campaign-sites.ts')
FIXTURE = os.path.join(REPO, 'test/fixtures/campaign-solutions.json')
committed_fixture = json.load(open(FIXTURE))
src = open(TABLE).read()
a = src.index('export const CAMPAIGN_SITES')
b = src.index('\n};', a) + 1


def block(m):
    """The committed rows of mission m, verbatim ([] if it has none)."""
    i = src.find(f"  '{m}': [\n", a)
    return [] if i < 0 else src[i:src.index('  ],\n', i) + 4].rstrip('\n').split('\n')


def fmt_time(x):
    return f'{x // DAY} * DAY' if x % DAY == 0 else str(x)


def quote(text):
    s = json.dumps(text, ensure_ascii=False)
    return s if "'" in text else "'" + s[1:-1] + "'"


def limit_time(m, t):
    """A site's time limit from its reference's time t, by the mission's rule; never above maxDuration."""
    rule = m['time']
    if rule == 'max-duration':
        limit = m['maxDuration']
    elif rule == 'near-earth':
        limit = int(math.ceil(t * 1.25 / 600) * 600)
    elif rule == 'interplanetary':
        limit = int(math.ceil(t * 1.15 / DAY)) * DAY
    else:
        sys.exit(f"{m['id']}: unknown time limit rule {rule}")
    return min(limit, m['maxDuration'])


# Missions with no solver log keep everything they have; so do the sites of a solved mission that were not solved
# (SITES=...). A mission with a site that failed, or that has never been solved, is left as committed.
rows = {}
fixture = {m: dict(committed_fixture[m]) for m in ORDER if m in committed_fixture}
report = []
problems = []
for m in ORDER:
    if not sol[m]:
        if not block(m):
            print(f'{m}: not solved yet, left out')
        continue
    info = MISSIONS[m]
    old = block(m)
    lines, plans, bad = [], {}, []
    for site in SITES:
        v = sol[m].get(site)
        if site in info['notOffered']:
            reason = info['notOffered'][site]
            lines.append(f"    {{ site: '{site}', offered: false, reason: {quote(reason)} }},")
            report.append(f"{m:18} {site:15} not offered: {reason[:80]}")
        elif v is None:
            kept = [x for x in old if x.startswith(f"    {{ site: '{site}', offered: true,")]
            if kept and site in committed_fixture.get(m, {}):
                lines += kept
                plans[site] = committed_fixture[m][site]
            else:
                bad.append(f'{m} {site}: not solved')
        elif 'failed' in v:
            bad.append(f"{m} {site}: {v['failed'][:300]}")
        else:
            plans[site] = {k: v[k] for k in ['params', 'duration', 'rtol', 'burns', 'separations']}
            maxdv = ceil10(v['ascent'] + v['flight'] * info['flightDeltaVRatio'])
            t = t_key(v['time'])
            maxt = limit_time(info, v['time'])
            left = LEFT.get((m, site, format(v['dv'], '.1f')))
            lines.append(f"    {{ site: '{site}', offered: true, deltaV: {dv_key(v['dv'])}, ascentDeltaV: {round(v['ascent'], 1)}, time: {t}, maxDeltaV: {maxdv}, maxTime: {fmt_time(maxt)} }},")
            report.append(f"{m:18} {site:15} total {dv_key(v['dv']):8.1f} ascent {v['ascent']:7.1f} flight {v['flight']:7.1f} time {t/DAY:9.3f} d  maxDv {maxdv} maxT {maxt/DAY:.3f} d  upper left {left}")
    if bad:
        problems += bad
        continue
    rows[m] = [f"  '{m}': [", *lines, '  ],']
    fixture[m] = plans
SOLVED = list(rows)
fixture = {m: fixture[m] for m in ORDER if m in fixture}

out = [line for m in ORDER for line in rows.get(m) or block(m)]
new_src = src[:a] + 'export const CAMPAIGN_SITES: Readonly<Record<string, readonly SiteOption[]>> = {\n' + '\n'.join(out) + '\n' + src[b:]
new_fixture = json.dumps(fixture, indent=1)

print('\n'.join(report))
for x in problems:
    print(f'FAILED {x}', file=sys.stderr)
if problems:
    print(f"left as committed: {', '.join(dict.fromkeys(x.split()[0] for x in problems))}", file=sys.stderr)
if not SOLVED and not problems:
    sys.exit(f'no SITE_SOLUTION lines in {os.path.join(S, SUB)}/*.log')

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
    sys.exit(1 if bad or problems else 0)
open(TABLE, 'w').write(new_src)
open(FIXTURE, 'w').write(new_fixture)
sys.exit(1 if problems else 0)
