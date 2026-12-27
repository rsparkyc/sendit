#!/usr/bin/env python3
"""The gravity coefficients of Earth, Mars, Venus and Mercury for the core (docs/planet-gravity.md: sources, frames, degrees).

  python3 -I scripts/make-planet-gravity.py <planet> <field file> [degree] > core/data/<planet>-gravity.txt

  earth    EGM2008, tide free (Pavlis et al. 2012, doi:10.1029/2011JB008916), as ICGEM's EGM2008.gfc
  mars     MRO120G (Konopliv et al. 2026, doi:10.3847/PSJ/ae9ba7), PDS jgmro_120g_sha.tab
  venus    MGNP180U (Konopliv et al. 1999, doi:10.1006/icar.1999.6086), PDS shgj180u.a01
  mercury  MESS160A (Konopliv et al. 2020, doi:10.1016/j.icarus.2019.07.020), PDS jgmess_160a_sha.tab

The output is part of the physics: a different one is a physics release. Its form is make-lunar-gravity.py's, whole numbers.

What it changes, so that the acceleration in the engine is the file's:
- Scale. Coefficients are multiplied by GM_file / GM_engine * (R_file / R_engine)^n.
- Frame. The field is turned about the pole from the file's prime meridian to the engine's (TURN).
- Tapers. Degree n fades out from where its rms acceleration over the sphere falls to 1e-12 m/s^2, over a quarter of that
  radius, never farther out than the degree below. Earth's degrees 2 to 4 keep the older field's radii, 114 and 142.5.

Only + - * / and sqrt, no libraries: the same output on every machine.
"""
import sys
from math import sqrt

UNIT = 10**13
ARCSEC = 3.141592653589793 / 180 / 3600
# Engine GM (km^3/s^2) and radius (km), src/data/solar-system-j2000.json; degree; turn of the file's frame about the pole,
# arcsec eastward in the engine's.
PLANETS = {
    "earth": ("EGM2008 (tide free)", 398600.43550702256, 6378.1366, 18, 0.0),
    "mars": ("MRO120G", 42828.3758157561, 3396.0, 18, -4.28),
    "venus": ("MGNP180U", 324858.592, 6051.8, 18, 0.0),
    "mercury": ("MESS160A", 22031.8685514, 2440.0, 16, 610.9),
}


def read(path, degree):
    """Reference radius (km), GM (km^3/s^2) and the fully normalized coefficients."""
    c, radius, gm = {}, None, None
    with open(path, "r", encoding="latin-1") as f:
        if path.endswith(".gfc"):
            for line in f:
                p = line.split()
                if len(p) < 2:
                    continue
                if p[0] == "earth_gravity_constant":
                    gm = float(p[1]) / 1e9
                elif p[0] == "radius":
                    radius = float(p[1]) / 1e3
                elif p[0] == "norm" and p[1] != "fully_normalized":
                    sys.exit("expected normalized coefficients")
                elif p[0] in ("gfc", "gfct") and len(p) >= 5:
                    if int(p[1]) > degree:
                        break
                    c[int(p[1]), int(p[2])] = tuple(float(x.lower().replace("d", "e")) for x in p[3:5])
        else:
            for line in f:
                p = line.split(",")
                if radius is None:
                    if len(p) >= 8:
                        radius, gm = float(p[0].split()[-1]), float(p[1])  # Venus: after a marker
                        if int(p[5]) != 1:
                            sys.exit("expected normalized coefficients")
                elif len(p) >= 6:
                    if int(p[0]) > degree:
                        break
                    c[int(p[0]), int(p[1])] = (float(p[2]), float(p[3]))
    for n in range(2, degree + 1):
        for m in range(n + 1):
            if (n, m) not in c:
                sys.exit(f"term ({n}, {m}) is missing: download more of the file")
    return radius, gm, c


def sincos(x):
    """By series: |x| is below 0.5."""
    s = c = 0.0
    term = 1.0
    for k in range(30):
        if k % 2 == 0:
            c += term if k % 4 == 0 else -term
        else:
            s += term if k % 4 == 1 else -term
        term *= x / (k + 1)
    return s, c


def cutoff(n, row, gm, radius, below):
    """Where degree n's rms acceleration falls to 1e-12 m/s^2, in radii, at most `below`."""
    power = sqrt(sum(c * c + s * s for c, s in row))
    a0 = gm * 1e9 / (radius * 1000) ** 2 * (n + 1) * power
    lo, hi = 1.0, 1e4
    for _ in range(80):
        x = 0.5 * (lo + hi)
        a = a0 / (x * x)
        for _ in range(n):
            a /= x
        if a > 1e-12:
            lo = x
        else:
            hi = x
    return min(lo, below)


def main():
    planet = sys.argv[1]
    name, gm, radius, degree, turn = PLANETS[planet]
    if len(sys.argv) > 3:
        degree = int(sys.argv[3])
    file_radius, file_gm, c = read(sys.argv[2], degree)
    print(f"# {planet.capitalize()}'s gravity field to degree {degree}, {name}: scripts/make-planet-gravity.py.")
    print("# Never edited by hand. n r_in r_out C(n,0) C(n,1) S(n,1) ...")
    print(f"radius {radius * 1000:.1f}")
    print(f"unit {UNIT}")
    scale = file_gm / gm
    ratio = file_radius / radius
    r_in = 1e4
    for n in range(2, degree + 1):
        f = scale
        for _ in range(n):
            f *= ratio
        row = []
        for m in range(n + 1):
            a, b = c[n, m]
            s, k = sincos(m * turn * ARCSEC)
            row.append((f * (a * k - b * s), f * (a * s + b * k)))
        own = [(0.0, 0.0)] + row[1:] if planet == "mars" and n == 2 else row  # the engine flies Mars's J2 at any distance
        r_in = 114.0 if planet == "earth" and n <= 4 else cutoff(n, own, gm, radius, r_in)
        v = [n, round(r_in * radius * 1000), round(r_in * 1.25 * radius * 1000), round(row[0][0] * UNIT)]
        for a, b in row[1:]:
            v += [round(a * UNIT), round(b * UNIT)]
        print(*v)


main()
