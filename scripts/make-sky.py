"""Build the sky assets (src/assets/sky/) from two NASA products; sources and licenses: src/assets/sky/CREDITS.md.

Usage: python3 -I scripts/make-sky.py <sky2kv5.dat> <starmap_8k.tif> <out-dir>     (needs numpy, scipy, Pillow)

Both inputs are treated as data only (fixed-width text, an image).

stars.bin: every SKY2000 star with V <= 6.5, brightest first, 6 bytes each, little-endian:
  u16 right ascension (x 65536 / 360 deg), i16 declination (x 32767 / 90 deg), u8 (V + 2) * 25, u8 (B-V + 0.5) * 100.
  J2000 (ICRF). Quantized to about 20 arcsec, a tenth of a screen pixel at the app's 50 deg field of view.

milky-way.webp: equirectangular ICRF map of the diffuse light only. u = right ascension / 360 (increasing to the
  right), top row = north pole. The 2012 Deep Star Map plots individual stars, so the glow is recovered by clipping
  each pixel to just above the local median (drops the resolved stars, which the app draws itself) and smoothing
  by 0.3 deg. Luminance only: the map's faint color does not survive 8 bits and WebP without blotches. This is done on cube faces, where a star is round at every declination; so no streaks at the poles.
  A constant floor (the darkest parts of the sky) is subtracted and the rest scaled to 0-255. Nothing is painted in.
"""
import os, sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

Image.MAX_IMAGE_PIXELS = None
MAG_LIMIT = 6.5


def stars(path, out):
    rows = []
    for l in open(path, encoding='latin1'):
        v = l[232:238].strip() or l[238:243].strip()  # observed, else derived, V
        if not v or float(v) > MAG_LIMIT:
            continue
        ra = 15 * (int(l[118:120]) + int(l[120:122]) / 60 + float(l[122:129]) / 3600)
        dec = int(l[130:132]) + int(l[132:134]) / 60 + float(l[134:140]) / 3600
        dec = -dec if l[129] == '-' else dec
        bv = float(l[258:264]) if l[258:264].strip() else 0.5  # no color measured: near white
        rows.append((float(v), ra, dec, bv, l[248] == 'b'))
    rows.sort()
    a = np.array([r[:4] for r in rows])
    blended = np.array([r[4] for r in rows])
    r, d = np.radians(a[:, 1]), np.radians(a[:, 2])
    xyz = np.stack([np.cos(d) * np.cos(r), np.cos(d) * np.sin(r), np.sin(d)], 1)
    keep = np.ones(len(a), bool)
    for i in np.nonzero(blended)[0]:  # a blended magnitude already includes the companions: don't draw them twice
        near = np.linalg.norm(xyz - xyz[i], axis=1) < np.radians(30 / 3600)
        near[: i + 1] = False
        keep &= ~near
    a = a[keep]
    rec = np.zeros(len(a), dtype=[('ra', '<u2'), ('dec', '<i2'), ('mag', 'u1'), ('bv', 'u1')])
    rec['ra'] = np.round(a[:, 1] / 360 * 65536).astype(int) % 65536
    rec['dec'] = np.round(a[:, 2] / 90 * 32767)
    rec['mag'] = np.clip(np.round((a[:, 0] + 2) * 25), 0, 255)
    rec['bv'] = np.clip(np.round((a[:, 3] + 0.5) * 100), 0, 255)
    rec.tofile(out)
    print(len(a), 'stars', os.path.getsize(out), 'bytes')


# Cube faces: (forward, right, up) in ICRF.
FACES = [((1, 0, 0), (0, 1, 0), (0, 0, 1)), ((-1, 0, 0), (0, -1, 0), (0, 0, 1)), ((0, 1, 0), (-1, 0, 0), (0, 0, 1)),
         ((0, -1, 0), (1, 0, 0), (0, 0, 1)), ((0, 0, 1), (0, 1, 0), (-1, 0, 0)), ((0, 0, -1), (0, 1, 0), (1, 0, 0))]


def milky_way(path, out, n=1400, width=2048, quality=93):
    src = np.asarray(Image.open(path).convert('RGB')).mean(-1).astype(np.float32)
    H, W = src.shape
    half = 1.12  # tangent half-width: a margin past the 90 deg face so filters never see an edge
    px = np.degrees(2 * half / n)
    g = (np.arange(n) + 0.5) / n * 2 * half - half
    X, Y = np.meshgrid(g, g)
    faces = []
    for f, r, u in FACES:
        d = np.array(f)[:, None, None] + np.array(r)[:, None, None] * X + np.array(u)[:, None, None] * Y
        d = d / np.linalg.norm(d, axis=0)
        ra, dec = np.degrees(np.arctan2(d[1], d[0])), np.degrees(np.arcsin(d[2]))
        sx = (0.5 - ra / 360) * W - 0.5  # source: RA 0h at the center, increasing to the left
        sy = (0.5 - dec / 180) * H - 0.5
        v = ndi.map_coordinates(src, [sy, sx], output=np.float32, order=1, mode='grid-wrap')
        med = ndi.median_filter(v[::2, ::2], size=int(round(1.0 / px / 2)) | 1)
        med = np.repeat(np.repeat(med, 2, 0), 2, 1)[:n, :n]
        faces.append(ndi.gaussian_filter(np.minimum(v, med + 2), 0.3 / px))
    h = width // 2
    ra = np.radians((np.arange(width) + 0.5) / width * 360)
    dec = np.radians(90 - (np.arange(h) + 0.5) / h * 180)
    R, D = np.meshgrid(ra, dec)
    d = np.stack([np.cos(D) * np.cos(R), np.cos(D) * np.sin(R), np.sin(D)])
    acc, wt = np.zeros((h, width)), np.zeros((h, width))
    for (f, r, u), face in zip(FACES, faces):
        z = np.tensordot(f, d, 1)
        ok = z > 0.3
        zz = np.where(ok, z, 1)
        x, y = np.tensordot(r, d, 1) / zz, np.tensordot(u, d, 1) / zz
        # Full weight inside the face, fading to 0 in the margin: faces blend instead of meeting at an edge.
        w = np.where(ok, np.clip((1.08 - np.maximum(abs(x), abs(y))) / 0.16, 0, 1), 0)
        acc += w * ndi.map_coordinates(face, [(y + half) / (2 * half) * n - 0.5, (x + half) / (2 * half) * n - 0.5], order=1, mode='nearest')
        wt += w
    area = np.cos(dec)[:, None] * np.ones(width)
    lum = acc / wt
    o = np.argsort(lum, axis=None)
    cum = np.cumsum(area.ravel()[o])
    q = lambda p: lum.ravel()[o][np.searchsorted(cum, p * cum[-1])]
    print('glow percentiles', [round(float(q(p)), 2) for p in (0.01, 0.1, 0.3, 0.5, 0.8, 0.95, 0.99, 0.999)])
    dark = lum <= q(0.2)
    floor = np.average(lum[dark], weights=area[dark])
    print('brightest', round(float(lum.max()), 2))
    m = np.clip((lum - floor) / (lum.max() - floor), 0, 1)  # to the maximum: clipping leaves flat patches
    Image.fromarray(np.round(m * 255).astype(np.uint8)).save(out, 'WEBP', quality=quality, method=6)
    print(out, os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    sky2k, starmap, dest = sys.argv[1:4]
    stars(sky2k, os.path.join(dest, 'stars.bin'))
    milky_way(starmap, os.path.join(dest, 'milky-way.webp'))
