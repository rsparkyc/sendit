#!/usr/bin/env python3
"""The Moon's gravity coefficients for the core, from the GRAIL field GRGM660PRIM (issue #281).

Source (not checked in; the first 122 * (2 + (N+1)(N+2)/2) bytes cover degree N):
  https://pds-geosciences.wustl.edu/grail/grail-l-lgrs-5-rdr-v1/grail_1001/shadr/gggrx_0660pm_sha.tab
  (label: gggrx_0660pm_sha.lbl; Lemoine et al. 2013, doi:10.1002/jgre.20118)

  curl -r 0-2799999 -o <empty dir>/field.tab <source>
  python3 -I scripts/make-lunar-gravity.py <empty dir>/field.tab <degree> <output.txt> [--frame pa]

What it changes:
- Scale. The file has GM 4902.799806931690 km^3/s^2 and radius 1738.0 km; the engine DE440's GM_MOON and AM (1738.0 km).
  Each coefficient is multiplied by GM_file/GM_DE440 * (R_file/R_DE440)^n, so the acceleration is the file's.
- Frame. The file is in the principal-axis frame of DE421 (label). The engine turns the Moon with the IAU model, whose
  axes are the mean-Earth ones: 68 arcsec about z and 79 about y away (about 880 m on the surface). The coefficients are
  turned into the mean-Earth frame with NAIF's constants for DE421 (moon_080317.tf, MOON_ME: 67.92", 78.56", 0.30"
  about z, y, x). Such a turn mixes only orders of one degree, so it is exact at every degree. --frame pa leaves it out.

Output: "radius <m>", then one line "n m C S" per term from (2, 0), fully (4 pi) normalized, 17 digits.
Only + - * / and sqrt, no libraries: the same output on every machine.
"""
import sys
from math import sqrt

GM_DE440 = 4902.800118457549  # km^3/s^2, src/data/solar-system-j2000.json (GM_MOON)
R_DE440 = 1738.0  # km, AM
ARCSEC = 3.141592653589793 / 180 / 3600
ANGLES = (0.30 * ARCSEC, 78.56 * ARCSEC, 67.92 * ARCSEC)  # about x, y, z: applied z first, then y, then x


def read(path, degree):
    with open(path, "r", encoding="ascii") as f:
        h = f.readline().split(",")
        radius, gm, norm = float(h[0]), float(h[1]), int(h[5])
        if norm != 1:
            sys.exit("expected normalized coefficients")
        c = {}
        for line in f:
            p = line.split(",")
            if len(p) < 4 or int(p[0]) > degree:
                break
            c[int(p[0]), int(p[1])] = (float(p[2]), float(p[3]))
    for n in range(2, degree + 1):
        for m in range(n + 1):
            if (n, m) not in c:
                sys.exit(f"term ({n}, {m}) is missing: download more of the file")
    return radius, gm, c


def generator(n, k, axis):
    """-i L_axis k for the complex coefficients k[m + n] of the orthonormal Y_nm (Condon-Shortley)."""
    out = [0j] * (2 * n + 1)
    for m in range(-n, n + 1):
        v = k[m + n]
        if axis == 2:
            out[m + n] += -1j * m * v
            continue
        up = sqrt(n * (n + 1) - m * (m + 1)) * v  # L+ to m + 1
        down = sqrt(n * (n + 1) - m * (m - 1)) * v  # L- to m - 1
        if m < n:
            out[m + 1 + n] += -0.5j * up if axis == 0 else -0.5 * up
        if m > -n:
            out[m - 1 + n] += -0.5j * down if axis == 0 else 0.5 * down
    return out


def turn(n, row, angles):
    """The degree-n field f as f'(x) = f(Q^-1 x), Q = Rx(ax) Ry(ay) Rz(az) (active turns)."""
    s2 = sqrt(2.0)
    k = [0j] * (2 * n + 1)
    k[n] = complex(row[0][0], 0.0)
    for m in range(1, n + 1):
        c, s = row[m]
        k[n + m] = (-1) ** m * complex(c, -s) / s2
        k[n - m] = complex(c, s) / s2
    for axis in (2, 1, 0):
        term = k
        for j in range(1, 40):  # exp(angle * generator); angle * n is below 0.1
            term = [angles[axis] / j * v for v in generator(n, term, axis)]
            k = [a + b for a, b in zip(k, term)]
    return [(k[n].real, 0.0)] + [(k[n - m].real * s2, k[n - m].imag * s2) for m in range(1, n + 1)]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    pa = "--frame" in sys.argv
    if pa:
        args.remove("pa")
    path, degree, out = args[0], int(args[1]), args[2]
    radius, gm, c = read(path, degree)
    lines = [f"radius {R_DE440 * 1000!r}"]
    scale = gm / GM_DE440
    ratio = radius / R_DE440
    for n in range(2, degree + 1):
        f = scale
        for _ in range(n):
            f *= ratio
        row = [(f * c[n, m][0], f * c[n, m][1]) for m in range(n + 1)]
        if not pa:
            row = turn(n, row, ANGLES)
        lines += [f"{n} {m} {a!r} {b!r}" for m, (a, b) in enumerate(row)]
    with open(out, "w", encoding="ascii") as f:
        f.write("\n".join(lines) + "\n")


main()
