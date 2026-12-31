#!/usr/bin/env python3
"""
Fit the paths of Phobos and Deimos about Mars to JPL's ephemeris, for the Rust core
(core/src/small_moons.rs, docs/mars-moons.md).

Writes:
  core/data/mars-moons.txt               the paths: slowly changing angles and the terms made of them
  src/data/mars-moons.json               the two bodies for the body table: GM, radius, pole, state at J2000
  test/fixtures/horizons-mars-moons.json states from Horizons that the fit never saw, to check it against

Usage:  python3 scripts/fit-mars-moons.py --cache DIR [--out ROOT]
        (needs numpy; DIR keeps what is downloaded, about 40 MB; src/data/iau-rotation.json and
        src/data/solar-system-j2000.json have to be there)

Sources:
  * Positions: JPL Horizons (mar099: Brozovic, Jacobson, Park 2025), geometric, relative to Mars's center (500@499), ICRF, TDB.
    The fit has 363,000 instants from 1900 to 2150 for each moon; the check 40 other days, one in every 1/40 of that time,
    at 38 instants each.
  * GM: "Bodies on the File" of NAIF's mar099.cmt.
  * Mean radii: IAU WGCCRE 2015 (Archinal et al. 2018, Celest. Mech. Dyn. Astron. 130:22), as JPL lists them
    (https://ssd.jpl.nasa.gov/sats/phys_par/): 11.08 +- 0.04 and 6.2 +- 0.24 km.
  * Pole at J2000: src/data/iau-rotation.json (pck00011).

The path. In the frame of Mars's pole at J2000 (x at its node on the ICRF equator), u = x + i y and z are sums of terms
C exp(i A) and Re(C exp(i A)), some of them times T (centuries), where A is a sum of whole multiples of five angles: the moon's
mean longitude L (quadratic in time: Phobos spirals in, Deimos out), the longitudes of periapsis P and of the node N, Mars's
rotation R and the Sun's mean longitude S. The rates of L, P and N are fitted with the terms; the terms are picked one at a
time, the largest left in the residual first.

Only a generic User-Agent is sent; no personal information.
"""
import argparse
import json
import math
import os
import time
import urllib.parse
import urllib.request

import numpy as np

UA = {"User-Agent": "sendit-ephemeris-fetch/1.0"}
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
CMT = "https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/satellites/mar099.cmt"
J2000 = 2451545.0
FROM, TO = 2415020.5, 2506332.5  # 1900 to 2150: the dates the map can show
# Different spacings, so that no motion is hidden behind one of them.
INTERVALS = [61001, 59003, 62011, 60013, 61403, 59513]
DEG = math.pi / 180
ANGLES = "LPNRS"

MOONS = {
    # terms: how many of u and of z (z's come in pairs, C and its conjugate). fit: the Chebyshev series the core makes of the
    # path, segment in days and degree (as DEFAULT_FITS, src/physics/chebyshev-ephemeris.ts).
    "phobos": dict(name="Phobos", naif="401", radius=11080.0, longitude=1128.8447569, rates=(158.95, -159.17), window=8, terms=40, fit=(0.25, 17)),
    "deimos": dict(name="Deimos", naif="402", radius=6200.0, longitude=285.1618790, rates=(6.6, -6.6), window=4, terms=60, fit=(0.5, 11)),
}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=600) as r:
        return r.read().decode()


def horizons(command, center, a, b, n):
    """States at n + 1 instants from a to b (JD TDB): rows of JD, x, y, z (m), vx, vy, vz (m/s)."""
    p = dict(format="text", COMMAND=f"'{command}'", OBJ_DATA="NO", MAKE_EPHEM="YES", EPHEM_TYPE="VECTORS", CENTER=f"'{center}'",
             START_TIME=f"'JD{a}'", STOP_TIME=f"'JD{b}'", STEP_SIZE=f"'{n}'", REF_PLANE="FRAME", REF_SYSTEM="ICRF", TIME_TYPE="TDB",
             OUT_UNITS="KM-S", CSV_FORMAT="YES", VEC_TABLE="2", VEC_CORR="NONE")
    t = get(API + "?" + urllib.parse.urlencode(p))
    if "$$SOE" not in t:
        raise SystemExit(t[:2000])
    rows = [l.split(",") for l in t.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines()]
    time.sleep(1)
    return np.array([[float(r[0])] + [1e3 * float(x) for x in r[2:8]] for r in rows])


def cached(path, make):
    if not os.path.exists(path):
        np.save(path, make())
    return np.load(path)


def fit_states(naif):
    k = len(INTERVALS)
    return np.concatenate([horizons(naif, "500@499", FROM + (TO - FROM) * i / k, FROM + (TO - FROM) * (i + 1) / k, n) for i, n in enumerate(INTERVALS)])


def check_states(naif):
    rng = np.random.default_rng(int(naif))
    days = [round(FROM + (TO - FROM) * (i + rng.random()) / 40, 3) for i in range(40)]
    return np.concatenate([horizons(naif, "500@499", a, a + 1.0, 37) for a in days])


def frame():
    mars = next(b for b in json.load(open(os.path.join(ROOT, "src/data/solar-system-j2000.json")))["bodies"] if b["id"] == "mars")
    p = np.array(mars["pole"])
    x = np.cross([0.0, 0.0, 1.0], p)
    x /= np.linalg.norm(x)
    return x, np.cross(p, x), p


class Path:
    """angles: per letter of ANGLES (turns, turns/day, turns/day^2); u, z: terms (multiples of the angles, power of T)."""

    def __init__(self, m):
        self.angles = [[0.0, 0.0, 0.0] for _ in ANGLES]
        self.angles[3] = [0.0, 350.891982443 / 360, 0.0]
        self.angles[4] = [0.0, 0.5240384 / 360, 0.0]
        self.u, self.z = [], []

    def args(self, d):
        return np.stack([2 * math.pi * (a + b * d + c * d * d) for a, b, c in self.angles])

    def basis(self, terms, d):
        a = self.args(d)
        return np.stack([np.exp(1j * (np.array(t[:5]) @ a)) * (d / 36525) ** t[5] for t in terms], 1)


def solve(b, y):
    return np.linalg.lstsq(b, y, rcond=None)[0]


CANDIDATES = np.array([(l, p, n, r, s) for l in range(-4, 6) for p in range(-3, 4) for n in range(-3, 4) for r in range(-4, 5) for s in range(-4, 5)
                       if abs(p) + abs(n) + abs(s) + abs(r) <= 5 and abs(p) + abs(n) <= 3 and not (r and abs(s) > 1)])


def pick(path, terms, y, d, upto, real):
    """Add terms, the largest in what is left of y first, until there are `upto`."""
    sub = slice(None, None, 4)
    e = np.exp(1j * (CANDIDATES @ path.args(d[sub])))
    T = (d / 36525)[sub]
    while len(terms) < upto:
        b = path.basis(terms, d)
        left = (y - b @ solve(b, y))[sub]
        once, times = np.abs(e.conj() @ left) / left.size, 0.8 * np.abs(e.conj() @ (left * T)) / np.sum(T * T)
        for i in np.argsort(-np.maximum(once, times)):
            c = tuple(int(v) for v in CANDIDATES[i])
            t = c + (0 if once[i] >= times[i] else 1,)
            if t not in terms and (not terms or c != terms[-1][:5]):
                break
        terms.append(t)
        if real and any(c) and tuple(-v for v in c) + t[5:] not in terms:
            terms.append(tuple(-v for v in c) + t[5:])


def improve_rates(path, u, z, d):
    """Newton steps on what the terms are not linear in: L's rate and acceleration, P's and N's rates."""
    for _ in range(4):
        bu, bz = path.basis(path.u, d), path.basis(path.z, d)
        xu, xz = solve(bu, u), solve(bz, z)
        columns, at = [], [(0, 1), (0, 2), (1, 1), (2, 1)]
        for i, j in at:
            h = 1e-6 / (d[-1] - d[0]) ** j
            path.angles[i][j] += h
            du, dz = (path.basis(path.u, d) @ xu - bu @ xu) / h, (path.basis(path.z, d) @ xz - bz @ xz) / h
            path.angles[i][j] -= h
            du, dz = du - bu @ solve(bu, du), dz - bz @ solve(bz, dz)
            columns.append(np.concatenate([du.real, du.imag, dz.real]))
        ru, rz = u - bu @ xu, z - bz @ xz
        scale = [np.linalg.norm(c) for c in columns]
        dx = solve(np.stack([c / s for c, s in zip(columns, scale)], 1), np.concatenate([ru.real, ru.imag, rz.real]))
        for (i, j), v, s in zip(at, dx, scale):
            path.angles[i][j] += v / s


def fit(m, states):
    x, y, p = frame()
    d, r = states[:, 0] - J2000, states[:, 1:4]
    u, z = r @ x + 1j * (r @ y), (r @ p).astype(complex)
    path = Path(m)
    s = slice(None, None, 9)
    ds = d[s]
    # First guesses: L from the direction, P and N as the strongest lines near exp(i (2 L - P)) in u and exp(i (L - N)) in z.
    n0 = m["longitude"] / 360
    c = np.polyfit(ds, np.unwrap(np.angle(u[s] * np.exp(-2j * math.pi * n0 * ds))) / (2 * math.pi), 2)
    path.angles[0] = [c[2], n0 + c[1], c[0]]
    lon = path.args(ds)[0]
    for i, sig, rate in ((1, u[s] * np.exp(-2j * lon), m["rates"][0]), (2, z[s] * np.exp(-1j * lon), m["rates"][1])):
        rates = (rate + np.linspace(-m["window"], m["window"], 2001)) / 360 / 365.25
        v = [np.mean(sig * np.exp(2j * math.pi * q * ds)) for q in rates]
        k = int(np.argmax(np.abs(v)))
        path.angles[i] = [-float(np.angle(v[k])) / (2 * math.pi), float(rates[k]), 0.0]
    path.u = [(1, 0, 0, 0, 0, 0), (2, -1, 0, 0, 0, 0), (0, 1, 0, 0, 0, 0), (0, 0, 0, 0, 0, 0)]
    path.z = [(1, 0, -1, 0, 0, 0), (-1, 0, 1, 0, 0, 0), (1, 0, 0, 0, 0, 0), (-1, 0, 0, 0, 0, 0), (0, 0, 0, 0, 0, 0)]
    for n in [6, 12, 20, 30, 45, 60]:
        n = min(n, m["terms"])
        improve_rates(path, u[s], z[s], ds)
        pick(path, path.u, u[s], ds, n, False)
        pick(path, path.z, z[s], ds, n, True)
    improve_rates(path, u[s], z[s], ds)
    q = slice(None, None, 2)
    path.cu, path.cz = solve(path.basis(path.u, d[q]), u[q]), solve(path.basis(path.z, d[q]), z[q])
    return path


def moon_text(id, m, gm, path):
    out = [f"moon {id} mars {gm!r} {m['fit'][0]} {m['fit'][1]}"]
    out += [f"angle {a} " + " ".join(repr(float(v)) for v in c) for a, c in zip(ANGLES, path.angles)]
    mm = lambda v: str(round(1e3 * float(v)))
    for i in np.argsort(-np.abs(path.cu), kind="stable"):
        out.append("u " + " ".join(str(v) for v in path.u[i]) + f" {mm(path.cu[i].real)} {mm(path.cu[i].imag)}")
    # A pair C exp(i A) + conj = Re(2 C exp(i A)): keep the one whose first multiple that is not 0 is positive.
    for i in np.argsort(-np.abs(path.cz), kind="stable"):
        t = path.z[i]
        lead = next((v for v in t[:5] if v), 0)
        if lead < 0:
            continue
        f = 2 if lead else 1
        out.append("z " + " ".join(str(v) for v in t) + f" {mm(f * path.cz[i].real)} {mm(f * path.cz[i].imag)}")
    return out


def read_text(lines, days):
    """The path as the file has it, at `days` from J2000 (rows of x, y, z, m): what is checked is what is shipped."""
    axes, angles, out = [], [], {}
    for l in lines:
        w = l.split()
        if not w or w[0] == "#":
            continue
        if w[0] == "axis":
            axes.append([float(v) for v in w[1:]])
        elif w[0] == "moon":
            id, angles = w[1], []
            out[id] = [np.zeros(len(days), complex), np.zeros(len(days))]
        elif w[0] == "angle":
            a, b, c = (float(v) for v in w[2:])
            angles.append(2 * math.pi * (a + b * days + c * days * days))
        else:
            k = [int(v) for v in w[1:]]
            e = (k[6] + 1j * k[7]) * 1e-3 * np.exp(1j * sum(n * a for n, a in zip(k, angles))) * (days / 36525) ** k[5]
            if w[0] == "u":
                out[id][0] += e
            else:
                out[id][1] += e.real
    x, y, p = (np.array(a) for a in axes)
    return {id: np.outer(u.real, x) + np.outer(u.imag, y) + np.outer(z, p) for id, (u, z) in out.items()}


def pole(model):
    """The IAU pole at J2000 (ICRF)."""
    ra, dec = model["ra"][0], model["dec"][0]
    for n in model.get("nut", []):
        ra += n["ra"] * math.sin(n["angle"][0] * DEG)
        dec += n["dec"] * math.cos(n["angle"][0] * DEG)
    return [math.cos(dec * DEG) * math.cos(ra * DEG), math.cos(dec * DEG) * math.sin(ra * DEG), math.sin(dec * DEG)]


def main():
    global ROOT
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", required=True)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    a = ap.parse_args()
    ROOT = a.out
    os.makedirs(a.cache, exist_ok=True)
    cmt = os.path.join(a.cache, "mar099.cmt")
    if not os.path.exists(cmt):
        open(cmt, "w").write(get(CMT))
    gms = {}
    for l in open(cmt):
        w = l.split()
        if len(w) > 3 and w[0] in ("Phobos", "Deimos") and w[1] in ("401", "402"):
            gms[w[0].lower()] = float(f"{float(w[2]) * 1e9:.10g}")
    rotation = json.load(open(os.path.join(ROOT, "src/data/iau-rotation.json")))["bodies"]
    mars = next(b for b in json.load(open(os.path.join(ROOT, "src/data/solar-system-j2000.json")))["bodies"] if b["id"] == "mars")
    lines = ["# The paths of Mars's moons about its center: scripts/fit-mars-moons.py writes this file and says what is in it (docs/mars-moons.md).",
             "# axis: x, y and z (Mars's pole at J2000) in ICRF. moon: id, planet, GM (m^3/s^2), days and degree of a segment of its series.",
             "# angle: turns, turns/day and turns/day^2 from J2000 TDB. u (x + i y) and z: multiples of the five angles, power of T (centuries),",
             "# then the real and imaginary part of the coefficient, mm."]
    lines += ["axis " + " ".join(repr(float(v)) for v in ax) for ax in frame()]
    fits, checks, bodies = {}, {}, []
    for id, m in MOONS.items():
        fits[id] = cached(os.path.join(a.cache, f"fit-{id}.npy"), lambda: fit_states(m["naif"]))
        checks[id] = cached(os.path.join(a.cache, f"check-{id}.npy"), lambda: check_states(m["naif"]))
        lines += moon_text(id, m, gms[id], fit(m, fits[id]))
        rel = horizons(m["naif"], "500@499", J2000, J2000 + 1, 1)[0, 1:]
        bodies.append(dict(id=id, name=m["name"], parent="mars", onPath=True, gm=gms[id], gmSource="NAIF mar099.cmt, Bodies on the File",
                           radius=m["radius"], referenceRadius=m["radius"], radiusSource="mean radius, IAU WGCCRE 2015 (Archinal et al. 2018)",
                           pole=pole(rotation[id]), state=[float(p + q) for p, q in zip(mars["state"], rel)]))
    with open(os.path.join(ROOT, "core/data/mars-moons.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(ROOT, "src/data/mars-moons.json"), "w") as f:
        json.dump(dict(source="scripts/fit-mars-moons.py: JPL Horizons (mar099), NAIF mar099.cmt, IAU WGCCRE 2015, pck00011", bodies=bodies), f, indent=1)
        f.write("\n")
    # Six instants of each of the check's days are enough to keep.
    keep = {id: c.reshape(40, 38, 7)[:, ::7].reshape(-1, 7) for id, c in checks.items()}
    with open(os.path.join(ROOT, "test/fixtures/horizons-mars-moons.json"), "w") as f:
        rows = {id: "[\n   " + ",\n   ".join(json.dumps([(r[0] - J2000) * 86400] + [round(float(v), 6) for v in r[1:]]) for r in c) + "\n  ]" for id, c in keep.items()}
        f.write('{\n "source": "JPL Horizons (mar099), geometric, relative to 500@499, ICRF: s from J2000 TDB, m, m/s. scripts/fit-mars-moons.py; not used in the fit",\n "states": {\n'
                + ",\n".join(f'  "{id}": {r}' for id, r in rows.items()) + "\n }\n}\n")
    for what, sets in (("fitted", fits), ("checked", checks)):
        for id, s in sets.items():
            d = s[:, 0] - J2000
            e = np.linalg.norm(read_text(lines, d)[id] - s[:, 1:4], axis=1)
            for name, w in (("1950-2100", (d > -18262.5) & (d < 36525)), ("1900-2150", d == d)):
                print(f"{id} {what} {name}: {w.sum()} instants, rms {math.sqrt(np.mean(e[w] ** 2)):.0f} m, 99% under {np.quantile(e[w], 0.99):.0f} m, worst {e[w].max():.0f} m")


main()
