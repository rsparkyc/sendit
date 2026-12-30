"""Combine Hubble OPAL maps of Uranus into the global color map that make-planet-textures.py reads.

Usage: python3 -I scripts/make-uranus-map.py fetch|make <download-dir>     # writes <download-dir>/opal/uranus.png

Source: Outer Planet Atmospheres Legacy (OPAL), Uranus, Cycle 22, second rotation (November 9, 2014), WFC3/UVIS
global maps, 721 x 361 at 2 pixels per degree, already corrected for limb darkening (F845M is not). CC BY 4.0 (stated
in each FITS header and at https://archive.stsci.edu/hlsp/opal); credit NASA, ESA, A.A. Simon, M.H. Wong, DOI
10.17909/T9G593. Of the yearly maps this one shows the most: Hubble then looked from 28 deg north, so it reaches
further south than the later ones, and there were bright clouds.

Orientation: row 0 is +90 deg (IAU north; Voyager 2 saw the other pole), columns run east from 0 deg (the product's
readme: "left edge = 0 deg E. longitude, increasing to the right"). Checked against SPICE: the centers of the frames
that make up the maps lie at the IAU east longitudes that faced Earth when they were taken (within a few degrees
in 2014 to 2017, within 0.3 deg in 2023 to 2026, when the readme counts longitude the other way). Latitudes are planetographic and are converted to planetocentric.

Color: F658N, F547M and F467M as red, green and blue, in reflectance (I/F) with one common scale, so the hue is the
measured one; brightness is then multiplied by a power (NEAR_IR) of F845M, near infrared, over its mean, where bands
and clouds stand out. Compact spots in
F658N that F845M does not show (cosmic ray hits, or unexplained) are replaced by the mean of their latitude.
Contrast about the mean is then raised (CONTRAST). South of what Hubble could see the map goes over smoothly to
one flat color, the mean of the southernmost good latitudes. Nothing is drawn in.
"""
import os, sys, urllib.request

import numpy as np
from PIL import Image, ImageFilter

URL = 'https://archive.stsci.edu/hlsps/opal/cycle22/uranus/'
NAME = 'hlsp_opal_hst_wfc3-uvis_uranus-2014b_{}_v1_globalmap.fits'
# I/F per map unit, from the product's readme.
SCALE = {'f658n': 0.00127, 'f547m': 0.00260, 'f467m': 0.00325, 'f845m': 0.00047}
NEAR_IR = 0.3  # exponent of F845M in the brightness
CONTRAST = 1.6
FADE = (-22.0, -8.0)  # planetocentric latitude: flat color below the first, Hubble's map above the second
BRIGHT = 0.62  # reflectance (I/F, after the common scale) the mean green is put at
W, H = 1024, 512


def read(path):
    """The one image of a simple FITS file (32-bit floats)."""
    b = open(path, 'rb').read()
    cards, n = {}, 0
    while 'END' not in cards:
        for i in range(n, n + 2880, 80):
            c = b[i:i + 80].decode('ascii', 'replace')
            cards[c[:8].strip()] = c[10:].split('/')[0].strip()
        n += 2880
    assert cards['BITPIX'] == '-32'
    h, w = int(cards['NAXIS2']), int(cards['NAXIS1'])
    return np.frombuffer(b, '>f4', w * h, n).reshape(h, w).astype(float)


def srgb(x):
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.maximum(x, 1e-9) ** (1 / 2.4) - 0.055)


def main():
    mode, d = sys.argv[1], sys.argv[2] + '/opal'
    os.makedirs(d, exist_ok=True)
    if mode == 'fetch':
        for f in SCALE:
            p = f'{d}/{NAME.format(f)}'
            if not os.path.exists(p):
                r = urllib.request.Request(URL + NAME.format(f), headers={'User-Agent': 'texture-build/1.0'})
                open(p, 'wb').write(urllib.request.urlopen(r, timeout=120).read())
        return
    lat = 90 - (np.arange(H) + 0.5) / H * 180
    graphic = np.degrees(np.arctan(np.tan(np.radians(lat)) * (25559 / 24973) ** 2))
    row, col = (90 - graphic) * 2, (np.arange(W) + 0.5) / W * 720  # map column c is c / 2 deg east; 720 = 0
    r0, c0 = np.clip(np.floor(row).astype(int), 0, 359), np.floor(col).astype(int)
    fr, fc = (row - r0)[:, None], (col - c0)[None, :]
    band = {}
    for f, s in SCALE.items():
        a = read(f'{d}/{NAME.format(f)}') * s
        at = lambda i, j: a[i][:, j]
        band[f] = (at(r0, c0) * (1 - fc) + at(r0, c0 + 1) * fc) * (1 - fr) + (at(r0 + 1, c0) * (1 - fc) + at(r0 + 1, c0 + 1) * fc) * fr
    over = lambda f: band[f] / np.maximum(np.median(band[f], axis=1, keepdims=True), 1e-6)
    spot = (over('f658n') > 1.03) & (over('f845m') < 1.02)
    spot = np.asarray(Image.fromarray(np.uint8(spot * 255)).filter(ImageFilter.MaxFilter(9))) > 0
    band['f658n'] = np.where(spot & (lat[:, None] > FADE[1]), np.median(band['f658n'], axis=1, keepdims=True), band['f658n'])
    good = (lat > FADE[1])[:, None] * np.cos(np.radians(lat))[:, None] * np.ones((H, W))
    mean = lambda x: (x * good).sum() / good.sum()
    rgb = np.stack([band['f658n'], band['f547m'], band['f467m']], -1)
    rgb *= (np.maximum(band['f845m'], 1e-6) / mean(band['f845m']))[..., None] ** NEAR_IR
    rgb *= BRIGHT / mean(band['f547m'])
    edge = (lat > FADE[1]) & (lat < FADE[1] + 6)
    flat = rgb[edge].mean((0, 1))
    t = np.clip((lat - FADE[0]) / (FADE[1] - FADE[0]), 0, 1)
    t = (t * t * (3 - 2 * t))[:, None, None]
    rgb = np.where(t > 0, rgb * t, 0) + flat * (1 - t)
    v = srgb(np.clip(rgb, 0, 1))
    m = np.array([mean(v[..., k]) for k in range(3)])
    v = np.clip(m + CONTRAST * (v - m), 0, 1)
    print('mean color', np.rint(m * 255), 'flat south', np.rint(v[-1, 0] * 255), 'pole', np.rint(v[3].mean(0) * 255))
    print(f'Hubble covers {100 * (1 - np.sin(np.radians(sum(FADE) / 2))) / 2:.0f}% of the surface')
    Image.fromarray(np.uint8(np.rint(v * 255))).save(f'{d}/uranus.png')


main()
