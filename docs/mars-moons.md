# Phobos and Deimos

From physics model 7 on, Mars has its moons (#420): a craft feels them, can be aimed at them, passes them and hits them. `core/src/small_moons.rs` has the code,
`core/data/mars-moons.txt` the paths, `scripts/fit-mars-moons.py` makes that file.

## A path, not two more masses

The 29 massive bodies pull on one another and are integrated together at 1/32 day. Phobos goes round in 7.7 hours, which would take about four times the steps, for every
flight anywhere; and new masses in that sum would change every ephemeris chunk, every checkpoint and every flight. What the moons do to Mars is next to nothing: they move its center by
0.16 and 0.05 m.

So each follows a given path about the center of Mars, and pulls on the craft alone. In a chunk of the ephemeris their Chebyshev series come after the others, whose
numbers stay the same bit for bit (`a_chunk_begins_as_it_did`), as do the checkpoints and the world's fingerprint. In the lists of bodies they come last too. A flight of models 3 to 6 does not know of them.

On the craft each acts as a point mass, and its GM is taken from Mars's, which in the ephemeris is that of the whole system. Both terms are added after all the others, and only within
270,000 km of Mars, where far bodies are already taken together. Farther out a flight is model 6's to the last bit (`away_from_mars_nothing_changes`: 36 flights around the Earth, the Moon, Venus,
Mercury, Jupiter, Saturn and the Sun, the same steps, states and events).

## The paths, and how good they are

In the frame of Mars's pole at J2000, x + iy and z are sums of 40 terms (Phobos) and 60 (Deimos) in five angles: the moon's mean longitude, its periapsis and node, Mars's rotation and the Sun. They are fitted
to JPL's mar099 (Horizons), 363,000 instants for each moon from 1900 to 2150. The error, against states of days the fit never saw:

| | rms | 99 % within | worst |
| --- | --- | --- | --- |
| Phobos, 1900 to 2150 | 76 m | 160 m | 220 m |
| Deimos, 1900 to 2150 | 67 m | 133 m | 163 m |

The core evaluates them within that: over 240 of those states of each moon in `core/tests/small_moons.rs`, 180 m at worst for Phobos and 148 m for Deimos, 0.05 and 0.008 m/s. Its Chebyshev series are within 3 mm of the path.

GMs (708,754.6067 and 96,155.69648 m³/s²) are mar099's; mean radii (11.08 and 6.2 km) and rotation are the IAU's.

## Not stepping over them

A craft with nothing but Mars near takes steps of minutes, in which it goes hundreds of kilometers: enough to leap over a moon 12 km wide without feeling it. So near Mars each step is held to half the time in
which the craft could come to either moon at its present speed relative to it. This goes by the state at the start of the step alone, so a flight cut into slices takes the same steps (`core/tests/resume.rs`).

The event finder looks for the nearest point to a moon between steps too: the moon's acceleration is bounded, which says when a step can hold no turn, and otherwise it looks at 48 places in each of the moon's turns.

`no_flight_leaps_over_a_moon` flies 120 passes in the ordinary run and 3,000 with `FAR_EVERY=1`: at 0.1 to 8 km/s, begun up to three days before, a third of them aimed inside a moon. Every one aimed inside hits, at the loosest
tolerance a flight can have (1e-9), and the others pass as they should.

## What it costs

A flight in models 6 and 7, with its events, on an Apple M2 Max (`COST=1 cargo test --release --test small_moons cost`), least of five:

| Flight | Tolerance | Steps | Time, ms |
| --- | --- | --- | --- |
| 200 km over Mars, 30 days | 1e-8 | 5,545 → 5,609 | 52.6 → 60.8 (+15 %) |
| | 1e-10 | 10,540 → 10,535 | 84.4 → 98.6 (+17 %) |
| In a circle near Phobos's orbit, 30 days | 1e-10 | 1,301 → 1,393 | 14.9 → 18.5 (+24 %) |
| Between the moons, 30 days | 1e-10 | 549 → 727 | 6.4 → 9.4 (+47 %) |
| An ellipse through both orbits, 30 days | 1e-10 | 2,507 → 2,490 | 17.4 → 21.6 (+25 %) |
| 100,000 km from Mars, 100 days | 1e-10 | 106 → 305 | 2.5 → 6.1 |
| 300 km over the Earth, 30 days | 1e-10 | 7,656 → 7,656 | 74.0 → 75.1 |
| 100 km over the Moon, 30 days | 1e-10 | 25,046 → 25,046 | 537 → 539 |
| Around the Sun, 700 days | 1e-10 | 63 → 63 | 2.2 → 2.2 |

A chunk of the ephemeris (128 days) takes 5 ms more to make and holds 18 % more numbers (245,607; some 295 kB more).

The verifier's worst case stays the one low over the Moon, about 26 s of its 45 s: at most 21 chunks take 0.1 s more here, some 0.3 s on the slower machine it runs on. The same budget of 100,000 steps
spent low over Mars takes about a tenth to a sixth longer than before and takes about half of what it does over the Moon.

## Keeping near them

Neither moon has ordinary orbits, but a craft can stay with both, and does in the core. On an orbit around Mars much like the moon's own it goes around the moon, backwards as seen from it: a *quasi-satellite*, which JAXA's
MMX is to be at Phobos. 30-day flights in model 7 (`core/tests/near_small_moons.rs`, `STUDY=1`), begun where the moon is nearest to Mars, that far outward of it, at the backward speed that keeps the
craft nearest (found by flying). Speeds are from the moon, in axes that do not turn. From three dates between 2027 and 2034; distances are from the moon's center, over all three.

| Start | Speed | 30 days |
| --- | --- | --- |
| Phobos, 13 km | 8.02 to 8.10 m/s | stays, 12.3 to 15.5 km |
| Phobos, 15 km | 7.43 to 7.77 m/s | stays, 11.1 to 18.4 km |
| Phobos, 20 km | 7.59 to 7.64 m/s | stays, 17.7 to 28.4 km |
| Phobos, 30 km | 8.45 to 8.52 m/s | stays, 29.0 to 49.7 km, if exact: 0.1 m/s off, it hits or leaves within 4 to 18 days |
| Phobos, 50 km | 12.13 to 12.14 m/s | stays, 50 to 95 km; also 0.3 m/s off (44 to 126 km) |
| Phobos, 100 km | 23.16 to 23.17 m/s | stays, 100 to 200 km; also 0.3 m/s off |
| Phobos, 13 to 16 km, circular speed, forwards | 6.6 to 7.4 m/s | hits after 2 h, or is 1,000 km away after 11 to 13 h |
| Phobos, 13 to 16 km, circular speed, backwards | 6.6 to 7.4 m/s | hits after 0.9 to 1.3 h |
| Deimos, 8 / 15 / 30 km | 3.50 / 2.71 / 2.52 m/s | stays, 7.8 to 8.3 / 14.7 to 16.9 / 29.6 to 44.1 km |
| Deimos, 50 / 100 km | 3.20 / 5.83 m/s | stays, 50 to 91 / 100 to 197 km |
| Deimos, 7.3 to 9 km, circular speed, either way | 3.3 to 3.6 m/s | stays, 6.7 to 9.9 km: real, if uneven, orbits |

(At 15 and 30 km from Phobos, one date needed a search over all 30 days; the best start for 10 days hit after 22 and 17 days.)

Phobos's gravity matters at 50 km: from the same start without it (model 6) the craft goes through where Phobos is after 17 hours. Wide paths are Mars's doing, though: without the moon's gravity a start of
their own, 11.52 m/s, stays at 50 to 101 km too, but once around takes as long as Phobos's own turn, where its gravity makes it 7 % shorter.

Mimas is alike: 20 and 40 km up, circular speed forwards hits within 2 hours, and backwards stays 30 days.

The moons are points and spheres here. Below some 20 km the real, uneven gravity would matter, and the real ground of Phobos reaches 13.9 km from its center, higher than the lowest of these paths (#439). The app has no way to start on one yet (#445).

Constants and Mars's field are those of the Principia mod for KSP, near enough that the same flights should do the same there: GM of Phobos and Deimos as ours, which are written to ten digits, the same mean radii,
and a field of Mars from JPL's MRO120D to degree 10, where ours is MRO120G to degree 18 (to degree 10 no coefficient differs by more than 1.2e-9). Not flown there.

## Moons without ordinary orbits

Mars's pull takes over 7 km from the center of Phobos, inside it, and 8 km from Deimos's, 2 km above the ground. Like Mimas, neither has a sphere of influence (`core/src/mission/sandbox.rs`), and the app goes by
that, not by name:

- **Aiming a flyby** works. Where other bodies are aimed at from the edge of their sphere, these are aimed at 1/50 and 1/500 of their own turn before the pass (`transfer.ts` `stagingOffsets`).
- **On the map** they are named like other moons, and like them they are left out where their orbit is only a few pixels wide (`far-moons.ts`), unless in focus, targeted or the center of the frame.
- **Passes, targets and impacts** are found and shown as for other bodies.
- **Virtual orbits, and starts in orbit** say why no ellipse there lasts, and that a craft can still keep near (`no-orbits.ts`). A virtual orbit stays around the planet.
- **Capture, moon tours and flyby chains** leave them out: they bend no path that a craft would notice.

## What is drawn

Both are drawn with their real shapes and maps (`src/app/moon-shapes.ts`, sources in `src/assets/planets/CREDITS.md`), turned by the IAU rotation. **A flight knows only the sphere of the mean radius.** The ground drawn is:

| | Radius flown | Ground from that sphere | rms |
| --- | --- | --- | --- |
| Phobos | 11.08 km | −3.0 to +2.8 km | 1.1 km |
| Deimos | 6.2 km | −2.6 to +2.5 km | 0.9 km |

So a craft can be seen to end up to 3 km over the ground, in Stickney for instance, or to go through a ridge without harm. Gaskell's Phobos is some 20 m good; Thomas's Deimos is off by about 400 m from 200° to 355° west, and
its map is blurred there. The 4 % of Deimos that no spacecraft had photographed for that map is a flat tone.
