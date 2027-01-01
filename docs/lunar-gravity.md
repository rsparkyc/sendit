# Finer lunar gravity (issue #281)

Physics model 6 flies the Moon's field to degree 50, from GRAIL, each degree fading out with distance (`core/src/fine_field.rs`,
`core/data/lunar-gravity.txt`). These are the measurements it was chosen by. "Today" in them is the field before it: DE440's, to degree 4, which plans
of models 3 to 5 still fly.

**What ships.** Degree 50; one taper per degree at 1e-12 m/s², a quarter of its radius wide, never beyond the degree below, degrees 2 to 4 as before (136 to 170
radii); coefficients turned into the mean-Earth frame offline; DE440's GM; J2 as before, in closed form and at any distance. The data file holds whole numbers: the
tapers' radii in m and the coefficients in units of 1e-13 (22 kB, 11.5 kB compressed).
Below 1738 km, where the series means nothing and grows as r^-(n+2), it fades out by 0.9 of that radius. No flight goes there, but the
corrector does: "aim for" starts by aiming at the Moon's center.

**Why 50.** Low orbits decay when they should: 50 gives the same verdict (impact or not in 180 days) as degree 120 in 94 of the 96 cases below. 80 is
several times as accurate at 50 km and below, but its worst flight would not fit in the leaderboard verifier's time ("On the verifier").

Measured on the real engine (native build unless said), on an Apple M2 Max shared with
other jobs (1-minute load 4 to 16 of 12 cores), December 2026.

## Set-up

- **Field.** GRAIL GRGM660PRIM (`gggrx_0660pm_sha.tab`), through `scripts/make-lunar-gravity.py`: scaled to DE440's GM and turned into
  the mean-Earth frame (see "Frame"). "Today" is the shipped degree 4 field. The reference is degree 120.
- **Starts.** 2027-01-10 12:00. Altitudes are the engine's, above 1738.0 km, and an impact is what the engine calls one: that
  sphere. (The issue used 1737.4 km for both.) Inclination to the lunar equator, node counted from the prime meridian at the start.
- **Tolerance** 1e-12 unless said. Missions and Sandbox fly at 1e-10.
- **Noise floor.** Two runs of the same field that differ only in rounding are 0.2 to 1 km apart after 30 days in low orbit (up to 2).
  At 1e-10 the integration error itself is 6 km (at most 12) after 30 days, with either field.

The data file is made again, byte for byte, with:

```sh
curl -r 0-2799999 -o <empty dir>/field.tab https://pds-geosciences.wustl.edu/grail/grail-l-lgrs-5-rdr-v1/grail_1001/shadr/gggrx_0660pm_sha.tab
python3 -I scripts/make-lunar-gravity.py <empty dir>/field.tab > core/data/lunar-gravity.txt
```

The sweeps were flown with a laboratory tool that is not in the tree any more. It is at commit 1f11d6c, where the script also took a degree:

```sh
python3 -I scripts/make-lunar-gravity.py <empty dir>/field.tab 120 me120.txt
(cd core && cargo build --release --features lab --bin lunar)   # under scripts/lease.sh
echo 'name 100 100 60 0 0 0 180' | core/target/release/lunar fly me120.txt 'today;50;120'
# modes: fly, time, budget, field, taper, replays, digest (core/src/bin/lunar.rs); WebAssembly: core/scripts/lunar-wasm.mjs
```

## Convergence: circular orbits, 180 days

8 inclinations (5, 20, 40, 60, 75, 90, 110, 150°) × 3 nodes (0, 90, 180°), as in the issue. Position differences are median / largest over
the cases still flying, against degree 120. "Same verdict": impact or not within 180 days.

### 30 km

| Degree | Impacts in 30 d | in 180 d | Same verdict | Lifetime error, d | After 1 d, km | 7 d | 30 d | Steps/day |
|---|---|---|---|---|---|---|---|---|
| today | 17 | 24 | 24/24 | 10 / 79 | 19 / 49 | 26 / 141 | – | 284 |
| 8 | 23 | 24 | 24/24 | 1.47 / 21 | 16 / 29 | 73 / 146 | – | 320 |
| 16 | 21 | 24 | 24/24 | 0.77 / 27 | 8.01 / 15 | 27 / 41 | – | 604 |
| 30 | 24 | 24 | 24/24 | 0.31 / 18 | 2.49 / 8.79 | 16 / 29 | – | 1157 |
| 40 | 24 | 24 | 24/24 | 0.23 / 3.16 | 1.69 / 4.02 | 6.76 / 24 | – | 1453 |
| 50 | 23 | 24 | 24/24 | 0.15 / 10 | 1.13 / 4.00 | 5.74 / 15 | – | 1714 |
| 60 | 24 | 24 | 24/24 | 0.15 / 3.17 | 0.70 / 1.90 | 1.26 / 6.83 | – | 1974 |
| 80 | 24 | 24 | 24/24 | 0.08 / 0.23 | 0.47 / 1.11 | 1.07 / 3.40 | – | 2413 |
| 120 | 24 | 24 | 24/24 | 0.00 / 0.00 | reference | |  | 3111 |

### 50 km

| Degree | Impacts in 30 d | in 180 d | Same verdict | Lifetime error, d | After 1 d, km | 7 d | 30 d | Steps/day |
|---|---|---|---|---|---|---|---|---|
| today | 3 | 17 | 18/24 | 42 / 77 | 16 / 52 | 57 / 155 | 355 / 566 | 280 |
| 8 | 13 | 24 | 23/24 | 3.22 / 153 | 12 / 29 | 78 / 119 | 315 / 492 | 313 |
| 16 | 16 | 24 | 23/24 | 1.34 / 82 | 6.06 / 15 | 20 / 74 | 141 / 219 | 568 |
| 30 | 16 | 23 | 22/24 | 0.47 / 14 | 1.52 / 5.26 | 8.04 / 20 | 30 / 49 | 1088 |
| 40 | 15 | 21 | 22/24 | 0.24 / 12 | 0.73 / 2.61 | 2.87 / 13 | 6.66 / 15 | 1357 |
| 50 | 15 | 22 | 23/24 | 0.16 / 57 | 0.54 / 1.92 | 2.34 / 8.97 | 6.48 / 18 | 1583 |
| 60 | 15 | 22 | 23/24 | 0.08 / 56 | 0.27 / 1.07 | 1.32 / 4.31 | 4.64 / 12 | 1796 |
| 80 | 15 | 23 | 24/24 | 0.08 / 2.04 | 0.15 / 0.72 | 0.40 / 1.75 | 1.43 / 2.97 | 2138 |
| 120 | 15 | 23 | 24/24 | 0.00 / 0.00 | reference | |  | 2611 |

### 100 km

| Degree | Impacts in 30 d | in 180 d | Same verdict | Lifetime error, d | After 1 d, km | 7 d | 30 d | Steps/day |
|---|---|---|---|---|---|---|---|---|
| today | 0 | 0 | 8/24 | – | 9.01 / 28 | 37 / 102 | 152 / 523 | 268 |
| 8 | 0 | 20 | 16/24 | 23 / 50 | 7.25 / 22 | 40 / 118 | 183 / 342 | 296 |
| 16 | 0 | 15 | 19/24 | 6.47 / 27 | 3.91 / 6.57 | 8.66 / 41 | 28 / 122 | 496 |
| 30 | 2 | 16 | 24/24 | 1.06 / 32 | 0.62 / 1.89 | 3.75 / 7.09 | 14 / 29 | 910 |
| 40 | 2 | 16 | 24/24 | 0.66 / 20 | 0.30 / 0.70 | 0.94 / 4.09 | 3.20 / 7.50 | 1125 |
| 50 | 2 | 15 | 23/24 | 0.16 / 18 | 0.14 / 0.39 | 0.57 / 0.99 | 1.53 / 4.16 | 1283 |
| 60 | 2 | 16 | 24/24 | 0.16 / 2.37 | 0.04 / 0.17 | 0.20 / 1.08 | 1.03 / 4.37 | 1416 |
| 80 | 2 | 16 | 24/24 | 0.00 / 0.16 | 0.01 / 0.04 | 0.09 / 0.37 | 1.15 / 3.01 | 1591 |
| 120 | 2 | 16 | 24/24 | 0.00 / 0.00 | reference | |  | 1769 |

### 200 km

| Degree | Impacts in 30 d | in 180 d | Same verdict | Lifetime error, d | After 1 d, km | 7 d | 30 d | Steps/day |
|---|---|---|---|---|---|---|---|---|
| today | 0 | 0 | 24/24 | – | 6.84 / 17 | 29 / 57 | 123 / 285 | 247 |
| 8 | 0 | 0 | 24/24 | – | 3.45 / 11 | 20 / 48 | 78 / 181 | 263 |
| 16 | 0 | 0 | 24/24 | – | 1.13 / 2.24 | 3.28 / 9.26 | 12 / 33 | 382 |
| 30 | 0 | 0 | 24/24 | – | 0.13 / 0.34 | 0.53 / 1.22 | 2.19 / 5.03 | 618 |
| 40 | 0 | 0 | 24/24 | – | 0.02 / 0.07 | 0.11 / 0.28 | 0.49 / 2.14 | 705 |
| 50 | 0 | 0 | 24/24 | – | 0.01 / 0.02 | 0.04 / 0.21 | 0.47 / 1.23 | 751 |
| 60 | 0 | 0 | 24/24 | – | 0.00 / 0.01 | 0.06 / 0.14 | 0.49 / 1.55 | 778 |
| 80 | 0 | 0 | 24/24 | – | 0.00 / 0.01 | 0.04 / 0.15 | 0.39 / 1.08 | 796 |
| 120 | 0 | 0 | 24/24 | – | reference | |  | 800 |

Where the median lifetime error is small and the largest is not, a single orbit grazes the sphere under one field and just misses it under the other.

## Special orbits

Bold: day of the impact. Otherwise the lowest altitude.

**30 × 216 km polar, 365 days** (`w270` periapsis over the south pole, `w90` over the north; `n` the node) **and PFS-2-like, 90 × 130 km, 169°,
200 days** (`w` argument of periapsis; the real one lasted about 35 days):

| Orbit | Today | 50 | 80 | 120 |
|---|---|---|---|---|
| polar_w90_n0 | **91.4 d** | **90.4 d** | **90.7 d** | **90.6 d** |
| polar_w90_n90 | **95.3 d** | **70.2 d** | **70.3 d** | **70.5 d** |
| polar_w90_n180 | **100.9 d** | **77.3 d** | **101.6 d** | **96.4 d** |
| polar_w90_n270 | **108.4 d** | **109.0 d** | **109.8 d** | **109.9 d** |
| polar_w270_n0 | 21.6 km | 20.3 km | 19.9 km | 19.9 km |
| polar_w270_n90 | 24.8 km | 25.3 km | 25.2 km | 25.2 km |
| polar_w270_n180 | 22.6 km | 22.7 km | 22.7 km | 22.6 km |
| polar_w270_n270 | 18.6 km | 15.4 km | 14.7 km | 14.6 km |
| pfs2_w0_n0 | 72.4 km | **47.1 d** | **47.0 d** | **47.0 d** |
| pfs2_w0_n120 | 55.6 km | **28.2 d** | **28.2 d** | **28.2 d** |
| pfs2_w0_n240 | 42.5 km | **14.7 d** | **14.4 d** | **14.4 d** |
| pfs2_w90_n0 | 49.4 km | **51.5 d** | **51.3 d** | **51.2 d** |
| pfs2_w90_n120 | 71.9 km | **31.0 d** | **31.0 d** | **31.0 d** |
| pfs2_w90_n240 | 38.8 km | **34.5 d** | **34.3 d** | **34.3 d** |
| pfs2_w180_n0 | 44.3 km | **50.8 d** | **50.8 d** | **50.8 d** |
| pfs2_w180_n120 | 62.4 km | **32.0 d** | **32.0 d** | **32.0 d** |
| pfs2_w180_n240 | 59.8 km | **39.1 d** | **39.0 d** | **39.0 d** |
| pfs2_w270_n0 | 62.6 km | **47.9 d** | **47.9 d** | **47.9 d** |
| pfs2_w270_n120 | 50.2 km | **29.0 d** | **29.0 d** | **29.0 d** |
| pfs2_w270_n240 | 69.1 km | **36.2 d** | **36.1 d** | **36.1 d** |

**Frozen inclinations, 100 km circular, 365 days.** The literature's 27, 50 and 76° stay up at all four nodes with the finer field, and 86° at three of
four. 70 and 83° also stay up at all four, 23° at three; most others hit. Under today's field every inclination survives the year, so the structure is missing.

| Inclination | Today, node 0 / 90 / 180 / 270 | Degree 50 | Degree 80 |
|---|---|---|---|
| 5° | 48 km / 49 km / 47 km / 46 km | **14 d** / **17 d** / **50 d** / 22 km | **15 d** / **17 d** / **50 d** / 19 km |
| 15° | 49 km / 55 km / 50 km / 44 km | **33 d** / **17 d** / **44 d** / **33 d** | **34 d** / **17 d** / **44 d** / **33 d** |
| 23° | 50 km / 62 km / 54 km / 44 km | 25 km / **72 d** / 8 km / 42 km | 27 km / **72 d** / 11 km / 44 km |
| 27° | 49 km / 66 km / 54 km / 44 km | 51 km / 40 km / 31 km / 56 km | 50 km / 39 km / 29 km / 56 km |
| 31° | 46 km / 70 km / 53 km / 43 km | **56 d** / **62 d** / **93 d** / **52 d** | **56 d** / **61 d** / **92 d** / **52 d** |
| 40° | 36 km / 57 km / 42 km / 39 km | **32 d** / **40 d** / **45 d** / **50 d** | **33 d** / **40 d** / **45 d** / **50 d** |
| 45° | 26 km / 45 km / 31 km / 33 km | **56 d** / **87 d** / **71 d** / **99 d** | **56 d** / **83 d** / **70 d** / **99 d** |
| 50° | 14 km / 30 km / 17 km / 24 km | 66 km / 40 km / 65 km / 41 km | 67 km / 42 km / 64 km / 42 km |
| 55° | 3 km / 18 km / 13 km / 22 km | **173 d** / **154 d** / **136 d** / **121 d** | **175 d** / **155 d** / **136 d** / **122 d** |
| 65° | 59 km / 74 km / 52 km / 65 km | **103 d** / **109 d** / **85 d** / **122 d** | **103 d** / **109 d** / **65 d** / **122 d** |
| 70° | 49 km / 46 km / 30 km / 43 km | 29 km / 48 km / 14 km / 47 km | 27 km / 50 km / 11 km / 48 km |
| 76° | 30 km / 30 km / 24 km / 34 km | 52 km / 51 km / 46 km / 53 km | 52 km / 50 km / 46 km / 53 km |
| 80° | 26 km / 26 km / 23 km / 31 km | **199 d** / **233 d** / **320 d** / **220 d** | **200 d** / **260 d** / **320 d** / **220 d** |
| 83° | 25 km / 24 km / 22 km / 27 km | 27 km / 66 km / 16 km / 45 km | 23 km / 64 km / 15 km / 41 km |
| 86° | 24 km / 22 km / 21 km / 25 km | 37 km / **274 d** / 41 km / 22 km | 38 km / **274 d** / 41 km / 23 km |
| 90° | 23 km / 20 km / 20 km / 24 km | **184 d** / **166 d** / **171 d** / **179 d** | **178 d** / **165 d** / **171 d** / **179 d** |

## Cost

These were taken while the degree was chosen, before the work in "Making it fast", which has the times that ship.

**One field evaluation**, native, ns (median of 9 × 20,000 points). `gravity.rs` is the core's general recursion (degree 4: its unrolled path);
`fine_field.rs` the new one, as it was in the sweeps. They agree to 2e-17 of GM/r² at every degree here.

| Degree | gravity.rs | fine_field.rs |
|---|---|---|
| 4 | 39 | 107 |
| 8 | 247 | 171 |
| 16 | 948 | 427 |
| 30 | 3,215 | 1,038 |
| 50 | 8,950 | 2,350 |
| 60 | 12,821 | 3,254 |
| 80 | 22,611 | 5,212 |
| 120 | 51,835 | 11,102 |

The version that ships works two orders at a time (`F64x2`) and gives the same bits (20,000 points at 9 distances, degrees 2, 49, 50, 51 and 80). Degree 50
takes 1.71 µs with it instead of 2.24 on the M2, and 4.84 instead of 7.5 on the Lambda's Graviton. The tables below are from before that.

**Propagation at tolerance 1e-10**, 60° circular, per-degree tapers: accepted steps per day (rejected), µs per accepted step (native, no events).

| Altitude, km | Today | 8 | 16 | 30 | 50 | 80 |
|---|---|---|---|---|---|---|
| 30 | 165 (0), 9.9 | 194 (85), 17 | 313 (40), 17 | 693 (75), 27 | 968 (110), 46 | 1,361 (116), 88 |
| 100 | 156 (0), 9.9 | 174 (67), 16 | 252 (36), 18 | 565 (155), 32 | 710 (140), 48 | 856 (231), 102 |
| 200 | 144 (0), 10 | 152 (40), 15 | 183 (35), 18 | 344 (68), 30 | 394 (117), 52 | 399 (137), 109 |
| 500 | 115 (0), 9.9 | 115 (5), 12 | 119 (8), 16 | 119 (10), 27 | 119 (9), 44 | 119 (9), 87 |
| 1,000 | 84 (0), 9.9 | 84, 12 | 84, 15 | 84, 25 | 84, 41 | 84, 77 |
| 3,000 | 35 (0), 9.9 | 35, 12 | 35, 16 | 35, 19 | 35, 18 | 35, 19 |
| 10,000 | 9, 10 | 9, 12 | 9, 13 | 9, 12 | 9, 12 | 9, 13 |
| 60,000 | 2, 14 | 2, 16 | 2, 16 | 2, 16 | 2, 15 | 2, 16 |

At 1e-12 and 100 km: 269 steps a day today, 1,297 at degree 50, 1,602 at 80.

**The whole replay** (events and digest included), µs per accepted step, tolerance 1e-10; the step budget is 100,000 accepted steps.

| Orbit | Today | 50 | 60 | 80 |
|---|---|---|---|---|
| Earth, 300 km | 50.1 | 48.8 | 46.1 | 48.3 |
| Moon, 100 km | 49.2 | 94.8 | 109.6 | 154.4 |
| Moon, 1,000 km | 48.6 | 89.4 | 103.6 | 133.8 |
| Moon, 200 × 700 km | 49.9 | 101.1 | 117.6 | 162.7 |
| Moon, 200 × 3,000 km | 50.1 | 86.4 | 107.5 | 141.1 |
| Worst, against today's worst | 1 | 2.0 | 2.3 | 3.2 |
| **Verifier, estimate:** budget + cold chunks | 12.5 + 13.8 = 26 s | 25 + 14 = **39 s** | 29 + 14 = **43 s** | 41 + 14 = **54 s** |

The verifier line scales the 12.5 s measured on the deployed Lambda by the ratio on this Mac; the next section has the measurement.

### On the verifier

Before "Making it fast" (now 26.1 s at worst). Measured on a real arm64 Lambda at the verifier's 1769 MB (a temporary function, December 2026): all 21 chunks of the longest span cold, then a plan that uses all
100,000 steps. The limit was 40 s, of the function's 45 s timeout. Environments come on hosts of two speeds; most were the slow kind.

| Flight, 100,000 steps | Slow host | Fast host |
|---|---|---|
| Cold chunks alone | 15.0–15.2 s | 10.0 s |
| Before model 6, worst (Earth, 300 km), with chunks | 28 s | 19 s |
| Degree 50, first version, with chunks | **43 s** | 29.5 s |
| Degree 50 as shipped, Moon 200 × 200 km, with chunks | 37.3 s | |
| Degree 50 as shipped, costliest orbits found (retrograde, 200 × 200 to 400 km, tolerance 1e-8 to 1e-7), with chunks | **38.7–38.8 s** | |

The highest cost of a step seen at all, in an orbit that impacts early, would give 39.5 s. The costliest orbits come from a search of 285 of 288 planned cases.

**Days of 100 km orbit in the step budget:** 640 today, 140 at degree 50, 117 at 80 (at 1e-12: 371, 78, 62). The longest campaign flight near
the Moon is 12 days.

**In the browser** (V8 in Node, scalar module as shipped; replay per day of flight, tolerance 1e-10):

| Altitude, km | Today: steps, µs/step, ms | 50 | 80 | 50, SIMD module |
|---|---|---|---|---|
| 30 | 164, 62, 10 | 970, 121, 117 | 1,348, 209, 282 | 106 ms |
| 100 | 155, 63, 9.7 | 710, 128, 91 | 838, 232, 194 | 81 ms |
| 200 | 143, 62, 8.9 | 383, 136, 52 | 387, 242, 93 | 48 ms |
| 1,000 | 83, 63, 5.2 | 83, 119, 9.9 | 83, 193, 16 | 9.0 ms |
| 10,000 | 9, 69, 0.6 | 9, 73, 0.6 | 9, 73, 0.6 | 0.6 ms |

### In the page

A node dragged in a 100 km orbit, production builds in Chromium on the M2 Max (load 6 to 13), pointer moving for some 12 s, median of three. "First" is model 6
before "Making it fast"; "whole field" previews with all of model 6 (`?preview=off`), "degree 20" as the page does ("A coarser preview" below).

| | Model 5 | Model 6, first | Model 6, whole field | Model 6, degree 20 |
|---|---|---|---|---|
| **4 days:** steps of the whole flight | 623 | 2,728 | 2,727 | 2,727 |
| Frame time, median / 95 %, ms | 26 / 41 | 31 / 43 | 31 / 42 | 24 / 34 |
| Days flown live while the pointer moves, median | 4 (all) | 2.2 | 4 (all) | 4 (all) |
| Whole path once the pointer rests, ms | 14 | 119 | 13 | 13 |
| Scored replay after the release, ms | 113 | 613 | 256 | 258 |
| **30 days:** steps of the whole flight | 4,617 | 20,492 | 20,492 | 20,492 |
| Frame time, median / 95 %, ms | 46 / 55 | 17 / 26 | 25 / 32 | 23 / 44 |
| Days flown live while the pointer moves, median | 27.8 | 2.0 | 6.3 | 27.0 |
| Whole path once the pointer rests, ms | 10 | 1,665 | 553 | 13 |
| Scored replay after the release, ms | 445 | 2,697 | 759 | 759 |
| Points sent to the page, most | 13,900 | 12,700 | 12,600 | 12,600 |

While the pointer moves, the revolutions past the live part stay as the edit before drew them, as in any long flight. The path a drag has drawn stays until
the scored replay is there. Points past the cap are left out where the pull has hardly turned (`ahead.ts` `thinSamples`); without that a month sends 41,000.

## Making it fast

Where a step of the scored replay went, native, 100 km up, µs per accepted step:

| | Integration | Dense output | Events | Samples, digest | All |
|---|---|---|---|---|---|
| Model 5, before | 8.6 | 2.6 | 31.3 | 0.3 | 42.8 |
| Model 6, before | 33.8 | 7.5 | 30.1 | 0.1 | 71.5 |
| Model 6 now (points at the ends of steps) | 22.6 | only where needed | 3.5 | | 26.1 |

What was done, and a month 100 km up in V8 (replay, ms; Node, load 3 to 7):

| | Model 5 | Model 6, scalar | Model 6, SIMD |
|---|---|---|---|
| Before | 300 | 2,470 | 1,902 |
| Event search looks inside a step only at bodies whose distance may turn there (every model, same bits) | 106 | 1,584 | 1,035 |
| The site serves the SIMD module (#284) | 104 | | 1,035 |
| Field: recursion with one coefficient, no taper where none is due | 104 | 1,559 | 892 |
| Far bodies pull together within 20 radii of the Moon (fits over 3 h) | 103 | 1,303 | 663 |
| No dense output where nothing happens; the page draws by the steps' ends | 103 | 1,115 | 573 |

This was for flights near the Moon; "Far bodies together" below takes it to every planet.

The last three are model 6 only. They change its results by rounding: at tolerance 2e-12, 8 orbits from 30 to 2,000 km end within 0.007 km of the older code after
1 day, 0.09 after 7 and 0.8 after 30. At 1e-10 the error against 2e-12 is what it was, and in some orbits above the 12 km given in "Set-up":

| Orbit (altitude, inclination) | Before: 1 / 7 / 30 days, km | Now |
|---|---|---|
| 30 km, 90° | 0.002 / 0.12 / 2.5 | 0.000 / 0.02 / 1.4 |
| 60 km, 0° | 0.015 / 0.37 / 4.3 | 0.007 / 0.25 / 3.0 |
| 100 km, 60° | 0.008 / 0.11 / 4.2 | 0.003 / 0.33 / 4.5 |
| 100 km, 90° | 0.002 / 0.44 / 7.1 | 0.004 / 0.51 / 7.7 |
| 100 km, 150° | 0.022 / 0.58 / 7.3 | 0.017 / 0.52 / 5.6 |
| 300 km, 20° | 0.029 / 2.6 / 23 | 0.043 / 2.3 / 19 |
| 500 km, 45° | 0.024 / 2.8 / 39 | 0.023 / 1.8 / 31 |
| 2,000 km, 70° | 0.002 / 0.04 / 1.1 | 0.000 / 0.07 / 1.4 |

**The verifier**, as measured above (temporary function, December 2026, slow hosts, chunks included): **26.1 s in the costliest of eight flights** (200 × 200 km, 150°, 1e-7), 23.3 s at
200 km, 60°, 1e-10, and 21 s around the Earth. A search of 240 orbits on the Mac chose them.

**Tried and left out**

- *A step-size controller that rejects less.* Some 15 % of the steps are rejected. Lower safety factors, PI control and gentler exponents reject almost none, but take
  shorter steps: evaluations a day go from −5 to +32 %, mostly up.
- *Gauss–Jackson, prototype only* (order 9 to 11, fixed step, one full evaluation a step, the corrector repeating only the central pull):

  | Orbit | DOP853 at 1e-10: evaluations a day, ms a month, km at 30 days | Gauss–Jackson 11, 27 s |
  |---|---|---|
  | 30 km, 90° | 12,142, 591, 1.4 | 3,199, 214, 1.5 |
  | 100 km, 60° | 9,958, 476, 4.5 | 3,199, 213, 1.3 |
  | 300 km, 20° | 3,542, 169, 19 | 1,439, 99, 0.2 (order 9, 60 s) |
  | 500 km, 45° | 1,769, 87, 31 | 1,439, 101, 2.3 (order 9, 60 s) |

  Over twice as fast below 150 km, and more accurate. But the step was chosen by hand for near-circular coasts: 45 s is too long at 30 km (100 km off after a month). It would need a rule for the step,
  eccentric orbits, a start after every burn, its history in the snapshots a drag resumes from, and dense output. That is an integrator of its own, so it is not here.
- *An interpolated field.* About 14 MB and a second to fill at the start, for a C2 field: not tried.

## Far bodies together

`FarPull` (`spacecraft.rs`) began as a shortcut around the Moon. Most of what it saves has nothing to do with the Moon: in low Earth orbit 60 % of an evaluation went to the places of 29 bodies,
27 of them far away. So there is now one around every planet as well, by one rule (`data.rs` `far_places`):

- The Sun and the center's own system, planet and moons, pull one by one, each with whatever field it has.
- Everything else pulls together, as on the center, plus the gradient there times the offset. Both are fitted from exact values at 8 Chebyshev points per span
  (a day; 3 h around the Moon), so they depend on the time alone, and a flight resumed in slices has the same bits.
- What is left out is about 3 GM d²/r⁴ for a body r from the center and a craft d from it. `FAR_REACH` ends each place where that comes to 1e-11 m/s² on the worst date from 1950 to 2100. Beyond, all bodies pull one by one.

From 2100 to 2500 it is under 1.2e-11 at the edges, and under 5e-13 at a twentieth of the reach, as the same test shows.

Largest difference from taking the bodies one by one, over every chunk of the ephemeris from 1950 to 2100 (`FAR_EVERY=1 cargo test --release --lib far_bodies`), m/s²:

| Center | Reach, km | At 1/20 of the reach | At its edge |
|---|---|---|---|
| Moon | 34,760 | 3.0e-13 | 7.1e-12 |
| Mercury | 150,000 | 5.2e-14 | 8.8e-12 |
| Venus | 140,000 | 3.6e-14 | 9.0e-12 |
| Earth | 150,000 | 3.3e-14 | 7.6e-12 |
| Mars | 270,000 | 2.2e-14 | 7.5e-12 |
| Jupiter | 3,400,000 | 2.1e-14 | 9.0e-12 |
| Saturn | 1,900,000 | 2.2e-14 | 9.4e-12 |
| Uranus, Neptune, Pluto | 4,000,000 | ≤ 1.4e-15 | ≤ 5.4e-13 |

**The event search** was the other half of a step. Model 6 looks for a sign change from the ends and quarters of a step with cubics, asks for bodies' exact places only where one may turn, and closes in on an
event by secants to 1e-6 s (8 looks, at most 11) rather than by some 30 halvings to the last bit. Against the old search on 3,000 flights around every planet: 914,566 events, the same number for each body of each flight, and the
281,666 within 5 million km all within 0.05 m, but for two on nearly circular orbits (0.3 and 22 m). Farther off, a step can outlast an orbit of a planet's inner moon, and the searches then may report different turns of it.

µs per accepted step, native, and a month's scored replay with its results as JSON, SIMD module in Node (ms). Least of 4 and of 3 rounds in turn on an Apple M2 Max shared with other jobs (load 4 to 28), with the shapes
of Jupiter's moons (`docs/galilean-gravity.md`) in "now":

| Orbit | µs before | µs now | ms before | ms now |
|---|---|---|---|---|
| Earth, 300 km | 14.9 | 7.1 | 167 | 80 |
| Earth, 800 km | 13.9 | 6.7 | 131 | 60 |
| Geostationary | 19.6 | 10.4 | 12.0 | 6.1 |
| Transfer to the Moon | 16.7 | 10.1 | 0.9 | 0.5 |
| Mars, 300 km | 13.1 | 5.0 | 114 | 44 |
| Venus, 300 km | 14.3 | 5.0 | 155 | 54 |
| Jupiter, 1.1 radii | 29.4 | 12.6 | 222 | 83 |
| Jupiter, across the Galilean moons' orbits | 36.0 | 17.6 | 10.0 | 4.5 |
| Io, 100 km (10 days) | 15.8 | 8.7 | 42 | 22 |
| Europa, 100 km (10 days) | 15.7 | 9.4 | 39 | 21 |
| Ganymede, 200 km (10 days) | 16.6 | 9.5 | 34 | 18 |
| Saturn, 3 radii | 31.7 | 14.3 | 34 | 14 |
| Moon, 100 km | 26.4 | 26.5 | 586 | 586 |

Of these the moons' shapes cost 17 to 26 % of a step low over Io, Europa and Ganymede, 5 to 11 % around Jupiter, and nothing elsewhere.

At the Moon the field to degree 50 is nearly all of a step. The page also reads the results faster: 5 ms instead of 25 for the first row, its text values being searched for special ones only if there are any.

**A moon of Jupiter in low orbit of another** cannot join the far bodies: what would be left out is 9e-9 m/s² for Europa seen from low Io orbit, 6e-10 for Ganymede and 1.7e-11 for Callisto, and
2.5e-11 for Io from Callisto. Each would save about 10 % of an evaluation.

**What it does to flights.** In orbit, no more than another tolerance does (300 km up, 1e-10 against 1e-13 with the bodies one by one: 8, 292 and 6,780 m after 1, 7 and 30 days before; 10, 197 and 4,460 m now). Between planets, flybys enlarge it.
First flyby of each campaign reference, change of its altitude in km:

| Mission | Old code, one tolerance to another (1e-10, 1e-11, 1e-12): median, most | New code against old: median, most |
|---|---|---|
| venus-flyby | 8, 110 | 11, 123 |
| mars-flyby | 51, 125 | 33, 152 |
| venus-to-mercury | 5, 16 | 8, 20 |
| jupiter-saturn | 48, 297 | 40, 264 |

The new code is as far from the old as the old is from itself, and to neither side by more than twice the scatter's error. But references tuned to pass a second planet closely did not all survive: `venus-to-mercury` and `jupiter-saturn` from Tanegashima ended in impacts
(the old code hits Saturn with the latter too, at 1e-10 and at 1e-12), and MESSENGER and Parker missed their second and third Venus flybys (with the old code too, at 1e-10 and 1e-12). They were solved again.

**Tried and left out:** SIMD for the bodies' places and for the point masses. No gain.

## A coarser preview

Drag previews fly the Moon's field to degree 20, at the plan's own tolerance (`src/app/rough-preview.ts`). The scored replay,
always the whole field, replaces it; nothing is scored, saved or submitted from a preview. Previews of models 3 to 5 fly exactly as their replays do. To compare, `?preview=off` in the page's
address previews with the whole field, `?preview=16` with another degree, and `?preview=20,1e-9` also at that tolerance. How far the picture moves then, in 7 orbits from 60 to 200 km, with the camera 9,000 km away and 1,000 pixels of map height
(1 pixel is 8.4 km). "Line" is the last orbit drawn, "craft" where the craft is on it at the end:

| Preview | Month at 100 km, ms | Line, 4 days | Line, 30 days | Craft, 4 days | Craft, 30 days |
|---|---|---|---|---|---|
| Whole field | 504 | 0 | 0 | 0 | 0 |
| Degree 30 | 196 | ≤ 1.8 km, 0.2 px | ≤ 6.8 km, 0.8 px | ≤ 5 km, 0.6 px | ≤ 42 km, 5 px |
| Degree 20 | 91 | ≤ 2.3 km, 0.3 px | ≤ 12.4 km, 1.5 px | ≤ 6 km, 0.7 px | ≤ 88 km, 10 px |
| Degree 20, 1e-9 | 68 | ≤ 2.2 km, 0.3 px | ≤ 12.3 km, 1.5 px | ≤ 6 km, 0.7 px | ≤ 105 km, 13 px |
| Degree 16 | 62 | ≤ 3.5 km, 0.4 px | ≤ 10 km, 1.2 px | ≤ 10 km, 1.2 px | ≤ 152 km, 18 px |

At 1e-8 the craft is 1,800 km off after a month: too loose.

## Degree falling with altitude

Every degree has its own C2 taper (the quintic step already in use) from the radius where its rms acceleration falls to a threshold, over a quarter of that
radius; degrees 2 to 4 keep 136 to 170 lunar radii. With 1e-12 m/s², the rule of the older tapers:

| Degree | Full up to, km altitude | Zero from | | Degree | Full up to | Zero from |
|---|---|---|---|---|---|---|
| 5 | 22,896 | 29,055 | | 25 | 1,753 | 2,626 |
| 8 | 9,502 | 12,312 | | 31 | 1,327 | 2,093 |
| 13 | 4,353 | 5,876 | | 43 | 893 | 1,551 |
| 19 | 2,530 | 3,597 | | 50 | 743 | 1,364 |

Difference from degree 50 everywhere, 30 days, 12 orbits (100 km periapsis with 3,000, 10,000 and 30,000 km apoapsis; circular at 500, 1,000 and 3,000 km), median / largest, km:

| Scheme | 1 d | 7 d | 30 d |
|---|---|---|---|
| per degree, 1e-12, width 0.25 | 0.001 / 0.003 | 0.009 / 0.042 | 0.24 / 0.48 |
| per degree, 1e-12, width 0.1 | 0.001 / 0.004 | 0.015 / 0.035 | 0.24 / 0.38 |
| per degree, 1e-12, width 0.5 | 0.001 / 0.002 | 0.011 / 0.051 | 0.11 / 0.39 |
| per degree, 1e-10 | 0.000 / 0.004 | 0.009 / 0.052 | 0.09 / 0.53 |
| per degree, 1e-8 | 0.001 / 0.005 | 0.026 / 0.101 | 0.29 / 0.77 |
| bands 8/16/30/50, 1e-12 | 0.000 / 0.002 | 0.009 / 0.055 | 0.03 / 1.07 |
| bands 8/16/30/50, 1e-10 | 0.001 / 0.004 | 0.017 / 0.092 | 0.18 / 0.67 |
| degree 50 against 120 | 0.063 / 0.099 | 0.49 / 1.12 | 1.28 / 2.74 |

All schemes are at the noise floor, and none changes the number of steps by more than 1 %. In circular orbits at 50 and 100 km every one of them is
identical to the untapered field, bit for bit in the positions printed (0.1 mm).

## Frame

- The file's label: principal axes of DE421. DE440's own coefficients (degrees 2 to 4, in the game today) are in principal axes too: they agree with
  the file's to about 1e-5 of J3 and J4 and 3e-5 of J2.
- The engine turns the Moon with the IAU model (pck00011, libration terms), whose axes are the mean-Earth ones. Against DE440's lunar kernel
  (`moon_pa_de440_200625.bpc`, 1968 to 2100): from principal axes it is a constant turn of 0.5, −78.9, −67.8 arcsec about x, y, z (879 m on the surface on average,
  987 at most); from DE440's mean-Earth axes 76 m rms, 148 m at most.
- So **the degree 4 field was applied about 880 m off**.
- Turning the coefficients into the mean-Earth frame is exact (a turn mixes orders of one degree only), needs no work in flight, and leaves only the 76 m of the IAU model.

Effect on 12 orbits at 50 and 100 km, km, median / largest:

| | 1 d | 7 d | 30 d |
|---|---|---|---|
| Degree 50, unturned coefficients | 0.035 / 0.117 | 0.23 / 0.72 | 1.4 / 2.8 |
| Degree 4, unturned (as today) | 0.016 / 0.025 | 0.09 / 0.19 | 0.6 / 1.9 |
| Left over: a 76 m turn about the pole | 0.003 / 0.015 | 0.05 / 0.14 | 0.8 / 1.6 (noise) |

## Coefficients

- The file is fully normalized, radius 1738.0 km (DE440's AM), GM 4902.799806932 km³/s² (DE440: 4902.800118458, 6e-8 more). The script scales by the ratio.
- The unnormalized recursion of `gravity.rs` overflows from degree 150 ((2n − 1)!! passes 1.8e308), and the conversion factor 1/(n + m)! underflows from
  n + m = 171 (degree 86) unless taken in square roots. `fine_field.rs` works with normalized numbers of ordinary size at every degree here.
- Rounding the coefficients to 1e-12 or 1e-13 changes a flight by no more than the noise floor.

| Degree | Numbers | float64, raw / brotli | float32 | Integers of 1e-13, varint |
|---|---|---|---|---|
| 8 | 77 | 0.6 / 0.6 kB | 0.3 / 0.3 | 0.3 / 0.3 |
| 16 | 285 | 2.3 / 2.2 | 1.1 / 1.1 | 1.1 / 1.1 |
| 30 | 957 | 7.7 / 7.3 | 3.8 / 3.6 | 3.7 / 3.3 |
| 50 | 2,597 | 20.8 / 19.7 | 10.4 / 9.7 | 9.6 / 8.3 |
| 80 | 6,557 | 52.5 / 49.7 | 26.2 / 24.4 | 22.2 / 19.5 |

## The shipped flights under degree 50 (per-degree tapers, DE440's J2 kept outside)

This is what the lunar field alone changes. "Far bodies together" above has since changed every flight by rounding.

Every campaign reference (71) and the three historical flights, flown with both fields.

- **Bit-identical (52 references, Parker, MESSENGER):** every one that stays more than 170 lunar radii from the Moon: all of plane-change, geo-from-leo and its comsat,
  the Venus, Mars, Mercury, Jupiter–Saturn and solar-escape missions, and earth-escape from five of six sites.
- **Different digest (19 references and the L1 station):** earth-escape from Vandenberg (88.9 radii away), lunar-flyby, lunar-free-return and lunar-orbit from every site.
- **All 71 still succeed as they are.** Delta-v to 0.1 m/s is the same everywhere; time changes by one second on lunar-orbit from Vandenberg and Tanegashima (its par site, 368,640 → 368,641 s).

## What was checked

- Plans of models 3 to 5 give every frozen answer they gave, natively and in WebAssembly. Model 6's own are beside them, with a low and an eccentric lunar orbit
  (`src/fixtures/model6-replay.ts`) flown on x86 and Arm, and in Chromium, Firefox and WebKit.
- The new field flies the same digests natively, in scalar and in SIMD WebAssembly (degrees 50 and 80, five altitudes).
- `fine_field.rs` against `gravity.rs` with random coefficients to degree 80, poles included (unit test), and with GRAIL's to 120.
- The turned coefficients give the same potential at the same physical point as the originals to 2e-15 (a separate Python evaluation).

## Every sweep case

Bold: day of the impact within 180. Otherwise the lowest altitude. (Nothing starting at 200 km hits.)

| Case | Today | 8 | 16 | 30 | 40 | 50 | 60 | 80 | 120 |
|---|---|---|---|---|---|---|---|---|---|
| 30_i5_n0 | **5.9** | **2.8** | **3.2** | **2.7** | **2.5** | **2.5** | **2.4** | **2.4** | **2.4** |
| 30_i5_n90 | **5.0** | **3.2** | **3.5** | **3.2** | **3.1** | **3.0** | **2.9** | **3.1** | **3.1** |
| 30_i5_n180 | **4.8** | **2.8** | **4.1** | **2.6** | **3.0** | **3.0** | **2.7** | **2.8** | **2.8** |
| 30_i20_n0 | **13.8** | **11.0** | **5.9** | **8.6** | **11.0** | **11.8** | **11.5** | **11.9** | **11.9** |
| 30_i20_n90 | **5.4** | **4.8** | **4.6** | **4.6** | **4.6** | **4.5** | **4.5** | **4.5** | **4.5** |
| 30_i20_n180 | **5.6** | **13.6** | **13.4** | **13.3** | **13.5** | **13.6** | **12.9** | **13.1** | **13.0** |
| 30_i40_n0 | **29.9** | **5.3** | **5.6** | **5.7** | **5.7** | **5.6** | **5.7** | **5.7** | **5.7** |
| 30_i40_n90 | **38.9** | **10.2** | **4.5** | **4.9** | **4.1** | **4.5** | **4.8** | **4.8** | **4.8** |
| 30_i40_n180 | **46.7** | **18.0** | **16.0** | **11.4** | **10.6** | **10.7** | **12.5** | **10.8** | **10.7** |
| 30_i60_n0 | **6.7** | **45.3** | **22.4** | **24.7** | **25.1** | **24.8** | **24.5** | **24.1** | **24.0** |
| 30_i60_n90 | **18.0** | **5.4** | **5.6** | **25.1** | **7.8** | **7.5** | **7.3** | **7.6** | **7.6** |
| 30_i60_n180 | **6.5** | **9.9** | **9.3** | **9.6** | **10.0** | **8.0** | **7.0** | **7.1** | **6.9** |
| 30_i75_n0 | **12.4** | **9.8** | **8.8** | **8.8** | **9.1** | **9.1** | **9.1** | **9.1** | **9.1** |
| 30_i75_n90 | **82.0** | **3.2** | **3.2** | **3.1** | **2.9** | **2.9** | **3.0** | **2.9** | **2.9** |
| 30_i75_n180 | **7.6** | **6.8** | **7.6** | **7.6** | **7.3** | **7.3** | **7.3** | **7.3** | **7.4** |
| 30_i90_n0 | **50.3** | **28.1** | **49.9** | **21.8** | **22.5** | **35.4** | **28.2** | **25.1** | **25.0** |
| 30_i90_n90 | **56.9** | **21.7** | **43.1** | **15.3** | **15.4** | **15.6** | **15.6** | **15.6** | **15.7** |
| 30_i90_n180 | **61.2** | **28.4** | **36.3** | **20.5** | **22.0** | **22.5** | **22.5** | **22.3** | **22.2** |
| 30_i110_n0 | **7.0** | **6.7** | **7.4** | **7.8** | **7.9** | **7.9** | **7.9** | **8.0** | **8.2** |
| 30_i110_n90 | **18.3** | **16.2** | **4.0** | **4.5** | **4.6** | **4.5** | **4.8** | **4.9** | **5.0** |
| 30_i110_n180 | **9.8** | **10.1** | **9.4** | **9.2** | **9.2** | **9.3** | **9.2** | **9.1** | **9.2** |
| 30_i150_n0 | **33.6** | **13.6** | **15.5** | **15.5** | **16.0** | **15.8** | **15.7** | **15.6** | **15.6** |
| 30_i150_n90 | **10.6** | **6.6** | **4.8** | **5.5** | **5.2** | **5.1** | **5.0** | **4.9** | **4.9** |
| 30_i150_n180 | **18.3** | **6.7** | **6.3** | **6.3** | **6.6** | **6.3** | **6.3** | **6.2** | **6.1** |
| 50_i5_n0 | **12.2** | **4.9** | **5.8** | **4.7** | **4.3** | **4.2** | **4.2** | **4.2** | **4.1** |
| 50_i5_n90 | **10.8** | **5.6** | **6.6** | **5.8** | **6.3** | **6.1** | **6.1** | **6.0** | **5.9** |
| 50_i5_n180 | **9.6** | **5.5** | **8.5** | **6.7** | **18.3** | **6.7** | **6.8** | **6.7** | **6.9** |
| 50_i20_n0 | **75.7** | **15.0** | **9.7** | **14.2** | **14.5** | **14.9** | **14.9** | **15.1** | **15.2** |
| 50_i20_n90 | 5 km | **9.1** | **8.4** | **8.6** | **8.5** | **8.7** | **8.6** | **8.6** | **8.6** |
| 50_i20_n180 | **41.3** | **24.6** | **18.0** | **18.7** | **20.0** | **20.9** | **20.2** | **20.6** | **20.1** |
| 50_i40_n0 | **57.8** | **9.4** | **7.8** | **7.6** | **7.7** | **7.6** | **7.7** | **7.7** | **7.7** |
| 50_i40_n90 | 8 km | **13.3** | **12.5** | **12.8** | **13.2** | **13.2** | **13.4** | **13.4** | **13.3** |
| 50_i40_n180 | **96.2** | **22.6** | **19.3** | **19.1** | **19.3** | **19.3** | **19.5** | **19.4** | **19.4** |
| 50_i60_n0 | **38.3** | **72.2** | **43.3** | **49.4** | **49.6** | **49.1** | **48.9** | **48.7** | **47.8** |
| 50_i60_n90 | 4 km | **31.2** | **30.2** | **31.2** | **30.8** | **30.7** | **30.6** | **30.9** | **30.9** |
| 50_i60_n180 | 6 km | **36.3** | **29.4** | **32.5** | **33.8** | **32.6** | **32.1** | **31.3** | **31.3** |
| 50_i75_n0 | 4 km | **75.9** | **11.3** | **11.3** | **11.7** | **11.7** | **11.7** | **11.7** | **11.7** |
| 50_i75_n90 | **163.0** | **30.8** | **74.0** | 10 km | 9 km | 6 km | 1 km | **138.6** | **138.4** |
| 50_i75_n180 | **63.1** | **9.3** | **10.0** | **10.0** | **9.8** | **9.9** | **9.8** | **9.8** | **9.8** |
| 50_i90_n0 | **128.6** | **55.3** | **131.4** | **47.3** | **49.5** | **52.1** | **52.2** | **52.1** | **52.1** |
| 50_i90_n90 | **111.5** | **49.5** | **136.8** | **42.0** | **42.9** | **43.3** | **55.0** | **54.6** | **54.8** |
| 50_i90_n180 | **116.6** | **56.2** | **117.7** | **35.9** | **49.0** | **60.7** | **55.6** | **50.0** | **49.9** |
| 50_i110_n0 | **40.3** | **9.3** | **10.4** | **10.9** | **11.3** | **11.4** | **11.5** | **11.5** | **11.5** |
| 50_i110_n90 | **159.7** | **18.7** | **76.2** | **103.4** | 1 km | **160.6** | **160.2** | **104.3** | **103.8** |
| 50_i110_n180 | 9 km | **51.5** | **166.7** | **12.9** | 0 km | 1 km | 1 km | 1 km | 1 km |
| 50_i150_n0 | **64.8** | **54.8** | **22.5** | **22.9** | **22.6** | **22.4** | **22.5** | **22.5** | **22.5** |
| 50_i150_n90 | 3 km | **163.4** | **12.0** | **12.9** | **12.8** | **12.8** | **12.7** | **12.7** | **10.6** |
| 50_i150_n180 | **51.0** | **12.8** | **8.4** | **9.2** | **9.4** | **9.0** | **9.0** | **8.9** | **8.9** |
| 100_i5_n0 | 48 km | **40.1** | **37.6** | **14.9** | **14.4** | **14.5** | **14.6** | **14.6** | **14.6** |
| 100_i5_n90 | 50 km | **40.7** | **39.0** | **17.6** | **17.6** | **17.3** | **17.3** | **17.3** | **17.5** |
| 100_i5_n180 | 47 km | **50.4** | **73.8** | **50.0** | **49.1** | **50.2** | **50.1** | **50.0** | **50.1** |
| 100_i20_n0 | 51 km | 8 km | **40.4** | 1 km | 10 km | 13 km | 12 km | 12 km | 13 km |
| 100_i20_n90 | 60 km | **68.6** | **40.2** | **45.2** | **46.1** | **46.6** | **46.5** | **46.6** | **46.7** |
| 100_i20_n180 | 54 km | **76.4** | **47.8** | **52.1** | **52.7** | **53.8** | **53.2** | **53.3** | **53.2** |
| 100_i40_n0 | 36 km | **54.6** | **32.8** | **32.2** | **32.4** | **32.4** | **32.5** | **32.5** | **32.5** |
| 100_i40_n90 | 57 km | **61.7** | **39.5** | **39.2** | **39.6** | **40.1** | **40.5** | **40.3** | **40.3** |
| 100_i40_n180 | 42 km | **68.6** | **45.2** | **44.8** | **45.1** | **45.2** | **45.3** | **45.3** | **45.3** |
| 100_i60_n0 | 40 km | **153.0** | **97.8** | **105.9** | **105.8** | **103.2** | **103.1** | **103.1** | **103.1** |
| 100_i60_n90 | 58 km | **109.4** | **83.0** | **105.3** | **102.5** | **86.2** | **84.2** | **86.6** | **86.6** |
| 100_i60_n180 | 60 km | **136.7** | **80.8** | **88.5** | **88.8** | **88.5** | **88.4** | **88.3** | **88.3** |
| 100_i75_n0 | 58 km | **157.7** | 40 km | 52 km | 52 km | 52 km | 52 km | 53 km | 53 km |
| 100_i75_n90 | 51 km | **164.3** | 49 km | 66 km | 66 km | 66 km | 66 km | 66 km | 66 km |
| 100_i75_n180 | 34 km | **90.2** | 49 km | 47 km | 42 km | 44 km | 43 km | 43 km | 43 km |
| 100_i90_n0 | 40 km | **163.1** | 52 km | **146.6** | **158.7** | 0 km | **178.6** | **178.4** | **178.4** |
| 100_i90_n90 | 37 km | **144.1** | 49 km | **138.4** | **163.7** | **165.5** | **165.7** | **165.5** | **165.5** |
| 100_i90_n180 | 36 km | **152.0** | 46 km | **142.8** | **164.4** | **171.2** | **171.0** | **170.7** | **170.6** |
| 100_i110_n0 | 38 km | **65.2** | 15 km | 30 km | 31 km | 29 km | 28 km | 30 km | 30 km |
| 100_i110_n90 | 53 km | **73.8** | 24 km | 23 km | 33 km | 33 km | 32 km | 31 km | 30 km |
| 100_i110_n180 | 63 km | **107.9** | 50 km | 54 km | 56 km | 54 km | 53 km | 54 km | 54 km |
| 100_i150_n0 | 41 km | 22 km | **58.5** | **84.5** | **84.2** | **65.7** | **84.0** | **83.7** | **83.7** |
| 100_i150_n90 | 55 km | 54 km | **99.9** | 8 km | 14 km | 10 km | 9 km | 7 km | 6 km |
| 100_i150_n180 | 47 km | 29 km | **44.4** | **72.2** | **72.2** | **72.0** | **71.8** | **71.5** | **71.4** |
