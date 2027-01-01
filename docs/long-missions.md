# Very long missions

A Sandbox flight can last as long as the planet positions do: to January 1, 2500. Missions keep their own `maxDuration`.

## Limits, and where each is

| Limit | Value | Where | Why |
|---|---|---|---|
| Latest date | 2500-01-01 | `LIMITS.latest` (`src/mission/plan.ts`), the end of `src/data/checkpoints-2100-2500.bin` | No checkpoints after it |
| Earliest date | 1950 for what builds quickly, 1800 for a plan | `assetChunkRange`, `LIMITS.maxEpoch` | As before |
| Flight length in Sandbox | To the latest date | `flight-end.ts` `sandboxMost` | The same |
| Flight length, submitted plan | The mission's, at most 40 years and to 2100 | `SERVER_RULES`, checked before anything is flown | What a verdict costs |
| Events, integrator steps | 200,000 and 2,000,000 per flight | `core/src/mission/engine.rs` | #120: a flight left in a low orbit for decades ends there |

The texts in the app take their years from the data. To go further, generate more checkpoints and move `LATER_LAST_DAY` and `LIMITS.latest` (and
`planLimits` in `core/data/mission-data.json`, which is generated from them).

## The checkpoints

`sh core/scripts/gen-checkpoints.sh` makes them with the core's own integrator. It first makes the file for 1950 to 2100 again and stops unless it is, byte for byte, the one in the
repository; then it goes on from that one's last checkpoint. `core/tests/later.rs` checks the links between chunks (`LATER_EVERY=1`: all 1,570 of both files, bit for bit).
The later file (3.2 MB) is loaded the first time a date past 2100 is needed (`src/app/checkpoints.ts`), and never for an ordinary mission.

## How good the positions are

Distance from JPL Horizons, the worst of four instants of the year (`cargo test --release --test later against_jpl -- --nocapture`; planets with moons as the center of mass of the system, from the Sun;
moons from their planet, with the angle that is along the orbit):

| Body | 2050 | 2100 | 2190 | 2300 | 2499 |
|---|---|---|---|---|---|
| Mercury | 3 km | 8 | 14 | 33 | 53 |
| Venus | 3 | 6 | 13 | 24 | 49 |
| Earth and Moon | 6 | 13 | 26 | 44 | 81 |
| Mars | 19 | 27 | 40 | 44 | 212 |
| Jupiter | 12 | 15 | 34 | 51 | 85 |
| Saturn | 12 | 20 | 35 | 62 | 103 |
| Uranus | 136 | 156 | 337 | 738 | 1,137 |
| Neptune | 227 | 965 | 1,450 | 2,530 | 5,704 |
| Pluto | 214 | 743 | 2,618 | 6,342 | 7,105 |
| Moon | 199 (0.03°) | 423 (0.07°) | 877 (0.14°) | 1,442 (0.23°) | 2,614 (0.41°) |
| Phobos, Deimos | < 1 | < 1 | < 1 | 1 | 4 |
| Io | 6,445 (0.9°) | 12,784 (1.7°) | 24,495 (3.3°) | 38,695 (5.3°) | 64,323 (8.8°) |
| Europa | 3,085 (0.3°) | 5,974 (0.5°) | 11,658 (1.0°) | 18,270 (1.6°) | 30,478 (2.6°) |
| Ganymede | 1,084 | 2,157 | 4,107 | 6,454 | 10,764 (0.6°) |
| Callisto | 255 | 508 | 969 | 1,529 | 2,555 |
| Mimas | 6,243 (2.0°) | 13,307 (4.2°) | 24,225 (7.6°) | | |
| Enceladus | 905 | 1,818 | 3,458 (0.8°) | | |
| Tethys | 4,795 (0.9°) | 9,422 (1.8°) | 17,619 (3.4°) | | |
| Dione, Iapetus | 57, 155 | 67, 314 | 48, 584 | | |
| Rhea, Titan | 256, 1,143 | 628, 2,333 | 1,586, 4,390 | | |
| Miranda | 248 | 136 | 1,077 | 3,797 (1.7°) | |
| Titania, Oberon | 361, 6 | 726, 14 | 1,392, 27 | 2,227, 41 | |
| Triton, Charon | 334, 84 | 709, 168 | 1,460, 319 (0.9°) | | |

Empty: JPL has no positions of Saturn's moons after 2250, of Uranus's after 2399, and of Triton and Charon after 2199, so those cannot be checked.

So a tour of the planets is as good in 2190 as in 2100. Moons that go round quickly drift along their orbits: the system is real, but where Io or Mimas is on a day in the 2300s is not a
forecast. The game is the same for everyone all the same, as everyone has the same positions.

Also extrapolated past 2100: the turning of the planets and the directions of their poles (the IAU's formulas; the Earth's clock against atomic time), and with them gravity fields and
which side of a planet faces the Sun. The stars do not move. The path of Phobos and Deimos was fitted to 1900 to 2150 and holds (above). The shortcuts of the force model hold to 2500: bodies far away
taken together (under 1.2e-11 m/s², where it is under 1.1e-11 before 2100) and the bound on the small moons' acceleration, both tested.

## What a long flight costs

Positions come in chunks of 128 days, 1.6 MB and about 0.16 s of work each. A flight needs all of them once, and the replay worker keeps them, so an edit does not build them again.
Measured in Chromium on a 12-core Mac (M-series, other work going on) against a production build, memory being the page's process:

| Flight | Positions there after | Replay | Memory, peak |
|---|---|---|---|
| An ordinary mission | as before | as before | 0.42 GB |
| 161 years, 2027 to 2188 | 20 s (93 s without the pool's help) | 0.33 s | 1.9 GB |
| 470 years, 2027 to 2497 | 57 s | 1.7 s | 4.4 GB |

- `ChunkPool.feed`: when a flight misses more than 24 chunks the page's workers build from its end while the replay worker builds from its start, and the window shows how far it is.
- A run is not canceled for a newer edit when its worker holds more than 8 chunks the page has not: the new worker would have to build them again.
- The replay worker passes 2 GB of memory at some 400 years; `core-engine.ts` reads the core's addresses as unsigned for that. 4 GB is the most there can be.
- The planner holds the whole span of a tour too, on the page and in its worker: a tour of 161 years is there after 26 s and takes 3.3 GB. That is the next thing to make smaller.
- A flight that is open and shown on the Flyby chain tab needs no copy in the planner's worker: the page works its chain out. Two tours of all the planets, 16 stops each, in a headed Chromium: over 88 years the map was there
  0.4 s after the tab was opened, the Tisserand Graph could be looked at right away, and all plots were there after 16 s, with at most 0.5 to 0.8 GB more than before in the page's process; over 153 years 23 s and 0.6 GB.

## A tour of every outer planet

Earth, Venus, Earth, Earth (2:1), Jupiter, Saturn, Uranus, Neptune, Pluto, with a Falcon 9 and a 2 t probe (1.1 t of it propellant, 320 s), epoch 2027-01-10. "Find dates" took 40 s, nearly all of it loading positions, and
found a tour that leaves on 2028-03-23 for 4.29 km/s. "Use this chain" flew all eight legs in 33 s and passes Pluto at 498 km on 2161-11-08, 134 years later. Peak memory was 4.0 GB. The last leg, 79 years long, is aimed twice:
the solver's path and the replay end some 40 km apart after that time (`planner-core.ts` `leg`).
