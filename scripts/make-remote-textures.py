"""Make the streamed (not bundled) high-resolution texture tiers and their manifest.

Usage: python3 -I scripts/make-remote-textures.py <download-dir> <out-dir>

The bundled tiers (512 and 2048 wide, src/assets/planets/) come from scripts/make-planet-textures.py.
The larger tiers listed in REMOTE are too big for git: scripts/build-remote-textures.sh downloads
their public-domain sources (SHA-256 checked), runs this script, and the deploy pipeline uploads the
result to the site bucket under /textures/ (scripts/deploy.sh). Every output file is named
<body>-<width>.<sha256[:12]>.webp, so it is cached for a year (immutable) and never overwritten.

Sources are treated as untrusted data: only decoded as images by Pillow, never executed. For every
tier this decodes the map, area-resamples it to width x width/2 (Pillow BOX filter, 8 bits per
channel), rolls it so column 0 is 0 deg east (the convention of body-visuals.ts) and encodes it with
cwebp. No detail is added. It writes manifest.json:
  {"version": 1, "tiers": {"earth": [{"width": 4096, "file": "earth-4096.<hash>.webp", "bytes": n}, ...]}}
which the app reads at build time (src/app/texture-tiers.ts) when the directory exists.
"""
import hashlib, io, json, os, subprocess, sys, tempfile

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

# body: (source file, east longitude of the left edge, {width: webp quality})
REMOTE = {
    'earth': ('world.topo.bathy.200404.3x21600x10800.jpg', -180.0, {4096: 88, 8192: 88}),
    'earth-night': ('BlackMarble_2016_3km.jpg', -180.0, {4096: 80}),
    'earth-clouds': ('cloud_combined_2048.jpg', -180.0, {2048: 85}),
    'moon': ('lroc_color_poles_8k.tif', -180.0, {4096: 88, 8192: 88}),
}


def tier(src, edge, width):
    im = Image.open(src)
    im = im.convert('RGB') if im.mode != 'RGB' else im
    if im.size != (width, width // 2):
        im = im.resize((width, width // 2), Image.BOX, reducing_gap=3.0)
    a = np.asarray(im)
    shift = int(round(((edge % 360) / 360) * width))
    return np.roll(a, shift, axis=1)


def encode(arr, q):
    with tempfile.TemporaryDirectory() as d:
        src, dst = os.path.join(d, 'a.png'), os.path.join(d, 'a.webp')
        Image.fromarray(arr).save(src)
        subprocess.run(['cwebp', '-quiet', '-q', str(q), '-m', '6', '-sharp_yuv', src, '-o', dst], check=True)
        return open(dst, 'rb').read()


def main():
    src_dir, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    manifest = {'version': 1, 'tiers': {}}
    for body, (file, edge, widths) in REMOTE.items():
        path = os.path.join(src_dir, file)
        if not os.path.exists(path):
            print(f'{body}: missing {file}, skipped')
            continue
        out = []
        for width, q in sorted(widths.items()):
            b = encode(tier(path, edge, width), q)
            name = f'{body}-{width}.{hashlib.sha256(b).hexdigest()[:12]}.webp'
            with open(os.path.join(out_dir, name), 'wb') as f:
                f.write(b)
            out.append({'width': width, 'file': name, 'bytes': len(b)})
            print(f'{name}: {len(b)} B')
        manifest['tiers'][body] = out
    with open(os.path.join(out_dir, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=1)
        f.write('\n')
    print(json.dumps(manifest, indent=1))


if __name__ == '__main__':
    main()
