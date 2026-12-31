"""Project Voyager 2 images of Uranus's five large moons into global maps for make-planet-textures.py.

Usage (in a virtual environment outside the repository: pip install numpy scipy pillow spiceypy):
  python3 -I scripts/make-uranian-moon-maps.py fetch <download-dir>             # images, kernels, feature names
  python3 -I scripts/make-uranian-moon-maps.py make  <download-dir> [moon ...]  # <download-dir>/voyager/<moon>.png

No global map of these moons with clear redistribution terms exists (src/assets/planets/CREDITS.md), so this makes
them from NASA's images of January 1986: the geometrically corrected, calibrated (GEOMED) narrow-angle
products in NASA's PDS Ring-Moon Systems Node. Downloads are only parsed as numbers, never executed.

GEOMETRY. Positions, body orientation (IAU, pck00011, the constants of src/data/iau-rotation.json) and the
camera's orientation are from SPICE kernels. The pointing kernel is good in roll but off by up to ~300 pixels in
aim, so for each frame the aim is solved: first by matching the lit disc (masked cross-correlation with a shaded
ellipsoid), then, where a frame overlaps a better placed one, by matching surface detail (aim and roll). The roll
found that way is printed: near zero, it confirms that the orientation, handedness included, comes from the
kernels and not from a fit.

OUTPUT. 2048 x 1024, left edge 0 deg east, east to the right, planetocentric, IAU north up. Each frame is divided by
a disc-shading function (lunar-Lambert, one weight fitted per frame), leveled and its shadows softened near the
terminator, scaled to its overlap with the frames before it, and laid over them where it is the sharper view, fading
out toward the terminator, the limb and the frame's edge. Ground never imaged in light gets one flat tone, the mean of the imaged ground, and the map fades into it over
the last degrees before the terminator. Nothing is painted, mirrored or synthesized. Contrast
about the mean is raised by CONTRAST. The mean brightness is the moon's geometric albedo (ALBEDO), encoded as sRGB.
"""
import hashlib, io, os, re, sys, urllib.request, zipfile

W, H = 2048, 1024
PIXEL = 7.8586e-6  # rad per GEOMED pixel: 84.8214 pixels/mm, focal length 1500.19 mm (Voyager 2 narrow-angle)

PDS = 'https://pds-rings.seti.org/holdings/volumes/VGISS_7xxx'
NAIF = 'https://naif.jpl.nasa.gov/pub/naif'
KERNELS = [
    f'{NAIF}/generic_kernels/lsk/naif0012.tls',
    f'{NAIF}/generic_kernels/pck/pck00011.tpc',
    f'{NAIF}/VOYAGER/kernels/sclk/vg200051.tsc',
    f'{NAIF}/VOYAGER/kernels/fk/vg2_v02.tf',
    f'{NAIF}/VOYAGER/kernels/spk/vgr2.ura182.bsp',
    'https://pds-rings.seti.org/voyager/ck/vg2_ura_version1_type1_iss_sedr.bc',
]
NAMES = 'https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/{}_nomenclature_center_pts.kmz'

# Frames in the order they are placed. The first is placed by its disc alone; 'match' ones are then matched to the
# detail of those before them ('wide': over a wider search, for a frame with hardly any limb); 'disc' ones are distant views (tens of pixels across) of longitudes seen no closer.
FRAMES = {
    'miranda': [('C2684409', 'disc'), ('C2684614', 'match'), ('C2684611', 'match'), ('C2684626', 'match'),
                ('C2684620', 'match'), ('C2684617', 'match'), ('C2684629', 'wide')],
    'ariel': [('C2684338', 'disc'), ('C2684535', 'match'), ('C2684533', 'match'), ('C2684537', 'match'),
              ('C2684539', 'match'), ('C2681749', 'disc'), ('C2679746', 'disc')],
    'umbriel': [('C2682551', 'disc'), ('C2682545', 'match'), ('C2684006', 'match'), ('C2684004', 'match'),
                ('C2679722', 'disc')],
    'titania': [('C2683651', 'disc'), ('C2683649', 'match'), ('C2684315', 'match'), ('C2684313', 'match'),
                ('C2683039', 'match'), ('C2682524', 'match')],
    'oberon': [('C2683625', 'disc'), ('C2683623', 'match'), ('C2680904', 'disc'), ('C2678711', 'disc')],
}
VOLUME = {'C2678711': 5, 'C2679722': 5, 'C2679746': 5}  # VGISS_7205; the rest are in VGISS_7206
# Visual geometric albedo: NASA NSSDC Uranian Satellite Fact Sheet.
ALBEDO = {'miranda': 0.32, 'ariel': 0.39, 'umbriel': 0.21, 'titania': 0.27, 'oberon': 0.23}
# Incidence angles over which the map fades out before the terminator; Umbriel's one bright mark (Wunda) lies close to it.
FADE = {'umbriel': (88, 77)}
CONTRAST = 1.4  # of the reflectance about its mean, so that the detail reads at a small size


def get(url, path):
    if os.path.exists(path) and os.path.getsize(path):
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    req = urllib.request.Request(url, headers={'User-Agent': 'texture-build/1.0'})
    data = urllib.request.urlopen(req, timeout=120).read()
    open(path, 'wb').write(data)
    print(f'{hashlib.sha256(data).hexdigest()}  {os.path.basename(path)}')


def fetch(d):
    for u in KERNELS:
        get(u, f'{d}/kernels/{os.path.basename(u)}')
    for moon, frames in FRAMES.items():
        for f, _ in frames:
            for ext in ('LBL', 'IMG'):
                get(f'{PDS}/VGISS_720{VOLUME.get(f, 6)}/DATA/{f[:6]}XX/{f}_GEOMED.{ext}', f'{d}/images/{f}_GEOMED.{ext}')
        get(NAMES.format(moon.upper()), f'{d}/names/{moon}.kmz')


if __name__ == '__main__' and sys.argv[1:2] == ['fetch']:
    fetch(sys.argv[2])
    sys.exit()

import numpy as np
import spiceypy as sp
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.optimize import minimize


def ramp(x, a, b):
    """0 at a, 1 at b, smooth between (a may be above b)."""
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


class Frame:
    def __init__(self, d, name):
        self.name = name
        lbl = open(f'{d}/images/{name}_GEOMED.LBL').read()
        val = lambda k: re.search(r'^' + k + r'\s*=\s*"?([^"\s]+)', lbl, re.M).group(1)
        self.body = val('TARGET_NAME')
        et = sp.str2et(val('IMAGE_TIME')) - float(val('EXPOSURE_DURATION')) / 2  # the label time ends the exposure
        self.C, _ = sp.ckgp(-32100, sp.sce2c(-32, et), 200.0, 'J2000')  # J2000 -> camera (x: sample, y: line, z: out)
        self.p, lt = sp.spkpos(self.body, et, 'J2000', 'LT+S', '-32')
        self.R = sp.pxform('J2000', f'IAU_{self.body}', et - lt)
        s, _ = sp.spkpos('SUN', et - lt, 'J2000', 'NONE', self.body)
        self.sun = self.R @ s / np.linalg.norm(s)
        self.axes = np.array(sp.bodvrd(self.body, 'RADII', 3)[1])
        self.eye = -(self.R @ self.p)  # spacecraft, body frame, km
        self.radius_px = self.axes.mean() / np.linalg.norm(self.p) / PIXEL
        raw = np.fromfile(f'{d}/images/{name}_GEOMED.IMG', '<i2')[1000:].reshape(1000, 1000).astype(float)
        # No data: outside the camera's (warped) frame every value is exactly 0; dropped lines are far below 0.
        bad = nd.binary_opening(raw == 0, np.ones((5, 5))) | (nd.uniform_filter(raw, 5) < -100)
        self.edge = nd.distance_transform_edt(np.pad(~nd.binary_dilation(bad, iterations=3), 1))[1:-1, 1:-1]
        self.im = np.where(self.edge > 0, raw, 0)
        self.aim = np.zeros(3)  # correction: sample, line (pixels), roll (radians)

    def camera(self, aim=None):
        """Body -> camera rotation with the roll correction (about the moon's center, so it leaves the disc put)."""
        aim = self.aim if aim is None else aim
        c = self.C @ self.p
        z = c / np.linalg.norm(c)
        k = np.array([[0, -z[2], z[1]], [z[2], 0, -z[0]], [-z[1], z[0], 0]])
        roll = np.eye(3) + np.sin(aim[2]) * k + (1 - np.cos(aim[2])) * k @ k
        return roll @ self.C @ self.R.T

    def to_ground(self, step=1, aim=None):
        """Ellipsoid point, cos(incidence), cos(emission) and hit mask of every step-th pixel."""
        aim = self.aim if aim is None else aim
        o = (step - 1) / 2
        y, x = np.mgrid[0:1000 // step, 0:1000 // step] * float(step) + o
        d = np.stack([(x - 499.5 - aim[0]) * PIXEL, (y - 499.5 - aim[1]) * PIXEL, np.ones_like(x)], -1)
        d = (d / np.linalg.norm(d, axis=-1, keepdims=True)) @ self.camera(aim)
        q, e = d / self.axes, self.eye / self.axes
        a, b, c = (q * q).sum(-1), q @ e, e @ e - 1
        disc = b * b - a * c
        hit = disc > 0
        g = self.eye + d * ((-b - np.sqrt(np.where(hit, disc, 0))) / a)[..., None]
        n = g / self.axes ** 2
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        return g, n @ self.sun, -(n * d).sum(-1), hit

    def to_image(self, g):
        """Sample, line, cos(incidence), cos(emission) of ground points g (..., 3)."""
        n = g / self.axes ** 2
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        v = self.eye - g
        v /= np.linalg.norm(v, axis=-1, keepdims=True)
        c = (g - self.eye) @ self.camera().T
        return c[..., 0] / c[..., 2] / PIXEL + 499.5 + self.aim[0], c[..., 1] / c[..., 2] / PIXEL + 499.5 + self.aim[1], n @ self.sun, (n * v).sum(-1)


def shade(mu0, mu, k):
    mu0, mu = np.clip(mu0, 0, 1), np.clip(mu, 0.02, 1)
    return k * 2 * mu0 / (mu0 + mu) + (1 - k) * mu0


def lonlat(g):
    return np.degrees(np.arctan2(g[..., 1], g[..., 0])) % 360, np.degrees(np.arcsin(g[..., 2] / np.linalg.norm(g, axis=-1)))


def ncc(a, b, w):
    a, b = a - (a * w).sum() / w.sum(), b - (b * w).sum() / w.sum()
    return (a * b * w).sum() / np.sqrt((a * a * w).sum() * (b * b * w).sum() + 1e-30)


def place_by_disc(f, reach=340):
    """Aim correction (pixels) that best lays a shaded ellipsoid on the picture, counting only real pixels."""
    pad = 2048
    _, mu0, mu, hit = f.to_ground(aim=np.zeros(3))
    # The moon may lie off the uncorrected frame: draw the template on a frame that is large enough.
    y, x = np.mgrid[0:pad, 0:pad] - (pad - 1) / 2.0
    d = np.stack([x * PIXEL, y * PIXEL, np.ones_like(x)], -1)
    d = (d / np.linalg.norm(d, axis=-1, keepdims=True)) @ f.camera(np.zeros(3))
    q, e = d / f.axes, f.eye / f.axes
    a, b, c = (q * q).sum(-1), q @ e, e @ e - 1
    disc = b * b - a * c
    g = f.eye + d * ((-b - np.sqrt(np.maximum(disc, 0))) / a)[..., None]
    n = g / f.axes ** 2
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    t = np.where(disc > 0, shade(n @ f.sun, -(n * d).sum(-1), 0.7), 0)
    v = np.zeros((pad, pad))
    im = np.zeros((pad, pad))
    o = (pad - 1000) // 2
    v[o:o + 1000, o:o + 1000] = f.edge > 4
    im[o:o + 1000, o:o + 1000] = np.minimum(f.im, np.percentile(f.im, 99.7))
    im *= v
    F = np.fft.rfft2
    corr = lambda p, q: np.fft.irfft2(F(p) * np.conj(F(q)), (pad, pad))
    N = v.sum()
    st, stt, sit = corr(v, t), corr(v, t * t), corr(im, t)
    si, sii = im.sum(), (im * im).sum()
    r = (sit - si * st / N) / np.sqrt(np.maximum((sii - si * si / N) * (stt - st * st / N), 1e-9))
    r = np.fft.fftshift(r)
    m = pad // 2
    win = r[m - reach:m + reach + 1, m - reach:m + reach + 1]
    k = np.unravel_index(np.argmax(win), win.shape)
    f.aim = np.array([k[1] - reach, k[0] - reach, 0.0])
    return win[k]


def albedo_image(f):
    """Picture divided by the fitted shading; returns the image and the fitted weight."""
    _, mu0, mu, hit = f.to_ground()
    ok = hit & (f.edge > 6) & (mu0 > 0.25) & (mu > 0.35)
    best = None
    for k in np.linspace(0, 1.4, 29):
        s = shade(mu0[ok], mu[ok], k)
        a = (f.im[ok] * s).sum() / (s * s).sum()
        err = ((f.im[ok] - a * s) ** 2).mean()
        if best is None or err < best[0]:
            best = (err, k, a)
    _, k, a = best
    return k, a


def detail(a, w, s):
    """High-pass of a, normalized for the weights w."""
    m = nd.gaussian_filter(a * w, s) / np.maximum(nd.gaussian_filter(w, s), 1e-3)
    return (a - m) * w


def match(f, mosaic, weight, res_ref, wide):
    """Refine aim and roll against the mosaic so far. Returns the correlation and the shift from the disc fit."""
    start = f.aim.copy()
    k, a = albedo_image(f)
    big = f.radius_px > 500
    binned = {n: f.im.reshape(1000 // n, n, -1, n).mean((1, 3)) for n in (1, 2, 5)}

    def score(v, step):
        im, edge, s_hi = binned[step], f.edge[step // 2::step, step // 2::step], (25 if f.radius_px > 200 else 8) / step
        aim = np.array([start[0] + v[0], start[1] + v[1], v[2] / f.radius_px])
        g, mu0, mu, hit = f.to_ground(step, aim)
        lon, lat = lonlat(g)
        at = [(90 - lat) / 180 * H - 0.5, lon / 360 * W - 0.5]
        ref = nd.map_coordinates(mosaic, at, order=1, mode='grid-wrap')
        wr = nd.map_coordinates(weight, at, order=1, mode='grid-wrap')
        w = (hit & (edge > 8) & (mu0 > 0.2) & (mu > 0.3) & (wr > 0.15)).astype(float)
        if w.sum() < 400:
            return 0.0
        alb = np.where(w > 0, im / (a * np.maximum(shade(mu0, mu, k), 0.05)), 0)
        blur = max(f.radius_px / res_ref / step, 1) * 0.6  # to the reference's sharpness
        x = nd.gaussian_filter(alb, blur) if blur > 0.8 else alb
        return -ncc(detail(x, w, s_hi), detail(ref, w, s_hi), w)

    grid = np.arange(-210, 211, 10) if wide else np.arange(-60, 61, 5) if big else np.arange(-6, 7, 2)
    _, x, y = min((score((x, y, 0), 5 if big else 2), x, y) for x in grid for y in grid)
    fit = minimize(score, (x, y, 0.0), args=(2 if f.radius_px > 200 else 1,), method='Nelder-Mead', options={'initial_simplex': [(x, y, 0), (x + 2, y, 0), (x, y + 2, 0), (x, y, 4)], 'xatol': 0.05, 'fatol': 1e-5})
    f.aim = np.array([start[0] + fit.x[0], start[1] + fit.x[1], fit.x[2] / f.radius_px])
    return -fit.fun, f.aim - start


def names(d, moon):
    z = zipfile.ZipFile(f'{d}/names/{moon}.kmz')
    t = ''.join(z.read(n).decode('utf8', 'replace') for n in z.namelist() if n.endswith('.kml'))
    out = []
    for p in re.findall(r'<Placemark.*?</Placemark>', t, re.S):
        c = re.search(r'<coordinates>\s*([-\d.]+),([-\d.]+)', p)
        out.append((re.search(r'<name>(.*?)</name>', p, re.S).group(1), float(c.group(1)) % 360, float(c.group(2))))
    return out


def make(d, moon):
    lat = np.radians(90 - (np.arange(H) + 0.5) / H * 180)[:, None]
    lon = np.radians((np.arange(W) + 0.5) / W * 360)[None, :]
    u = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.broadcast_to(np.sin(lat), (H, W))], -1)
    area = np.cos(lat) * np.ones((H, W))
    mosaic, seen, sharp = np.ones((H, W)), np.zeros((H, W)), np.zeros((H, W))  # mean 1; 0..1; pixels per radian
    ground, res_ref = None, 0
    print(f'== {moon}')
    for name, how in FRAMES[moon]:
        f = Frame(d, name)
        assert f.body.lower() == moon
        r = place_by_disc(f)
        line = f'{name} {how}: radius {f.radius_px:.0f} px, disc correlation {r:.3f}, aim {f.aim[0]:+.0f} {f.aim[1]:+.0f} px'
        if how != 'disc':
            c, moved = match(f, mosaic, seen, res_ref, how == 'wide')
            if c < 0.2:
                print(f'{line}; no agreement in detail ({c:.3f}): frame left out', flush=True)
                continue
            line += f'; detail correlation {c:.3f}, moved {moved[0]:+.1f} {moved[1]:+.1f} px, roll {np.degrees(moved[2]):+.2f} deg'
        k, a = albedo_image(f)
        ground = u / np.sqrt(((u / f.axes) ** 2).sum(-1))[..., None]
        x, y, mu0, mu = f.to_image(ground)
        inc, emi = np.degrees(np.arccos(np.clip(mu0, -1, 1))), np.degrees(np.arccos(np.clip(mu, -1, 1)))
        im = np.maximum(f.im, 0)
        scale = f.radius_px * np.pi / H  # picture pixels per map pixel at the center
        if scale > 1.2:
            im = nd.gaussian_filter(im, 0.4 * scale)
        v = nd.map_coordinates(im, [y, x], order=3 if scale < 1 else 1, mode='constant')
        edge = nd.map_coordinates(f.edge, [y, x], order=1, mode='constant')
        # Fades: terminator, limb, frame edge. Distant frames lose the limb sooner (few pixels there).
        lim = np.degrees(np.arccos(min(0.94, max(0.26, 4 / f.radius_px * 2.5))))
        vis = ramp(inc, *FADE.get(moon, (84, 72))) * ramp(emi, lim, lim - 14) * ramp(edge, 4, 80 if f.radius_px > 200 else 10)
        alb = np.maximum(v, 0) / (a * np.maximum(shade(mu0, mu, k), 0.06))
        # Ground slopes darken a whole region near the terminator: there, level the average over ~10 deg.
        m = nd.gaussian_filter(vis, 28, mode=('nearest', 'wrap'))
        local = nd.gaussian_filter(vis * alb, 28, mode=('nearest', 'wrap')) / np.maximum(m, 1e-3)
        alb *= np.where(vis > 0, np.maximum(local, 0.2) ** -ramp(inc, 45, 68), 0)
        alb = np.where(alb < 0.6, 0.6 * np.sqrt(np.maximum(alb, 0) / 0.6), alb)  # soften cast shadows
        alb = np.where(alb > 1.6, 1.6 + 0.4 * np.tanh((alb - 1.6) / 0.4), alb)  # and lit cliffs
        both = (vis > 0.3) & (seen > 0.3)
        alb *= (mosaic[both] * area[both]).sum() / (alb[both] * area[both]).sum() if both.sum() > 500 else 1
        # Lay it over the map so far, except where that already has the sharper view.
        res = f.radius_px * np.clip(mu, 0.05, 1)
        top = vis * np.where(seen > 0, 1 - seen * (1 - ramp(res / np.maximum(sharp, 1e-6), 0.75, 1.25)), 1)
        under = (1 - top) * seen
        mosaic = np.where(top + under > 0, (top * alb + under * mosaic) / np.maximum(top + under, 1e-9), 1)
        sharp = np.where(top + under > 0, (top * res + under * sharp) / np.maximum(top + under, 1e-9), 0)
        seen = np.maximum(seen, top + under)
        res_ref = max(res_ref, min(f.radius_px, W / 2 / np.pi))
        print(f'{line}; shading weight {k:.2f}; sees {100 * (area * (vis > 0.5)).sum() / area.sum():.1f}%', flush=True)
    cover = seen
    mean = (mosaic * area * cover).sum() / (area * cover).sum()
    flat = 1 + CONTRAST * cover * (mosaic / mean - 1)
    lin = np.clip(flat * ALBEDO[moon], 0, 1)
    srgb = np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * lin ** (1 / 2.4) - 0.055)
    out = Image.fromarray(np.uint8(np.rint(srgb * 255)))
    os.makedirs(f'{d}/voyager', exist_ok=True)
    out.save(f'{d}/voyager/{moon}.png')
    print(f'{moon}: imaged {100 * (area * (cover > 0.5)).sum() / area.sum():.1f}% of the surface; flat tone {int(np.rint((1.055 * ALBEDO[moon] ** (1 / 2.4) - 0.055) * 255))}')
    # A copy with the IAU names (Gazetteer centers) marked, to check the registration by eye; not shipped.
    chk = out.convert('RGB')
    dr = ImageDraw.Draw(chk)
    for n, lo, la in names(d, moon):
        cx, cy = lo / 360 * W, (90 - la) / 180 * H
        dr.line([(cx - 5, cy), (cx + 5, cy)], fill=(255, 80, 40))
        dr.line([(cx, cy - 5), (cx, cy + 5)], fill=(255, 80, 40))
        dr.text((cx + 7, cy - 6), n, fill=(255, 220, 60))
    chk.save(f'{d}/voyager/{moon}-names.png')


def main():
    d = sys.argv[2]
    for k in KERNELS:
        sp.furnsh(f'{d}/kernels/{os.path.basename(k)}')
    for moon in sys.argv[3:] or FRAMES:
        make(d, moon)


if __name__ == '__main__':
    main()
