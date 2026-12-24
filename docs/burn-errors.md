# Burn errors and tracking: where the numbers come from

How far off is a burn, really? This is the evidence for physics model 5's numbers (`src/mission/plan.ts` `BURN_ERRORS`,
flown by `core/src/mission/dispersion.rs`) and for how fast a burn's result becomes known (`src/app/tracking.ts`
`TRACKING`). Issue #243.

Every number in the model is 1 sigma. Where a source gives 3 sigma, it was divided by three.

## The model

| Engine | Along the thrust | Across it, per axis |
| --- | --- | --- |
| Shuts down on command (all liquids) | 0.02 s x thrust / mass at cutoff + 0.035 % of the burn's delta-v | 0.05° |
| Cannot shut down (solids) | 0.113 % of the burn's delta-v | 0.5° |

- **Along the thrust, liquids.** Guidance stops the engine when the speed gained is right, so what is left is the engine's tail-off
  (0.02 s of full thrust: worst for a big engine on a nearly empty stage) and the navigation's own error (a share of what it
  measured). One draw moves both, so the errors add; where the two terms are about equal, that is up to 1.4 times their root sum square.
- **Solids** burn all they have. What varies is the total impulse, so the error is a share of the delta-v and shutting down earlier
  cannot help.
- **Why one law and not classes by thrust.** Models 3 and 4 had three classes of cutoff time (0.07, 0.25 and 0.8 s) and no share of
  the delta-v. The published figures do not divide by thrust: launchers from 25 kN to 1 MN all come out at 0.5 to 3 m/s
  after a long burn. Two numbers reproduce them, and nothing jumps at a class boundary.
- **The mass is the one at cutoff.** The editor used to divide by the mass at ignition (#243), which halved the shown error of
  a burn that uses up half the craft.

## Launchers

Published injection accuracy, turned into an error of the last burn. For a geostationary transfer orbit, 1 m/s at the 185 km perigee
moves the apogee by about 61 km. The published figures are for the whole flight to injection. The game does not disperse the ascent, so all of it is
charged to the burn: the game's burn is, if anything, a little worse than the real one.

"Old" is model 4, "new" is model 5: along the thrust / across it per axis, m/s, for the burn named.

| Vehicle, stage | Published | As 1 sigma of the burn | Burn compared | Old | New |
| --- | --- | --- | --- | --- | --- |
| Falcon 9, second stage (981 kN) | Transfer apogee ±500 km, inclination ±0.1°, 3 sigma [1] | 2.7 m/s; 0.14° | 2450 m/s, 9.5 t left | 25.8 / 0.86 | 2.9 / 2.1 |
| Atlas V 401, Centaur (99 kN) | Apogee ±168 km, inclination ±0.025°, 3 sigma [2] | 0.92 m/s; 0.035° | 2450 m/s, 7 t left | 3.5 / 0.86 | 1.1 / 2.1 |
| Ariane 5 ECA, ESC-A (67 kN) | Apogee 80 km, inclination 0.02°, 1 sigma [3] | 1.3 m/s; 0.08° | 2450 m/s, 14.6 t left | 1.1 / 0.86 | 0.95 / 2.1 |
| Soyuz-2.1b, third stage (294 kN) | None found for this stage. With a Fregat (20 kN): semi-major axis ±100 km, inclination ±0.1°, 3 sigma [4] | **Estimate** from the law; the Fregat: 1.1 m/s, 0.14° | 2450 m/s, 6.8 t left | 10.9 / 0.86 | 1.7 / 2.1 |
| Electron, second stage (25.8 kN) | 500 km orbit ±15 km, ±0.15°; sigma not stated, taken as 3 [5] | 1.4 m/s | 100 m/s, 0.45 t left | 4.0 / 0.09 | 1.2 / 0.09 |
| Delta II, second stage (43.6 kN) | Low orbit ±9.3 km, ±0.05°, 3 sigma [6] | about 0.9 m/s | 500 m/s, 4.1 t left | 0.75 / 0.44 | 0.39 / 0.44 |
| Delta IV Heavy, second stage (110 kN) | Apogee ±93 km, inclination ±0.03°, 3 sigma [7] | 0.51 m/s; 0.04° | 2450 m/s, 6.2 t left | 4.4 / 0.86 | 1.2 / 2.1 |
| Delta II, Star 48B (solid) | Pointing 1.5°, specific impulse 0.34 %, 3 sigma [6][8] | 0.113 %; 0.5° | 2660 m/s | 0 / 0.93 | 3.0 / 23 |
| Delta IV Heavy, Star 48BV (solid) | None found; the Star 48B's | **Estimate.** The BV steers its nozzle, so its real pointing is probably better | 3360 m/s | 0 / 1.2 | 3.8 / 29 |
| Minotaur V, Star 37FM (solid) | Pointing 2.0°, specific impulse 0.75 %, 3 sigma, on a Delta II [6] | 0.25 %; 0.67° | 3160 m/s | 0 / 1.1 | 3.6 / 28 |
| Minotaur V, stages 1 to 4 (solid) | Worst case for the family ±18.5 km, ±0.2° [9] | **Estimate**: the solid law | | | |
| First stages and boosters, flown as a plan burn | None: no launcher flies them so | **Estimate**: the same law | 4 MN, 300 t left | 10.7 | 0.27 + 0.035 % |

The new figures are within a factor of about two of every published one. The largest gaps are the Delta IV's second stage (2.4 times too
coarse), the Delta II's (2.3 times too fine) and the Star 37FM's impulse (2.2 times too fine).

The pointing of a liquid stage, 0.05°, is between the Atlas's 0.035° and the Falcon's and Fregat's 0.14°. Those are what is left if *all* of the
published inclination error is put on one burn's direction, so they are upper limits.

## Spacecraft

| Engine | What was flown | The model says |
| --- | --- | --- |
| Cassini, 445 N | Deep Space Maneuver 450 m/s: +0.26 (0.058 %). Periapsis raise 393 m/s: +0.10 (0.026 %). Saturn insertion 626 m/s: +1.1 (0.18 %). Burns of 0.1 to 30 m/s: 5 to 9 mm/s rms [10] | 0.16, 0.14, 0.22 m/s; about 2.5 to 13 mm/s |
| MESSENGER, 645 N | First deep space maneuver 315.7 m/s: -0.09 (0.03 %), 0.02° [11]. Mercury insertion 862 m/s: -0.45 (0.05 %) [12] | 0.12 and 0.32 m/s |
| MRO, six 170 N | Mars insertion: 0.01 % short. A 0.75 m/s trim: 3 mm/s, 0.14° [13] | 0.035 % |

The Cassini figures are our own comparison of the design and reconstructed columns of its maneuver history (183 main-engine burns).

Applied to the game's craft, along / across per axis, m/s:

| Craft | Burn | Old | New |
| --- | --- | --- | --- |
| Comsat, 425 N | 577 m/s, 1.9 t left | 0.02 / 0.50 | 0.21 / 0.50 |
| Heavy comsat and lunar probe, 10 kN | 1467 m/s, 6.3 t left | 0.11 / 1.3 | 0.55 / 1.3 |
| Lunar orbiter, 20 kN | 555 m/s, 6.2 t left | 0.23 / 0.48 | 0.26 / 0.48 |
| Low-thrust stage, 5 kN | 729 m/s, 4 t left | 0.09 / 0.64 | 0.28 / 0.64 |
| Mars orbiter, 10 kN | 1275 m/s, 3.3 t left | 0.22 / 1.1 | 0.51 / 1.1 |
| Our kick stage, 30 kN | 3899 m/s, 3.3 t left | 0.64 / 3.4 | 1.6 / 3.4 |
| MESSENGER as in the game, 645 N | 850 m/s, 0.7 t left | 0.07 / 0.74 | 0.32 / 0.74 |
| Parker as in the game, 53 N | 10 m/s, 0.6 t left | 0.006 / 0.009 | 0.005 / 0.009 |
| L1 station's thruster, 220 N | 10 m/s, 3.5 t left | 0.004 / 0.009 | 0.005 / 0.009 |
| Sandbox lunar injection stage, 200 kN | 3100 m/s, 14 t left | 3.6 / 1.1 | 1.4 / 2.7 |
| Sandbox hydrolox kick stage, 100 kN | 3100 m/s, 10 t left | 2.5 / 1.1 | 1.3 / 2.7 |
| Sandbox service module, 91 kN | 1000 m/s, 20 t left | 1.1 / 0.35 | 0.44 / 0.87 |
| Sandbox probe, 400 N | 100 m/s, 1.5 t left | 0.02 / 0.09 | 0.04 / 0.09 |

So long burns of small engines got *coarser*: model 4 gave them only a cutoff error, a few cm/s on a 1 km/s burn, better than
Cassini or MESSENGER ever did.

Except for the engines in the first table, the values for these craft are the law's, an **estimate**: most of them are examples of our own,
and no accuracy was found for a 425 N apogee engine. The same goes for engines typed into the sandbox.

**Known to be too fine:** the smallest burns. Cassini's trims were off by about 5 mm/s whatever their size; the model gives about 2.5.
The game's own steps are coarser than either.

## Tracking

How soon do people know what a burn did?

- Launch providers promise it quickly. Ariane: injection data 30 minutes after separation, a first diagnosis within the hour [3]. Soyuz: within one
  hour [4]. Falcon: a state vector from the vehicle's own navigation shortly after separation [1].
- Far out it takes tracking from the ground. MESSENGER had a first look within hours of a maneuver [11]. ARTEMIS wanted several
  days of tracking after each small burn; its accuracy went on improving over some 30 to 35 hours of tracking spread over about 6 days [14].

The rule is the old one with other constants: the variance still open falls by a factor e every tau = 3 min x sqrt(1 + d / 4,000 km), with d the distance
from Earth, starting when the first signal after cutoff has reached Earth.

| Distance | tau | Half of the error left after | Known (1 % left) after | Before |
| --- | --- | --- | --- | --- |
| Low orbit | 5 min | 7 min | 45 min | 8 h |
| Geostationary height | 10 min | 14 min | 1.6 h | 10 h |
| The Moon | 30 min | 41 min | 4.5 h | 22 h |
| 1 AU | 9.7 h | 13 h | 3.7 days | 18 days |
| Saturn (9.5 AU) | 30 h | 41 h | 11 days | 54 days |

The two constants are an **estimate** fitted to the timings above, not a figure from any one source. The statistics did not change: the truth lies in the
band as often as the band's width says, and nothing shown tells which way it lies (`test/tracking.test.ts`).

## Sources

1. SpaceX, *Falcon 9 Launch Vehicle Payload User's Guide*, rev. 2 (2015), table 3-2. The 2025 guide no longer has the table.
2. United Launch Alliance, *Atlas V Launch Services User's Guide* (2010), tables 2.3.3-1 to 2.3.3-3.
3. Arianespace, *Ariane 5 User's Manual*, issue 5 rev. 2 (October 2016), section 2.5.
4. Arianespace, *Soyuz at the Guiana Space Centre User's Manual*, issue 2 rev. 1 (May 2018), table 2.5.
5. Rocket Lab, *Electron Payload User's Guide* 7.0, p. 36.
6. United Launch Alliance, *Delta II Payload Planners Guide* (2006), section 2.4.
7. United Launch Alliance, *Delta IV Launch Services User's Guide* (2013), figure 2-8.
8. *EPIC* study report, arXiv 0805.4207, table 5.8.8 (the same Star 48B figures).
9. Orbital Sciences / Northrop Grumman, *Minotaur IV, V, VI User's Guide*, table 3.4-1.
10. *Cassini Final Mission Report*, volume 4, appendix A: maneuver history (NASA PDS Atmospheres Node).
11. Taylor et al., *Earth to Venus-1 Navigation Results for NASA's MESSENGER Mission to Mercury*, AAS 07-171 (2007), table 2.
12. McAdams et al., *Spacecraft Trajectory Planning and Execution for the MESSENGER Mission*, Johns Hopkins APL Technical Digest 34-1 (2017), table 10.
13. You et al., *Mars Reconnaissance Orbiter Interplanetary Cruise Navigation*, ISSFD 2007 (NTRS 20080012702).
14. Woodard et al., *Orbit Determination of Spacecraft in Earth-Moon L1 and L2 Libration Point Orbits* (NTRS 20110009960).
