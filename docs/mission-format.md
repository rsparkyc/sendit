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
  "chapter": "The Moon",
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
| `chapter` | The heading the mission is listed under: `"Earth orbit"`, `"The Moon"` or `"Interplanetary"`. |
| `view` | Optional. The frame the map opens in: `{ "frame": "surface", "body": "earth" }`. Without it, the player's frame stays. |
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
| `scoring` | Optional. `{ "deltaVWeight": 1, "timeWeight": 0 }`: how much delta-v and time count in the score, relative to each other. Without it they count equally. A weight of 0 leaves that one out; the time limit applies either way. |
| `limits`, `solver` | How the references and limits are made, see below. |
| `variants` | Optional. Other versions of the mission to choose from, see [Variants](#variants). |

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
| `geostationary` | Transfer at the equator crossing; one burn at apogee circularizes and removes the inclination. With `highApogee`, from its `sites`, by way of a first apogee of `highApogee.radius` instead: the plane is turned there and a third burn, at perigee, brings apogee down. | `radius`, `stay` (flight time after the last burn), optional `highApogee` (`radius`, `sites`; a choice of the reference, not a rule for players) |
| `geostationary-passes` | The same for a small engine: the insertion is split into burns at successive apogees, and everything is searched together for the least delta-v: the height and turn of the transfer, and where each burn lies about apogee, its length and direction. A small burn at perigee mends an apogee the transfer missed. | `radius`, `longestBurn` (sets how many burns: as few as keep each within about that; a choice of the reference, not a rule for players), `stay` |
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
in the first day or so after `epoch`, and `geostationary` expects one apogee burn to do the job (with `highApogee`, one there and one at perigee). The strategies
design for a flight without execution errors and the trims are added after; `geostationary-passes` instead plans
again before each burn on the flight as it went so far, errors included, and gets no trims. If a site
cannot be solved, the solver names it and writes nothing for that mission. A type of flight not listed here
needs a new strategy: its parameters in `mission-solver.ts` and the flight in `campaign-solvers.ts`.

## Variants

A mission can offer variants: the same mission with another launcher, spacecraft, briefing, limits and so on.
The player picks one on the mission's panel. Each is a complete mission, with its own par, limits, launch
sites, solved references and leaderboard; the mission list, its numbering, the chapter and the opening view
are the mission's.

```json
{
  "id": "geo-from-leo",
  "title": "Geostationary",
  ...
  "variants": [
    { "default": true, "title": "Heavy satellite" },
    {
      "id": "light",
      "title": "Light satellite",
      "version": 1,
      "briefing": "Take a light satellite to {geo} on a Falcon 9.",
      "launch": { "launcher": "falcon-9" },
      "spacecraft": { "wetMass": "5 t", "dryMass": "2.2 t", "engines": [{ "thrust": "8 kN", "isp": "320 s" }] }
    }
  ]
}
```

- **The default** is the mission exactly as the rest of the file gives it, under its own `id` and `version`, so
  giving a mission variants changes none of its scores, links or saved plans. Exactly one entry has
  `"default": true`, with a `title` (and `notes`) and nothing else.
- **Every other entry** has an `id` (letters, digits and hyphens, like a mission's), a `title` and a `version`
  of its own. Its full id is `<mission>.<variant>`, `geo-from-leo.light`, at most 64 characters; like a
  mission's, it never changes. Its full title is `Geostationary: Light satellite`.
- Any other field replaces the mission's, and what is not given is the mission's. The result is then checked
  like a mission file.

| Field of a variant | How it combines with the mission's |
| --- | --- |
| `launch`, `limits`, `briefingDistances` | Field by field: `"launch": { "launcher": "falcon-9" }` keeps the window, azimuth and altitude. Each field given is replaced whole (`window`, `notOffered`, `flightDeltaV`). |
| `solver` | Parameter by parameter; with a `strategy`, the whole section is replaced (parameters belong to a strategy). |
| `spacecraft`, `objectives`, `spheres` and all others | Replaced whole. To change one objective, give all of them. |
| Any field, or field of a section above, set to `null` | Left out, for an optional field the variant should not have: `"launch": { "notOffered": null }`. |
| `order`, `chapter`, `view` | Not allowed: they belong to the mission. |

A variant's `briefing` that drops a `{key}` must drop its distance too: `"briefingDistances": { "geo": null }`.
A launch site ruled out by `launch.notOffered` or chosen by `launch.parSite` stays so for the variant unless it
says otherwise; check both when the launcher changes.

Errors name the variant: `geo-from-leo.json, variant light: launch.launcher: unknown launcher "falcon-10"`.
Commands take the full id: `scripts/solve-campaign.sh geo-from-leo.light` solves that variant only. The merging
is in `src/mission/mission-variants.ts`.

## Changing or adding a mission

An error names the file and the field, for example
`lunar-flyby.json: launch.launcher: unknown launcher "falcon-10" (known: falcon-9, ...)`.

1. Edit the file, or add one, or add a [variant](#variants) to one. The spacecraft can be written in it; a launcher has to be in `vehicles.ts`.
2. Run `scripts/solve-campaign.sh <id>` (a variant's id is `<mission>.<variant>`). It lists the file in `src/mission/mission-index.ts`, solves the
   mission from every offered site, and writes `campaign-sites.ts`, `test/fixtures/campaign-solutions.json`
   and the core's copy, `core/data/mission-data.json`. Commit them all.
3. For a new mission or variant, run `scripts/add-frozen.sh` and commit what it adds. The frozen engine and
   verifier answers (`core/fixtures/frozen/engine-full-model7.json`, `lambda-parity-model7.json`) and the check page's
   (`src/fixtures/core-check-model7.json`, missions of at most 12 days) cover every mission, so CI fails until the new
   one has its entries. The command only adds: if an answer already there would change or go, or a mission that
   has some would get more, it says which and writes nothing. That is a bug to find, not something to re-record.

A deliberate change to a mission that has frozen answers is a release (README). It does not replace them: they stay, checked on the
mission data of their own release, and the new answers go in files beside them. Model 5's release is the example: the answers up to
model 3 (`engine-full.json`, `lambda-parity.json`, `core-check.json`) are flown on `mission-data-model3.json`
(`src/fixtures/release3.ts`), those of model 5's release on `mission-data-model5.json` (`release5.ts`, the `-model5` files), those of the
release after it on `mission-data-high-apogee.json` (`release-high-apogee.ts`, the `-high-apogee` files), those of model 5's last
release on `mission-data-six-sites.json` (`release-six-sites.ts`, the `-six-sites` files), those of model 6 on `mission-data-model6.json`
(`release6.ts`, the `-model6` files), and the current ones are in the `-model7` files, first recorded with `FREEZE=1` and
`core/ts/engine-full.vec.ts`, `lambda-parity.vec.ts` and `add-core-check.vec.ts`, run as in `core/scripts/test.sh`.

Until step 2 the game does not load: `new.json: id: "new" is not solved: ...; run scripts/solve-campaign.sh
new`. Only the solver may load such a mission. A change to text alone needs no solving; regenerate the core's
copy: `pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts`. After changing only `order`
or a `notOffered` reason, `REFLY=1 scripts/solve-campaign.sh` rewrites the generated files without solving.
