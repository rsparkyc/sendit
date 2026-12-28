# Finer gravity of Earth, Mars, Venus and Mercury (issue #281)

From physics model 6 on a craft feels these planets' uneven gravity in detail, as it does the Moon's (`docs/lunar-gravity.md`): the same code
(`core/src/fine_field.rs`), each degree fading out with distance. The planets and moons themselves move as before, the ephemeris is unchanged, and plans of models 3 to 5 keep the
fields they had, bit for bit.

| Planet | Models 3 to 5 | Model 6 | Field |
|---|---|---|---|
| Earth | degree 4 | **degree 18** | EGM2008, tide free |
| Mars | J2 to J9, no other terms | **degree 18** | MRO120G |
| Venus | point mass | **degree 18** | MGNP180U |
| Mercury | point mass | **degree 16** | MESS160A |

## Why these degrees

Each higher degree costs time on every step in low orbit, both by itself and by making steps shorter. A month's scored replay had to stay faster than it was before far bodies were taken together
(`docs/lunar-gravity.md`), and clearly so. Within that, a degree was worth its cost while it cut the error visibly.

- **Earth 18.** From 8 to 16 the usual error falls to a half or a third. At 16 the worst orbits are still bad (468 km after a month at 250 km, 28 km after a week at 300 km), because an orbit at these heights goes around some 16 times a day,
  in step with the terms of order 16. 18 brings that to 86 and 11 km for 5 ms. 20 adds 12 ms and gains little in the usual case.
- **Mars 18.** Its field is the roughest of the four and gains to 20 and beyond, but 20 is close to the old time (102 of 111 ms, and slower than it at 200 km).
- **Venus 18.** Half the error of 16, for 3 ms.
- **Mercury 16.** 14 to 16 cuts the error to a fifth or so; what 18 still gains is 1 or 2 km.

**In context.** What the game leaves out matters more at Earth and Venus: there is no air above the entry height, and real drag moves a satellite 300 km up by kilometers a day. Tides of the Sun and Moon, solar pressure and small
errors of orientation (below) come to hundreds of meters. The remaining error in the table is what the field alone would leave in an otherwise perfect flight.

## Accuracy

Distance between a flight in the field cut at a degree and one in the field to degree 70, km, **median / largest** of 40 circular orbits (10 inclinations from 5 to 150°, 4 nodes), from 2027-01-10. "Before"
is this physics model without these fields. Tolerance 1e-12. Two runs that differ only in rounding are 0.2 to 1 km apart after 30 days, so anything near 1 is noise.

After 30 days:

| | Before | 8 | 12 | 16 | 18 | 20 | 22 |
|---|---|---|---|---|---|---|---|
| Earth, 250 km | 75 / 529 | 34 / 486 | 31 / 486 | 17 / 468 | **12 / 86** | 16 / 209 | 9.3 / 83 |
| Earth, 300 km | 68 / 155 | 24 / 60 | 17 / 51 | 9 / 32 | **7.9 / 27** | 8.8 / 35 | 8.2 / 34 |
| Earth, 400 km | 68 / 156 | 20 / 71 | 15 / 55 | 8.7 / 30 | **11 / 30** | 8.2 / 25 | 6.9 / 25 |
| Earth, 600 km | 61 / 248 | 16 / 143 | 13 / 146 | 4.4 / 136 | **4.7 / 120** | 4.3 / 57 | 1.9 / 41 |
| Earth, 800 km | 48 / 94 | 9.2 / 29 | 7.1 / 21 | 2.8 / 13 | **2.8 / 9.3** | 1.8 / 7.9 | 1.6 / 5.8 |
| Mars, 200 km | 827 / 2683 | 139 / 474 | 98 / 529 | 73 / 401 | **57 / 269** | 34 / 282 | 37 / 256 |
| Mars, 250 km | 818 / 2621 | 191 / 1764 | 183 / 1699 | 80 / 1236 | **60 / 1207** | 50 / 564 | 44 / 483 |
| Mars, 300 km | 1063 / 6616 | 106 / 6339 | 66 / 6295 | 46 / 1770 | **26 / 2356** | 21 / 2347 | 18 / 2233 |
| Mars, 400 km | 745 / 2431 | 76 / 406 | 50 / 394 | 24 / 412 | **19 / 406** | 12 / 402 | 10 / 407 |
| Mars, 600 km | 693 / 2207 | 32 / 129 | 13 / 77 | 7 / 67 | **6.4 / 56** | 5.9 / 57 | 6 / 58 |
| Venus, 250 km | 259 / 516 | 41 / 140 | 24 / 95 | 20 / 66 | **11 / 40** | 7.4 / 18 | 6.4 / 29 |
| Venus, 300 km | 203 / 705 | 34 / 118 | 20 / 91 | 17 / 42 | **8.3 / 23** | 6.2 / 24 | 4.7 / 22 |
| Venus, 400 km | 170 / 608 | 23 / 91 | 18 / 83 | 11 / 37 | **6.8 / 33** | 4.1 / 28 | 4.4 / 24 |
| Venus, 600 km | 157 / 540 | 24 / 79 | 12 / 30 | 8.5 / 32 | **5 / 24** | 5.2 / 21 | 4.8 / 20 |
| Mercury, 200 km | 475 / 1366 | 30 / 100 | 32 / 62 | **6.6 / 33** | 3.2 / 20 | 3.7 / 11 | 3.3 / 8.5 |
| Mercury, 300 km | 442 / 1133 | 19 / 46 | 17 / 30 | **2.1 / 13** | 1.9 / 5.9 | 1.8 / 5.5 | 1.5 / 3.3 |
| Mercury, 400 km | 376 / 1139 | 7.8 / 42 | 9.6 / 16 | **1.8 / 6.8** | 1.5 / 5.5 | 2.3 / 6.3 | 1.6 / 5.8 |
| Mercury, 600 km | 342 / 868 | 4.3 / 13 | 3.1 / 7 | **0.94 / 2.9** | 0.8 / 3.1 | 1 / 3.1 | 1.2 / 3 |

At 300 km, sooner:

| | Before | 8 | 12 | 16 | 18 | 20 |
|---|---|---|---|---|---|---|
| Earth, 1 day | 2.2 / 5.9 | 1 / 2.3 | 0.68 / 1.7 | 0.44 / 1.3 | **0.3 / 1.4** | 0.19 / 0.91 |
| Earth, 7 days | 16 / 46 | 5.8 / 31 | 6.2 / 29 | 2.8 / 28 | **2.6 / 11** | 1.9 / 7 |
| Mars, 1 day | 30 / 88 | 3 / 11 | 1.6 / 9.2 | 1 / 7.1 | **0.77 / 3.8** | 0.52 / 4 |
| Mars, 7 days | 255 / 609 | 25 / 444 | 17 / 421 | 14 / 132 | **7.7 / 122** | 4.5 / 138 |
| Venus, 1 day | 6.4 / 22 | 1.9 / 6.9 | 1.2 / 4.4 | 0.76 / 2.5 | **0.64 / 1.6** | 0.49 / 1.2 |
| Venus, 7 days | 45 / 141 | 13 / 34 | 9.2 / 21 | 5.1 / 16 | **2.6 / 9** | 2.5 / 7.6 |
| Mercury, 1 day | 17 / 41 | 0.92 / 3.5 | 0.7 / 1.6 | **0.16 / 0.46** | 0.1 / 0.27 | 0.068 / 0.16 |
| Mercury, 7 days | 132 / 351 | 7 / 28 | 3.9 / 14 | **1 / 4.5** | 0.51 / 3.4 | 0.51 / 2.3 |

- **The largest numbers at Mars** are single orbits that nearly repeat over the same ground (13 turns a day at 300 km). Such an orbit is very sensitive: no degree up to 22 settles it, 30 brings it to about 300 km.
- **Farther out** (12 orbits, against degree 80), median error after 30 days, before and now: at 1,000 km, Earth 90 and 1.4 km, Mars 765 and 1.4, Venus 171 and 1.2, Mercury 311 and 0.5; at 6,000 km, 3.8 and 0.10,
  196 and 0.03, 27 and 0.33, 34 and 0; at 20,200 km (GPS), 1.0, 12, 5.3 and 2.9, and now 0.
- **Venus at 200 km** is inside the game's atmosphere; no flight stays there.

The tables come from `core/examples/planets.rs`, and the step costs under "Time" from it, `fieldbench.rs` and `worst.rs` beside it; they are in the tree at commit c19998a and were removed after it.

## Time

A month's scored replay with its results as JSON, SIMD module in Node, ms, least of 9 (Apple M2 Max, 1-minute load 5 to 10). "First model 6" is before far bodies were taken together, "then" after it.

| Circular orbit, height, inclination | First model 6 | Then | 12 | 16 | 18 | 20 | 24 |
|---|---|---|---|---|---|---|---|
| Earth, 200 km, 60° | 173 | 77 | 93 | 105 | **113** | 123 | 150 |
| Earth, 300 km, 60° | 168 | 76 | 92 | 102 | **107** | 119 | 143 |
| Earth, 300 km, 98° | 160 | 70 | 84 | 95 | **101** | 112 | 135 |
| Earth, 800 km, 60° | 147 | 67 | 81 | 89 | **92** | 97 | 108 |
| Mars, 200 km, 60° | 115 | 44 | 73 | 90 | **102** | 116 | 154 |
| Mars, 300 km, 60° | 111 | 42 | 69 | 82 | **91** | 102 | 130 |
| Mars, 300 km, 92° | 100 | 38 | 63 | 78 | **90** | 100 | 125 |
| Venus, 300 km, 60° | 160 | 57 | 77 | 88 | **91** | 104 | 127 |
| Venus, 300 km, 90° | 165 | 60 | 77 | 91 | **96** | 107 | 129 |
| Mercury, 200 km, 60° | 108 | 40 | 60 | **73** | 78 | 87 | 104 |
| Mercury, 300 km, 60° | 102 | 38 | 54 | **64** | 70 | 75 | 87 |

- **Against far bodies together alone** ("then"; `docs/lunar-gravity.md` has 73, 44 and 54 ms at 300 km for Earth, Mars and Venus, measured in another setting): Earth 1.4 times the time, Mars 2.2, Venus 1.6, Mercury 1.7. Against the first model 6: 0.64, 0.82, 0.57 and 0.63.
- **One evaluation** of a field, native: degree 8 takes 84 ns, 12 132, 16 205, 18 248, 20 293, 24 390, 30 559, plus 35 for the frame. This includes a tenth taken off all of these, the Moon's too, by keeping the first
  rows of a block in registers; the bits are the same.
- **The verifier's worst case stays the Moon's, about 26 s of 45.** µs per step at its costliest (tolerance 1e-8), native: Moon 30.7, Earth 12.3, Mars 11.1, Venus 10.2, Mercury 9.0. An estimate from this Mac; no Lambda was timed.
- **Size.** The four files are 12.9 kB in the core's module (7.2 kB compressed).
- **The drag preview** flies the planets' whole fields. It leaves out degrees above 20 for the Moon, where that makes it four times as fast. Here even degree 8 would save only about a quarter, and the drawn path would jump when the pointer rests.
- **Away from the planet** nothing is paid: each field ends where its degree 2 does (Earth 909,000 km, Mars 771,000, Venus 658,000, Mercury 396,000).

## Sources

All coefficients are fully normalized in the files; this was checked against each file's header, and J2 and C22 against a second model.

| | Earth | Mars | Venus | Mercury |
|---|---|---|---|---|
| Model | EGM2008 (Pavlis et al. 2012, doi:10.1029/2011JB008916) | MRO120G (Konopliv et al. 2026, doi:10.3847/PSJ/ae9ba7) | MGNP180U (Konopliv et al. 1999, doi:10.1006/icar.1999.6086) | MESS160A (Konopliv et al. 2020, doi:10.1016/j.icarus.2019.07.020) |
| From | ICGEM, `EGM2008.gfc` | PDS Geosciences, `jgmro_120g_sha.tab` | PDS Geosciences, `shgj180u.a01` | PDS Geosciences, `jgmess_160a_sha.tab` |
| Radius, km | 6378.1363 | 3396.0 | 6051.0 | 2440.0 |
| GM, km³/s² | 398600.4415 | 42828.37509 (with its moons) | 324858.592079 | 22031.86869 |
| Tides | tide free | no permanent tide | no permanent tide | no permanent tide |
| Compared with | GOCO06s, GOCO2025s | GMM-3, MRO120F | MGNP120P | HgM008 |

- **Scale.** Coefficients are multiplied by GM_file / GM_engine × (R_file / R_engine)^n. GMs stay the ephemeris's.
- **J2.** Earth and Mars keep their J2 in closed form at any distance, as before; the finer field holds the difference of its own C20 from it and fades with degree 2. Venus and Mercury had none: theirs is in the field and ends with it.
- **Tapers.** Degree n fades out from where its rms acceleration falls to 1e-12 m/s², over a quarter of that radius, never beyond the degree below. Earth's degrees 2 to 4 keep the radii they had. Below the reference radius the field
  fades out by 0.9 of it, as the Moon's does.
- **Left out.** The permanent tide of the Sun and Moon (Earth: 4.2e-9 of C20, roughly 300 m after a month) and all varying tides.

**Terms of use.** JPL's data in the PDS may be used by anyone for any purpose, with credit (Courtesy NASA/JPL-Caltech) and no suggestion of endorsement ([policy](https://pds-geosciences.wustl.edu/jplcopyright.html)). EGM2008 is by the US National
Geospatial-Intelligence Agency; neither the file nor the pages reached state a license. (The degree 4 field already used it.) GOCO2025s, whose file says CC BY 4.0, would be the replacement if one were wanted.

The files are made again, byte for byte, with `python3 -I scripts/make-planet-gravity.py <planet> <field file>`.

## Frames

Each file's body-fixed frame against the engine's (IAU pole and prime meridian; Earth: IAU pole and Earth Rotation Angle). What a turn about the pole can mend is put into the coefficients.

| | Turn, arcsec east | Left after it, at the surface |
|---|---|---|
| Earth (against ITRF93, 1962 to 2026) | none | 257 m rms, 336 at most: mostly nutation, which the engine leaves out |
| Mars (against the solution's own orientation, 1950 to 2100) | −4.28 | 39 m rms, 68 at most (88 in 2000 without the turn) |
| Venus | none: the same pole, meridian and rate | |
| Mercury (against the solution's own orientation) | +610.9 (7.2 km), at the data's middle, 2013 | 122 m in the years of the data. The two rates differ: the turn would be 345″ in 1950 and 903″ in 2083 |

- **Venus turns backward,** so a wrong sign would be easy to make. The engine's pole is the IAU's (north of the ecliptic) and its meridian angle falls with time; the files count longitude eastward about the same pole. The handbook of the older
  Magellan field states the frame; that the later field uses it is inferred from the archive's description. The test below would show a mirrored field.
- **Mercury's orientation** in the two published solutions differs by 166″ (2 km), more than anything else here.

## Tests

`core/tests/planet_gravity.rs`, against things not derived from this code:

- The pull equals the slope of the potential written out in latitude and longitude with textbook Legendre functions, in a frame made another way, on three dates from 1966 to 2067, to 2e-7 of it.
- **Earth's and Mars's C22:** stationary satellites rest at 75° E and 105° W, and at Mars at 168° E and 18° W, as published.
- **Venus:** the strongest pulls 200 km up are over Beta Regio (found 27° N 282° E) and Atla Regio (1° N 196° E), where the volcanoes are.
- **Mercury:** its long axis (0.114° E) points at the Sun at perihelion within 0.11°, from 1960 to 2090. Mercury's rotation is locked to do so.
- **Node drift:** a sun-synchronous orbit at Earth (800 km, 98.6°) turns 0.9876° a day where the Sun moves 0.9856, one at Mars (300 km, 92.65°) 0.5245 against 0.5240; others follow the theory of the zonal terms within 0.2 % (Mercury 4 %, where the Sun and the slow
  rotation add their part).
- Every field ends without a jump, in and out.

Elsewhere: resumed slices give the same bits low over Venus, Mars and Mercury (`core/tests/resume.rs`); a pinned three-day orbit of each planet in every engine (`src/fixtures/model6-replay.ts`), which older models fly otherwise. With only the Moon's file
given, this code gives every frozen answer model 6 had before these fields.
