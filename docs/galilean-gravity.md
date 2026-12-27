# The shapes of Jupiter's large moons

From physics model 6 on a craft feels J2 and C22 of Io, Europa, Ganymede and Callisto (`core/src/galilean.rs`). In models 3 to 5 the
four are point masses, and those plans keep their bits. The moons' own motion, and Jupiter's, does not feel these terms: nothing about the ephemeris changes.

## Values

Unnormalized, in units of 1e-6, with 1σ uncertainties:

| Moon | Radius, km | J2 | C22 | J2 / C22 | Source |
|---|---|---|---|---|---|
| Io | 1829.4 | 1834.6 ± 1.5 | 549.6 ± 0.3 | 3.338, measured | Park et al. 2025, Nature 638, 69 ([doi](https://doi.org/10.1038/s41586-024-08442-5)), Extended Data Table 1: Galileo and Juno, permanent tide included |
| Europa | 1565.0 | 461.39 ± 7.84 | 138.42 ± 2.35 | 10/3, **assumed** | Gomez Casajus et al. 2021, Icarus 358, 114187 ([doi](https://doi.org/10.1016/j.icarus.2020.114187)), Table 2, solution B |
| Ganymede | 2631.2 | 133.0 ± 6.8 | 39.56 ± 1.73 | 3.362, measured | Gomez Casajus et al. 2022, GRL 49, e2022GL099475; coefficients and covariance: [Zenodo 6949645](https://doi.org/10.5281/zenodo.6949645) |
| Callisto | 2410.3 | 32.7 ± 0.8 | 10.2 ± 0.3 | 3.21, **assumed hydrostatic** | Anderson et al. 2001, Icarus 153, 157 ([doi](https://doi.org/10.1006/icar.2001.6664)); as a file: [Zenodo 10817282](https://doi.org/10.5281/zenodo.10817282) |

- **Europa's J2 is not really measured.** Without the assumption the same data give 437.59 ± 77.47 (solution A), and C22 hardly moves (138.62 ± 2.44).
- **Callisto.** The paper itself is behind a paywall: the numbers are from its abstract and from the Zenodo file, which agree on J2 and C22. That
  equilibrium was assumed is as later papers describe it. New analyses were announced in 2026 (Cascioli et al., Petricca et al.); no published values were found.
- **Ganymede** is given normalized: J2 = 5.948167e-5 × √5, C22 = 6.128513e-5 × √(5/12).
- **For comparison, JPL's jup365** (whose GMs the game uses) lists, J2 / C22: Io 1823.6 / 549.7 at 1829.4 km, Europa 438.9 / 132.4 at 1562.6, Ganymede
  133.5 / 40.0 at 2631.2, Callisto 36.6 / 10.0 at 2410.3. Older values: Io 1845.9 ± 4.2 / 553.7 ± 1.2 (Anderson et al. 2001, 1821.6 km), Europa
  435.5 ± 8.2 / 131.5 ± 2.5 (Anderson et al. 1998).
- **GM.** What a flyby measures is GM × J2 × radius². The GMs are jup365's; those published with the older fields differ from them by at most
  2.5e-6 of their size (1.2e-4 for the 1996 Ganymede one, whose field is not used), so rescaling would not change a digit above. The two Gomez Casajus papers and Park et al. do not state the GM in what was read.

**Left out:**

- **S22, C21 and S21.** They say how far the long axis and the pole are from the axes of the frame used. A moon that keeps one face to its planet settles with its long
  axis on the planet and its equator in its orbit, so in the frame below they are 0 to within what is known. Published: Io S21 −4.0 ± 0.8, S22 0.5 ± 0.3,
  C21 0.0 ± 0.1; Europa C21 4.3 ± 11.7, S21 7.4 ± 10.2, S22 −6.65 ± 2.51; Ganymede C21 −4.4 ± 2.3, S21 −8.0 ± 6.9, S22 1.1 ± 1.8; Callisto C21 0.0 ± 0.3,
  S21 0.0 ± 1.6, S22 −1.1 (± 0.3 in the file, ± 10.3 in the abstract as indexed). Io's S21 is the only one far from 0: a tilt of about 0.3° (S21 / (J2 − 2 C22))
  between its axis and the pole of the frame of that paper, which can not be carried over to this one.
- **Everything above degree 2.** The data of Io and Callisto show nothing of it. Ganymede's solution goes to degree 5, but only one of its 27
  higher coefficients is over 2σ (S33, 2.7σ), and they are held down by an assumed size.
- **Tides**, as for the other bodies.

## Frame

The pole is the IAU one (pck00011). In this game's ephemeris it stays within 0.014° of the normal of the moon's orbit, 1951 to 2099.

The IAU prime meridians follow craters, and do **not** face Jupiter exactly. Mean east longitude of Jupiter in the IAU frame, from this ephemeris:

| | 1951 | 2000 | 2026 | 2099 | Line used: at J2000, per century |
|---|---|---|---|---|---|
| Io | 0.33° | −0.45° | −0.85° | −1.98° | −0.437°, −1.567° |
| Europa | −1.31° | −1.54° | −1.71° | −2.03° | −1.538°, −0.465° |
| Ganymede | −2.45° | −2.42° | −2.39° | −2.32° | −2.408°, 0.095° |
| Callisto | 0.83° | 0.85° | 0.85° | 0.91° | 0.860°, 0.066° |

So the meridian is turned by that line, and then faces Jupiter's mean place within 0.05° in every year. This needs no work in flight. An axis 2.4° off would have made an error of 8 % of
C22, more than its uncertainty. The measurements agree that the axis faces Jupiter and not the meridian: Europa's S22 above puts it at −1.4° ± 0.5° (½ atan S22/C22), where Jupiter was
at −1.5° in Galileo's years. Ganymede's field was fitted in a frame that faces Jupiter in the same way, and Io's in one defined by the direction of Jupiter.
Jupiter itself swings about the axis by twice the orbit's eccentricity (0.5° at Io, 1.1° at Europa), as it does for a moon that turns evenly.

## Reach

Each field, J2 included, is whole up to where its largest pull falls to 1e-12 m/s² (the rule of the other fields) and fades to exactly 0 over a further quarter of that distance, by the same quintic step:

| | Whole to, km | 0 from, km |
|---|---|---|
| Io | 625,984 | 782,480 |
| Europa | 351,130 | 438,912 |
| Ganymede | 441,602 | 552,002 |
| Callisto | 276,850 | 346,063 |

The J2 of the planets has no such end. These have one so that flights elsewhere keep their bits and their speed: from 2.4 million km from Jupiter on, the four cost one comparison.
Below the surface they fade out by 0.9 of the radius, as the Moon's field does: the corrector aims through the center.

## What it does

Circular orbits 100 km up, tolerance 1e-12, from 2026-12-31, against point masses. Difference in the craft's place, and the day of the impact within 300:

| Inclination | Io: 1 d / 7 d, km | impact | Europa: 1 d / 7 d, km | impact | Ganymede: 1 d / 7 d, km | impact | Callisto: 1 d / 7 d, km |
|---|---|---|---|---|---|---|---|
| 0° | 1449 / 1674 | none | 256 / 1714 | none | 87 / 610 | none | 17 / 121 |
| 45° | 1065 / 3685 | 22.7 → none | 192 / 1215 | 132 → none | 82 / 417 | none | 11 / 75 |
| 60° | 855 / 3813 | 12.2 → 8.5 | 158 / 942 | 74.0 → 60.8 | 79 / 314 | none → 273 | 9 / 51 |
| 80° | 642 / 3308 | 9.8 → 8.5 | 127 / 671 | 56.8 → 53.1 | 76 / 212 | 233 → 225 | 6 / 28 |
| 90° | 594 / 3088 | 9.9 → 8.9 | 122 / 621 | 54.8 → 53.5 | 76 / 194 | 215 → 218 | 6 / 26 |
| 110° | 646 / 3275 | 11.6 → 9.3 | 138 / 736 | 59.0 → 54.1 | 77 / 244 | 223 → 214 | 7 / 38 |

Most of the difference in place is along the orbit: the pull is a little stronger, so the period differs. Jupiter's tide is what brings steep orbits down, with or without these terms.

## Cost

Measured before far bodies were taken together, which halved these times. Inside Jupiter's place (3.4 million km) the shapes are added there too (`spacecraft.rs` `pull_near`); all four end within
2.25 million km of Jupiter, so none is cut off at its edge. The unit test `jupiters_moons_keep_their_shapes_near_it` holds it to that. Times of both together: `docs/lunar-gravity.md`.

Scored replay, native, µs per accepted step, tolerance 1e-10, on an Apple M2 Max shared with other jobs (1-minute load 4 to 7 of 12 cores), December 2026: least of 8 × 15 runs, before and after in turn.

| Flight | Steps | Before | After | |
|---|---|---|---|---|
| Earth, 300 km | 2,417 | 13.75 | 13.85 | same digest |
| Moon, 100 km | 2,857 | 25.4 | 26.0 | same digest |
| Between the planets | 82 | 101.5 | 100.4 | same digest |
| Jupiter, 4,000 km up | 2,775 | 28.8 | 29.5 | +2.5 % |
| Europa, 100 km | 956 | 15.2 | 16.2 | +6 % |
| Around Jupiter, 1.45 million km out | 643 | 68.9 | 68.9 | |

Outside Jupiter's system the digests are the same and the times differ by noise. Low Jupiter orbit pays for one field, Io's, which reaches it at under 1e-11 m/s².

At the leaderboard's tolerances (1e-12 to 1e-10), least of 3 × 3 runs of some 20,000 steps:

| | 1e-12 | 1e-10 |
|---|---|---|
| Moon, 200 km (the verifier's worst case so far) | 27.4 → 27.4 | 29.9 → 30.2 |
| Io, about 100 km | 13.2 → 14.4 | 14.8 → 16.6 |
| Europa, 100 km | 13.4 → 14.5 | 15.1 → 16.3 |
| Ganymede, about 100 km | 14.1 → 14.9 | 16.4 → 17.0 |
| Around Jupiter between Io and Europa | 28.1 → 28.7 | 39.3 → 40.2 |
| Around Jupiter across the moons' orbits | 29.3 → 29.8 | 40.1 → 41.0 |

**The verifier**, by estimate from the Mac, not measured on the Lambda: its worst case stays the lunar one, about 26 s of 45 s. A low orbit of Jupiter or one of its moons that uses the whole budget of
100,000 steps costs at most as much per step as the lunar one (last table). Orbits among the moons cost more per step at 1e-10, with or without these terms, but take some 7 to 10
steps a day, so the longest flight a mission allows (2,922 days) has under 30,000 of them: 1.2 s here, against 3.0 s for the lunar worst case.

## The campaign

This is what the shapes alone change, against the rest of model 6. The same release takes far bodies together (`docs/lunar-gravity.md`), which changes every flight by rounding and
some mission versions; the README's release section has the sum.

`jupiter-saturn` and `solar-escape` pass Jupiter: all 12 references still succeed, with new digests and the same delta-v, time and score, so neither mission's version changes.
Every other reference, the historical flights and the plans of models 3 to 5 give the digests they gave.

## What was checked

Unit tests in `galilean.rs`: the pull against `gravity.rs`'s general recursion and against the slope of the potential written out in latitude and longitude; the long axis
against Jupiter's direction in the ephemeris, and the sign of the pull over it and over the pole; the fades; the same bits for models 3 to 5 everywhere and for model 6 away from Jupiter; the turn of the node
over 200 orbits against −3/2 n J2 (R/a)² cos i (within 0.8 % at Io, where the next order in J2 shows, and 0.2 % or better at the others).
`src/fixtures/model6-replay.ts` has a low Europa orbit and a flight from Io out through the fades, for every engine.
