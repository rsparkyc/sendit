#!/usr/bin/env python3
"""
The shapes of Phobos and Deimos, for drawing them (src/app/moon-shapes.ts), and the map of Deimos.

Usage:  python3 -I scripts/make-moon-shapes.py <download-dir> [<repo root>]
        python3 -I scripts/make-planet-textures.py <download-dir> src/assets/planets phobos deimos   (after it)

Writes:
  <root>/src/data/moon-shapes.json   radii on a grid of latitude and east longitude, one byte each
  <download-dir>/pds/deimos.png      Thomas's mosaic, decoded, for make-planet-textures.py

<download-dir>/pds holds, from NASA's Planetary Data System (Small Bodies Node; src/assets/planets/CREDITS.md):
  phobos_quad64q.tab   https://sbnarchive.psi.edu/pds4/non_mission/gaskell.phobos.shape-model/data/
  m2deimos.tab, m2deimosm.fit, m1phobos.tab
                       https://sbnarchive.psi.edu/pds4/non_mission/ast-sat.thomas.shape-models_V1_0/data/
They are treated as untrusted data: read as numbers only.

Longitudes. Gaskell's vertices are x, y, z with x through the prime meridian: east longitudes. Thomas's tables count longitude
WEST, which their labels do not say: his Phobos (m1phobos.tab) is 0.17 km rms from Gaskell's read so, and 0.62 km read eastward, and the
label of Deimos calls 200 to 355 degrees uncertain, which is west where his mosaic is blurred. The mosaic has east to the right (the
crater Swift, 1.8 E, lies to the right of Voltaire, 3.5 W). This script checks the first of these and stops if it does not hold.
"""
import base64
import json
import os
import sys

import numpy as np
from PIL import Image


def direction(lat, lon):
    lat, lon = np.radians(lat), np.radians(lon)
    return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat) * np.ones_like(lon)], -1)


def sphere_grid(step):
    lat = np.arange(-90, 90 + step / 2, step)
    lon = np.arange(0, 360 - step / 2, step)
    return lat, lon


def from_vertices(v, step, blur):
    """Radii of a star-shaped cloud of vertices on a grid: the mean of those near each direction, weighted by a Gaussian of `blur` deg."""
    r = np.linalg.norm(v, axis=1)
    u = v / r[:, None]
    lat, lon = sphere_grid(step)
    out = np.zeros((len(lat), len(lon)))
    for i, la in enumerate(lat):
        a2 = 2 * (1 - np.clip(direction(la, lon) @ u.T, -1, 1))  # angle squared, small angles
        w = np.exp(-a2 / (2 * np.radians(blur) ** 2))
        out[i] = (w @ r) / w.sum(1)
    out[0], out[-1] = out[0].mean(), out[-1].mean()  # a pole is one point
    return out


def thomas(path, west):
    """His table (latitude, longitude, radius), with 0 and 360 both in it, as rows of latitude and columns of east longitude."""
    t = np.loadtxt(path)
    n = len(np.unique(t[:, 1]))
    g = t[:, 2].reshape(-1, n)[:, :-1]
    return np.roll(g[:, ::-1], 1, axis=1) if west else g


def pack(g):
    lo, hi = float(g.min()), float(g.max())
    b = np.rint((g - lo) / (hi - lo) * 255).astype(np.uint8)
    # Radii in m: from + byte * step.
    return {'rows': g.shape[0], 'columns': g.shape[1], 'from': round(lo * 1000, 1), 'step': round((hi - lo) * 1000 / 255, 4),
            'radii': base64.b64encode(b.tobytes()).decode()}


def main():
    src = os.path.join(sys.argv[1], 'pds')
    root = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
    v = np.loadtxt(os.path.join(src, 'phobos_quad64q.tab'), skiprows=1)
    phobos = from_vertices(v, 2.5, 0.9)

    # Thomas's longitudes: which way?
    path = os.path.join(src, 'm1phobos.tab')
    coarse = from_vertices(v, 2.0, 0.9)
    weight = np.cos(np.radians(sphere_grid(2.0)[0]))[:, None]
    rms = [float(np.sqrt((weight * (thomas(path, west) - coarse) ** 2).sum() / (weight.sum() * coarse.shape[1]))) for west in (False, True)]
    print(f"Thomas's Phobos against Gaskell's: {rms[0]:.2f} km rms read eastward, {rms[1]:.2f} km read westward")
    if not rms[1] < 0.5 * rms[0]:
        sys.exit('his longitudes are not west after all')
    deimos = thomas(os.path.join(src, 'm2deimos.tab'), True)

    out = {}
    for name, g, mean in (('phobos', phobos, 11.08), ('deimos', deimos, 6.2)):
        out[name] = pack(g)
        w = np.cos(np.linspace(-np.pi / 2, np.pi / 2, g.shape[0]))[:, None]
        rms = np.sqrt((w * (g - mean) ** 2).sum() / (w.sum() * g.shape[1]))
        print(f'{name}: radii {g.min():.2f} to {g.max():.2f} km, {g.min() - mean:+.2f} to {g.max() - mean:+.2f} km from the mean radius {mean}, {rms:.2f} km rms')
    path = os.path.join(root, 'src/data/moon-shapes.json')
    with open(path, 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print(f'{os.path.getsize(path)} bytes in {path}')

    fits = open(os.path.join(src, 'm2deimosm.fit'), 'rb').read()
    a = np.frombuffer(fits, np.uint8, 720 * 1440, 2880).reshape(720, 1440)
    Image.fromarray(a).save(os.path.join(src, 'deimos.png'))


if __name__ == '__main__':
    main()
