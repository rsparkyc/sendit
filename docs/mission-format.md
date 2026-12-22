# Mission files

Each campaign mission is one JSON file, `src/mission/data/missions/<id>.json`. The loader,
`src/mission/mission-file.ts`, checks it and turns it into the `CompleteMission` everything else uses.
`src/mission/campaign.ts` lists the files in play order and explains why the numbers are what they are.

```json
{
  "id": "lunar-flyby",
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
  "spheres": [{ "body": "moon", "radius": "66,100 km" }]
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
| `id` | Same as the file name. A leaderboard keys on `id` + `version`, so it never changes. |
| `version` | Raise it with any change that affects results, par or limits (a release, see the README). |
| `notes` | Optional. A comment for whoever edits the file; not used. |
| `briefing`, `briefingDistances` | Text for the player. Each `{key}` in it needs a distance: a `body` with an `altitude` (one, or a `[low, high]` band) or a `radius`. |
| `epoch` | Default liftoff time, inside `launch.window` if there is one. |
| `launch.launcher` | Id from `src/mission/vehicles.ts`. |
| `launch.sites` | Always `"offered"`: the sites the campaign solver found a flight from. |
| `launch.window` | Optional `[earliest, latest]` liftoff. |
| `launch.azimuth`, `launch.altitude` | Default launch direction and parking orbit (the player can change both). |
| `launch.parSite` | Optional. The site the mission opens at and scores against; by default the offered site with the lowest delta-v. |
| `spacecraft` | Id from `src/mission/data/spacecraft.json`, or the spacecraft itself: `{ "wetMass", "dryMass", "engines": [{ "thrust", "isp" }] }`. |
| `maxDuration` | Longest flight allowed. |
| `objectives` | Goals, all required. The kinds and fields are those in `src/mission/objectives.ts`; an orbit's `periapsis` and `apoapsis` are `{ "altitude": [low, high] }` or `{ "radius": [low, high] }`. |
| `atmosphereIsFailure` | Optional, default `true`. |
| `spheres` | Optional. Spheres whose crossings the replay reports. |

The order of the fields in `launch` carries through to `core/data/mission-data.json`; it has no other
effect.

**Generated, so not in the file:** par, the delta-v and time limits, and which sites are offered. They come
from `src/mission/campaign-sites.ts`, written by `scripts/solve-campaign.sh` (README, "Regenerating the
campaign references").

## Changing or adding a mission

An error names the file and the field, for example
`lunar-flyby.json: launch.launcher: unknown launcher "falcon-10" (known: falcon-9, ...)`.

1. Edit the file, or add one and list it in `campaign.ts`. A new mission also needs a solver and its
   generated rows in `campaign-sites.ts`.
2. Regenerate the core's copy and commit it:
   `pnpm vitest run --config core/ts/vitest.config.ts core/ts/gen-data.vec.ts`.
