# Mission files

Each campaign mission is one JSON file, `src/mission/data/missions/<id>.json`. The loader,
`src/mission/mission-file.ts`, checks it and turns it into the `CompleteMission` everything else uses.
`src/mission/campaign.ts` explains why the numbers are what they are.

A new mission of a type the solver knows needs only this file and one command, see
[Changing or adding a mission](#changing-or-adding-a-mission).

```json
{
  "id": "lunar-flyby",
  "order": 40,
  "title": "Lunar flyby",
  "version": 5,
  "briefing": "Fly past the Moon at {pass} without hitting it, on a Falcon 9. ...",
  "briefingDistances": { "pass": { "body": "moon", "altitude": ["100 km", "10,000 km"] } },
  "epoch": "2027-01-10T12:00Z",
  "launch": {
    "window": ["2027-01-10T12:00Z", "2027-03-11T12:00Z"],
    "launcher": "falcon-9",
    "sites": "offered",
    "azimuth": "90 deg",
    "altitude": "200 km"
  },
  "spacecraft": "lunar-probe",
  "maxDuration": "7 days",
  "objectives": [{ "kind": "flyby", "body": "moon", "minAltitude": "100 km", "maxAltitude": "10,000 km" }],
  "spheres": [{ "body": "moon", "radius": "66,100 km" }],
  "limits": { "flightDeltaV": { "limit": "3500 m/s", "reference": "3167.2 m/s" }, "time": "max-duration" },
  "solver": { "strategy": "lunar-flyby", "injectionDeltaV": "3130 m/s", "passAltitude": "3000 km" }
}
```

## Values

- **Quantities** are text with a unit, `"7.5 km/s"`; commas may group thousands. Distance: `m`, `km`.
  Speed: `m/s`, `km/s`. Duration: `s`, `min`, `h`, `days`, `years` (365.25 days). Mass: `kg`, `t`.
  Force: `N`, `kN`. Specific impulse: `s`. Angle: `deg`. Conversion to SI is exact (`"4.1 km"` is 4100 m).
- **Dates** are UTC, `"2028-03-20"` (midnight) or `"2027-01-10T12:00Z"`, from 2017 on.
- **Altitudes** are above the body's reference (equatorial) radius; a `radius` is from its center.

## Fields

| Field | Meaning |
| --- | --- |
| `id` | Same as the file name: lower-case letters, digits and single hyphens, at most 64. A leaderboard keys on `id` + `version`, so it never changes. |
| `order` | Place in the campaign: missions are played lowest first. The numbers go up in tens, so a new mission fits between two others. |
| `version` | Raise it with any change that affects results, par or limits (a release, see the README). |
| `notes` | Optional. A comment for whoever edits the file; not used. |
| `briefing`, `briefingDistances` | Text for the player. Each `{key}` in it needs a distance: a `body` with an `altitude` (one, or a `[low, high]` band) or a `radius`. |
| `epoch` | Default liftoff time, inside `launch.window` if there is one. |
| `launch.launcher` | Id from `src/mission/vehicles.ts`. |
| `launch.sites` | Always `"offered"`: the sites the campaign solver found a flight from. |
| `launch.window` | Optional `[earliest, latest]` liftoff. |
| `launch.azimuth`, `launch.altitude` | Default launch direction and parking orbit (the player can change both). |
| `launch.notOffered` | Optional. `[{ "sites": [...], "reason": "..." }]`: launch sites the mission is not offered from. The reason is shown to the player. |
| `launch.parSite` | Optional. The site the mission opens at and scores against; by default the offered site with the lowest delta-v. |
| `spacecraft` | Id from `src/mission/data/spacecraft.json`, or the spacecraft itself: `{ "wetMass", "dryMass", "engines": [{ "thrust", "isp" }] }`. |
| `maxDuration` | Longest flight allowed. |
| `objectives` | Goals, all required. The kinds and fields are those in `src/mission/objectives.ts`; an orbit's `periapsis` and `apoapsis` are `{ "altitude": [low, high] }` or `{ "radius": [low, high] }`. |
| `atmosphereIsFailure` | Optional, default `true`. |
| `spheres` | Optional. Spheres whose crossings the replay reports. |
| `limits`, `solver` | How the references and limits are made, see below. |

The order of the fields in `launch` carries through to `core/data/mission-data.json`; it has no other
effect.

**Generated, so not in the file:** par, the delta-v and time limits, and which sites are offered. They come
from `src/mission/campaign-sites.ts`, written by `scripts/solve-campaign.sh` (README, "Regenerating the
campaign references").

## Limits and solver

Only the campaign solver uses these two sections (`src/mission/mission-solver.ts` reads them). They are
checked with the rest of the file but are not part of the mission the game and the core get.

**`limits`**: how each site's limits follow from its reference flight.

- `time` (required): `"near-earth"` is 1.25 x the reference's time, rounded up to 10 minutes;
  `"interplanetary"` is 1.15 x, rounded up to the day; `"max-duration"` is `maxDuration` for every site. No
  limit goes above `maxDuration`.
- `flightDeltaV` (optional): the delta-v limit is the ascent plus 1.08 x the rest of the reference's delta-v,
  rounded up to 10 m/s. `{ "limit": "3500 m/s", "reference": "3167.2 m/s" }` replaces 1.08 with that ratio.

**`solver`**: a `strategy` and its parameters, all required. The strategies are in
`test/helpers/campaign-solvers.ts`. Each finds a flight from every offered site, on the mission's launcher and
spacecraft, and then adds the trims that make it succeed under burn execution errors.

| Strategy | Flight | Parameters |
| --- | --- | --- |
| `plane-change` | Launch along `launch.azimuth` to `parkingAltitude`, climb and turn the plane at the ascending node. | `parkingAltitude`, `altitude` and `inclination` of the final orbit |
| `geostationary` | Transfer at the equator crossing; one burn at apogee circularizes and removes the inclination. | `radius`, `stay` (flight time after apogee) |
| `perigee-kicks` | Escape from Earth in several burns at perigee. The speed comes from the `escape` objective. | `kicks` (between the upper stage's burn and the final one), `kickDuration` |
| `lunar-flyby` | One injection to a pass of the Moon. | `injectionDeltaV` (first guess), `passAltitude` |
| `lunar-free-return` | One injection, around the Moon and back into the atmosphere. | as `lunar-flyby` (the first guess), `passBand` (altitudes allowed at the Moon), `returnAltitude`, `maxReentrySpeed` |
| `lunar-orbit` | Injection, then braking at periselene. | as `lunar-flyby`, `apoapsis` of the orbit (altitude) |
| `planetary-flyby` | Cheapest departure on the grid, aimed at a pass of `body`. | `body`, `porkchop`, `passAltitude` |
| `planetary-orbit` | The same, a midcourse correction, then capture at periapsis. | `body`, `porkchop`, `captureOrbit` (`altitude`, `eccentricity`: the orbit the grid's total delta-v assumes), `departureAim` (pass altitude), `correction` (`before` arrival, pass `altitude`), `apoapsis`, `stay` |
| `flyby-to-escape` | A flyby of `body` that throws the craft out of the solar system. | `body`, `porkchop`, `minPassAltitude`, `coast` (flight time after the flyby) |
| `flyby-chain` | Earth, a flyby, a target: the best dates in the windows, one correction after the flyby. | `bodies`, `windows` (one per body), `samples`, `correction` (`after` the flyby, pass `altitude`) |
| `flyby-chain-near-dates` | The same kind of flight near known dates, made as the game's planner makes it. | `bodies`, `dates`, `dateRange` (how far each may move), `parkingAltitude`, `passAltitude` at the target, `trimAfter` the flyby |

`porkchop` is the grid of departures searched: `{ "departures": [earliest, latest], "departureSteps": 90,
"flightTimes": [shortest, longest], "flightTimeSteps": 86 }`.

A strategy may assume things about the mission: the lunar ones search five days for the Moon and leave Earth
in the first day or so after `epoch`, and `geostationary` expects one apogee burn to do the job. If a site
cannot be solved, the solver names it and writes nothing for that mission. A type of flight not listed here
needs a new strategy: its parameters in `mission-solver.ts` and the flight in `campaign-solvers.ts`.

## Changing or adding a mission

An error names the file and the field, for example
`lunar-flyby.json: launch.launcher: unknown launcher "falcon-10" (known: falcon-9, ...)`.

1. Edit the file, or add one. The spacecraft can be written in it; a launcher has to be in `vehicles.ts`.
2. Run `scripts/solve-campaign.sh <id>`. It lists the file in `src/mission/mission-index.ts`, solves the
   mission from every offered site, and writes `campaign-sites.ts`, `test/fixtures/campaign-solutions.json`
   and the core's copy, `core/data/mission-data.json`. Commit them all.
3. The frozen engine and verifier answers cover every mission, so CI fails until a new or deliberately changed
   mission has its entries. Record them with `FREEZE=1` (`core/ts/engine-full.vec.ts` and
   `core/ts/lambda-parity.vec.ts`, run as in `core/scripts/test.sh`). A mission of at most 12 days also needs a
   case in `src/fixtures/core-check.json`, which has no command: add it by hand from the values
   `src/app/core-engine.test.ts` computes. Check that only that mission's entries changed; any other
   difference is a bug, not something to re-record.

Until step 2 the game does not load: `new.json: id: "new" is not solved: ...; run scripts/solve-campaign.sh
new`. Only the solver may load such a mission. A change to text alone needs no solving; regenerate the core's
copy: `pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts`. After changing only `order`
or a `notOffered` reason, `REFLY=1 scripts/solve-campaign.sh` rewrites the generated files without solving.
