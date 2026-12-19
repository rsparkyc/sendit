# Sky (stars and Milky Way): sources, licenses, processing

Both files are made by `scripts/make-sky.py` and drawn by `src/app/sky.ts`. The same text is on `/credits.html`.

| File | Source | Credit | License |
|---|---|---|---|
| `stars.bin` (8,849 stars to magnitude 6.5) | SKY2000 Master Catalog, Version 5 (2006), file `sky2kv5.dat`: https://vizier.cfa.harvard.edu/ftp/cats/V/145/ | Myers, Sande, Miller, Warren, Tracewell; NASA Goddard Space Flight Center, Flight Dynamics Division | Produced by NASA (U.S. Government); its documentation states no usage restriction |
| `milky-way.webp` (2048 x 1024) | Deep Star Maps (2012), `starmap_8k.tif`: https://svs.gsfc.nasa.gov/3895 | NASA/Goddard Space Flight Center Scientific Visualization Studio, Ernie Wright; star data: Bright Star, Tycho-2 and UCAC3 (U.S. Naval Observatory) catalogs | NASA imagery: generally not subject to copyright in the U.S., acknowledge NASA (NASA media usage guidelines) |

**What is real.** Star positions (J2000), V magnitudes and B-V colors are catalog values. The Milky Way is the
light of about 100 million cataloged stars as plotted by NASA, not a painting.

**What is approximated.** Star brightness is compressed and colors are muted for display. The Milky Way has the
resolved stars clipped out, is smoothed by 0.3 deg, shown in gray with its contrast raised, and has the darkest
sky level subtracted. Proper motion, aberration and variability are not drawn.

**Considered and not used.** NASA's Deep Star Maps 2020 (https://svs.gsfc.nasa.gov/4851) is built from Gaia DR2, and
ESA distributes Gaia data under CC BY-NC 3.0 IGO (https://www.cosmos.esa.int/web/gaia-users/license). The Yale Bright
Star Catalogue, 5th ed.: the HEASARC says Yale or the authors may still hold its copyright.
