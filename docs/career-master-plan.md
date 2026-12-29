# Career mode: master plan

Where sendit could go next: a career in which you design rockets, fly missions, do science with them, and
use what you learn to build better rockets. Written 2026-12-25 from a design conversation with the owner, so
the ideas are not lost. **Nothing here is scheduled or built.** Each piece gets its own issue and brief when
work starts.

How to read the labels:

- **Wanted**: the owner asked for it or agreed to it.
- **Proposed**: suggested in the conversation and not yet confirmed. Free to change.
- **Open**: needs more thought. Collected in [Needs refinement](#needs-refinement) as Q1, Q2 and so on.

## The idea

sendit today is close to KSP's map view, with better orbital physics (N-body instead of patched conics). KSP
also has a ship builder, flying, and a career. The owner comes from Realism Overhaul, Principia and Procedural
Parts, so the references are those mods and RP-1, not stock KSP.

**Wanted: career mode is the goal.** The other pieces exist to feed it.

The loop:

1. Take on a mission, with limited money.
2. Design or choose a rocket, using the technology you have.
3. Plan and fly it.
4. Collect science and get it home.
5. Research turns that science into technology, which makes the next rocket stronger, lighter or cheaper.

## Where a career starts

**Wanted: the late 1950s.** The agency has basic rockets, radar and early electronics, and its first satellite is
still ahead. Nearly everything else is there to be discovered.

## Programs and contracts

**Wanted:** model the progression on RP-1 (formerly RP-0), the career mode of Realism Overhaul.

### How RP-1 does it

Read from its data files (github.com/KSP-RO/RP-1, `GameData/RP-1/Programs` and `Contracts`) on 2026-12-27:

- You sign up for a **program**, such as Early Lunar Probes. It has a length in years, required and optional
  contracts, and a cost in program slots, so only a few run at once.
- **Money comes from the program**, paid out over its years. The contracts we looked at pay reputation, not money.
- Finishing early earns reputation; finishing late loses it. Faster versions of a program cost more
  "confidence", which comes from reputation and science.
- Finished programs open others. Several can be open at once, so there are real choices.

Its main line, without the crewed and aircraft branches:

| RP-1 program | Years | Opens after | Required contracts (short) |
| --- | --- | --- | --- |
| Early Rocket Development, or Suborbital Research | 6 | Start | Reach space; then control and relight, or film and biology |
| Early Satellites (light or heavy) | 4 or 5 | Either of those | First satellite; light also science, atmosphere, polar and solar |
| Early Earth Observation | 4 | Early Satellites | Cosmic rays, magnetic field, weather, film return; gravity is optional |
| Early Commercial Applications | 4 | Early Satellites | Television links, navigation satellites |
| Early Lunar Probes | 4 | First science satellite | Flyby, impact, orbit |
| Early Inner Planet Probes | 7 | Early Lunar Probes | Venus and Mars: flyby and orbit of each |
| Small Bodies Flyby | 10 | Inner Planets | Two of Mercury, Ceres, Vesta |
| Jupiter Observation | 8 | Inner Planets | Orbit, and flybys of two of the large moons |
| Outer Planet Flyby | 18 | Inner Planets | Four of Jupiter, Saturn, Uranus, Neptune, Pluto |

RP-1 is licensed CC BY-NC-SA 4.0. Use its structure as a reference, and write our own programs, texts and
numbers. Do not copy its files.

### What we leave out at first

**Wanted:** no reputation in the first version; it can come later. No bonuses from leaders for now either. RP-1's
"confidence" is left out too (proposed), since it comes largely from reputation.

**Proposed:** without them, the pressure comes from money and time. A program pays its budget over its planned years
and then stops, and it holds its slot until its required contracts are done. Finishing early frees the slot
sooner; finishing late means paying for the rest yourself.

### What it means for sendit (Proposed)

- A career starts at the equivalent of **Early Satellites**, since the late 1950s start puts the suborbital years
  behind it.
- Most of the uncrewed line can be flown with today's simulation:

| Contract type | Today |
| --- | --- |
| Orbits with a given height and inclination, flybys, escape, planet and moon orbits | Mission objectives exist |
| Film return | A reentry objective exists; the descent itself is not simulated |
| Impact on the Moon | Impact ends a flight; needs an objective that counts it as a success |
| Staying in orbit for weeks and sending data | Needs time, power and data |
| Ceres, Vesta, Phobos, Deimos | Not among the simulated bodies |
| Networks of satellites | Needs several flights at once |
| Landings, crew, docking, stations, aircraft | Need flying, terrain or crew |

- **Our twist on RP-1:** a scan pays in knowledge as well as science. Its gravity satellite is an optional contract
  there; here it would make your predictions better.
- **Real dates matter.** With one clock and real planets, the late 1970s alignment that Voyager used is a
  deadline an outer-planets program can be built around.

### One shared clock

**Wanted:** the whole agency runs on one clock.

**Proposed:** time warp stops when any craft needs you (a burn, a finished scan, an arrival), and a click takes you to
it. You fly one craft at a time while the others coast. Building a rocket takes time on the same clock.

### Rockets

**Wanted:** players build their own rockets in the career, instead of choosing from a catalog.

**Proposed:** start with a simple builder: stack tanks, engines and a payload, with masses computed from size, material and
year. That already fits today's plan format. Drawn shapes, nesting and stage-and-a-half come with the full
[part editor](#the-part-editor).

### How the first years could go (Proposed)

1. First satellite: just reach orbit.
2. A few Earth satellites: gravity, radiation, and relighting an engine in space.
3. First Moon probes: a wide flyby, then an orbit that looks stable and is not.
4. A lunar gravity scan, after which low orbits there can be trusted.
5. Venus or Mars, which need better tracking first. Other missions run during the months of travel.

## What sendit already has

| Have | Use in a career |
| --- | --- |
| N-body physics in the Rust core, fast from 1950 to 2100 | A career can start in the 1950s |
| Planner, maneuver gizmo, flyby chains, targets | Planning every mission |
| Running clock, warp, burn errors, tracking | Missions happen in time and can go slightly wrong |
| Staged vehicles, a small launcher catalog, a computed ascent | Launching without having to fly the ascent |
| Mission files with objectives (`docs/mission-format.md`) | A starting point for contracts |
| Floating origin, logarithmic depth | Close-up views of a ship in a solar-system scene |

Missing: saved progress, money, several flights at once, parts, structures, attitude, flight through the
atmosphere, terrain, landing, docking.

## Science and technology

### Kinds of science (Wanted)

- Doing science unlocks technology.
- Science is not instant. It **builds up over time** while an experiment runs, as in Realism Overhaul. It is never stock
  KSP's one click for the whole value.
- Not all science is equal. What you did decides what it helps with: this is the **affinity**.

The owner's examples: reentry testing is worth more to materials; a trip to Jupiter helps electronics, because it tests
things like RTGs and comms.

**Proposed:** several kinds of data instead of one pool of points. First sketch of the affinities:

| Activity | Mostly helps | Also helps |
| --- | --- | --- |
| Reentry tests | Heat shields, high-temperature materials | Aerodynamics, structures |
| Jupiter flyby | Radiation-hardened electronics, long-range comms | RTGs, navigation |
| Months in orbit | Reliability, life support | Solar cells, thermal control |
| Sustained fast flight in the atmosphere | High-temperature materials | Aerodynamics, structures, engines |
| Flying near the Sun | Thermal control, solar cells | Materials |
| Relighting engines in space | Upper-stage engines | Propellant storage |
| Tank and engine ground tests | Structures, engines | Manufacturing |

**Proposed:** matching data counts in full, related data in part, unrelated data not at all. Most
technologies then have more than one route, but a Jupiter mission never improves a tank weld.

### How science takes time

Building up over time is **wanted**; the details here are **proposed**.

1. **Collect.** An experiment fills up while its conditions hold: minutes at Mach 5, hours in a radiation belt, months in
   orbit. Leave early and you keep the part you collected.
2. **Get it home.** Data is limited by antenna, power and distance. Samples have to return physically.
3. **Research.** Labs turn data into a technology over months. You choose the order.

The simulation already knows where the craft is at every moment, so a closer or longer pass can earn more:
science becomes a reason to plan a better trajectory.

**Against grinding:** reward new conditions, not repetition. A tenth identical reentry teaches little; a
faster one teaches a lot.

### Atmospheric flight and altitude records

**Wanted:** science, materials science above all, from **sustained** atmospheric flight at certain speeds.

**Open (Q27):** the owner wonders whether altitude records could help unlock something.

RP-1 has a research aircraft program with both: holding a speed for minutes (Mach 2 in level flight, then hypersonic
below 40 km) and reaching ever higher altitudes. Its contracts for these pay reputation only.

**Proposed:**

- **Speed fills experiments.** Each band of speed and altitude is its own condition. Time spent in it adds data, less
  and less as the band fills up. Faster bands heat the structure more and teach more about materials.
- **Records open doors.** The first time above an altitude gives no lump of science. It opens the next band, where
  experiments can then run. A record could also prove something specific:

| Altitude band | Could help unlock |
| --- | --- |
| Thin upper air | Pressurized cabins and suits, engines that work in thin air |
| Where control surfaces stop working | Small control thrusters, needed by every spacecraft |
| The edge of space | Knowledge of the upper atmosphere, short reentries |

- It suits the era: the X-15 first flew in 1959, so research flights can run beside the first satellites.
- **It needs something new.** sendit does not simulate flight in the atmosphere. Either wait for
  [flying](#flying), or start with a computed flight: choose an aircraft or test rocket, a speed, an altitude and a
  duration, and the game works out whether it holds together.

### Knowledge of the worlds

**Wanted:** some unlocks are better predictions. Doing a gravity scan from orbit improves the gravity model your
predictions use for that body. Perhaps the same for radiation and similar things.

**Proposed:** two kinds of progress, both paid for with science:

- **Technology** changes what you can build. It applies everywhere.
- **Knowledge** changes how well you can predict. It belongs to one body.

**The real physics never changes.** The craft always flies the full field. Only the prediction uses what you know so
far, with a band for what you do not. So a scan does not make an orbit safer; it shows you whether it was.

The Moon shows why it matters. In the measurements of #281 (24 orbits at 100 km, 180 days, a standalone
simulation), a degree 4 field predicts no impacts and a degree 50 field predicts 16. An early career would plan
a low orbit that looks stable and watch it drift toward the ground.

How a scan could work:

- **Lower orbits see finer detail.** As a rule of thumb, degree n needs an altitude of about pi x radius / n: some
  270 km for degree 20 and 110 km for degree 50 at the Moon. The best data comes from the orbits you can
  trust least.
- **Coverage counts.** A near-polar orbit passes over the whole body as it turns; an equatorial one sees a strip.
- **A flyby** gives only the coarsest terms.
- **The far side** cannot be tracked from Earth. It needs a relay or two craft flying together, as GRAIL did: a
  later technology and a reason to fly several ships.

What exists to build on:

- Physics model 6 (#281, PR #285) flies the Moon to degree 50 and draws drag previews with degree 20. A career
  would choose the prediction's degree by what is known.
- Tracking (`src/app/tracking.ts`) already keeps the true flight apart from the estimate shown to the player.

The same pattern elsewhere:

| Unknown | Learned by | Knowing it gives | The matching technology |
| --- | --- | --- | --- |
| Gravity field | Low, near-polar orbits | Trustworthy low orbits, fewer trims | Trackers, paired craft |
| Radiation belts | Flying through them with a detector | Routes with less dose, thinner shielding margins | Shielding, hardened electronics |
| Rings and dust | Imaging on a flyby, then a dust detector | Safe places and angles to cross the ring plane | Dust shields |
| Magnetic field | A magnetometer, on a flyby or in orbit | Where to expect belts, and where magnetic coils work | Magnetic coils |
| Upper atmosphere | Low passes, entry probes | Aerobraking and entry you can plan | Heat shields |
| Terrain | Imaging and radar from orbit | Safe landing sites | Landing radar |

This is also how safety factors shrink: what you have not measured, you pay for in margin.

### Discovering belts and rings

**Wanted:** radiation belts are something to discover, for example on an early flyby. **Proposed:** rings too.

Both follow the same steps (Proposed):

1. **Unknown.** The map shows nothing, and the planner says the region has not been measured. It never says it is safe.
2. **Found.** A first pass shows that something is there and roughly where.
3. **Mapped.** More passes, at other distances and latitudes, turn it into a region you can plan around.

**Radiation belts**

- **They suit the start date.** Explorer 1 and 3 found Earth's belts in 1958, so this can be one of the first
  discoveries of a career.
- **Then Jupiter raises the stakes.** Radio signals hinted at its belts in the 1950s; Pioneer 10 measured them in
  1973, and the readings shaped the missions that followed.
- **Finding them takes a risk.** The best data comes from the places that hurt the craft most. A cheap probe that
  dies in the belts can still be a success if its data got home.
- **Knowing them changes the route:** a high periapsis, short dips, or a polar orbit that threads the gap close to
  the planet, as Juno does.

**The magnetic field comes with them**

**Wanted:** measuring a planet's magnetic field tells you two things: where to expect radiation belts, and where
[magnetic coils](#turning-and-holding-still) can empty the reaction wheels. The rest is Proposed:

- **A magnetometer is a cheap first instrument.** It weighs little and works on a single flyby. It sits on a boom, away
  from the craft's own magnetism.
- **It is a hint, not a map.** A strong field means belts are likely, and about where. How intense they are still takes a
  radiation detector.
- **No field is an answer too.** Venus has none of its own and Mars only patches in its crust: no lasting belts to fear, but
  coils do not work there.

**Rings**

- Voyager 1 photographed Jupiter's rings in 1979; before that there were only hints. A camera finds a ring, and a dust
  detector tells how dangerous it is.
- **Faint rings** (Jupiter's) are a dust hazard: a steep crossing is brief, an orbit in their plane is not.
- **Dense rings** (Saturn's main rings) are an obstacle. Their gaps are routes, once known.

Showing dose and ring crossings in the planner is useful without a career: #362. Sandbox knows everything.

### Hazards and failures

**Wanted, in outline:** each hazard you can discover also brings a way for a mission to fail. Which to model, and how,
is open (Q13, Q29).

**Wanted: a mix of predictability and chance.** Some damage builds up in a way you can plan for, such as radiation dose.
Some is luck: crossing a ring, one encounter with a larger particle is enough to end the mission.

**Proposed:** the odds themselves are predictable. They follow from the route (how dense the dust is, how long the craft
is in it, how fast it meets the grains, how large the craft is), so the planner can show a chance of loss for each
crossing. A steep crossing through a known gap is a small risk; an orbit in the ring plane is a large one. Before the
ring is mapped, the planner can only say the risk is unknown.

| Hazard | What could go wrong (Proposed) | What helps |
| --- | --- | --- |
| Radiation, built up over time | Electronics and solar cells weaken, then fail | Shielding, hardened parts, a higher periapsis |
| Radiation, single hits and charging | A computer resets, perhaps just before a burn | Hardened computers, a spare, burns outside the belts |
| Radiation noise | Cameras and star trackers are blinded, so aim is worse | Shielding, navigating before and after the pass |
| Ring dust | Optics and solar cells wear; a rare large grain ends the mission | Steep crossings, known gaps, a dust shield |
| Unknown gravity | A low orbit drifts into the ground | A gravity scan, a higher orbit |
| Unknown upper atmosphere | An orbit decays early, or an entry overheats | Entry probes, margin |

**Proposed:**

- **Warn first.** A failure should follow from a risk the player could see, or was told is unknown.
- **Weaken before breaking, where damage builds up.** Less power, worse aim or a lost instrument makes a better story than
  a sudden end. A chance hit is the exception: it can end a mission at once, so its odds are shown beforehand.
- **A failure teaches.** Data sent before the loss counts, and knowing what killed the craft is knowledge too.
- **Hazards never touch the scored missions.** Replays there must stay exact.

**Wanted: some instruments keep working in a worn state, others just break.** Dust pitting a camera's lens makes its
pictures worse, but they are still somewhat useful. Radios could wear too, and a damaged computer could miss the time of
a burn.

Which parts do which (Proposed):

| Part | How it goes | What is left |
| --- | --- | --- |
| Camera | Fades: pitted lens, radiation-damaged sensor | Hazy, noisy pictures: enough to find a ring, not to map it |
| Solar cells | Fade | Less power, so fewer instruments at once |
| Star tracker | Fades | Worse aim, larger corrections |
| Particle and dust detectors | Fade | Rougher readings |
| Radio | Fades, then breaks | A slower link: less data home per day, and patchier tracking |
| Computer | Resets and timing faults first, then breaks | It still flies, but a burn may start late or not at all |
| Data recorder | Breaks | Only what can be sent live, unless there is a spare |
| Propellant tank, pressure lines | Break when hit | Usually the end of the mission |

- **Wear lowers the yield, not to zero.** A worn instrument fills its experiment more slowly, and may not reach the best
  quality at all. A coarse first look can still count in full.
- **It makes order matter.** Do the work that needs a clean lens before the dusty crossing, or save the risky pass
  for the end of the mission.
- **A late burn is a new trajectory, not a game over.** The simulation flies whatever really happened. For a capture close
  to Jupiter, at some 59 km/s, a minute late is about 3,500 km past the planned point. It has happened: in 2019 a wrong
  clock on Boeing's Starliner spoiled its orbit insertion, and it never reached the space station.
- **Protection is a design choice:** a lens cover, a spare computer, or turning a dish forward as a shield.
- **Some damage can be partly undone.** Juno's team heated its camera to recover it from radiation damage.

### Pointing the craft

**Wanted:** which way the craft faces matters, and so does where its parts sit. A camera has to point at something to
take its picture. A directional antenna has to point at Earth, and stay pointed, to keep contact.

The rest is Proposed:

- **Several things want to point at once,** and often cannot:

| Part | Has to face |
| --- | --- |
| Camera | Its target, for the whole exposure |
| Directional antenna | Earth (or a relay); the bigger the dish, the narrower the beam |
| Solar panels | The Sun |
| Main engine | Along the burn |
| Dust shield | Into the oncoming dust |

- **Placement decides the conflicts.** A camera fixed to the body, as on New Horizons, means turning away from Earth to
  take pictures, then turning back to send them. A steerable platform, as on Voyager, does both at once, but adds mass
  and something to jam.
- **Parts get in each other's way.** A dish can block a camera's view, or shade a panel. An RTG belongs on a boom, away from
  sensitive instruments.
- **A simple antenna is the fallback.** It works in almost any direction, but slowly. Galileo's main dish never opened
  fully, and the mission still returned most of its planned science through a small one.
- **A flyby becomes a schedule:** pictures, a burn, a dusty crossing, then sending it all home, with time to turn between
  them. A good trajectory leaves room for it.
- **It ties into failures.** A blinded star tracker or a computer reset loses the pointing, and with it the contact.

**This does not have to wait for [Flying](#flying).** A first version can be a plan of directions over time (face Earth,
face the Sun, track Io), with turns that take time, computed beside the trajectory. Flying the turns live, with torque
and thrusters, is the later and larger piece. Placement needs at least a simple [builder](#the-part-editor).

**Wanted: automatic first, manual override later.** The game picks a sensible direction for each moment. Proposed: it
shows conflicts on the timeline ("no contact during these pictures").

### Turning and holding still

**Wanted:** turning costs something. Thrusters use propellant. Good reaction wheels do not, but they can fail, and they
can saturate and then need propellant to reset. Spin stabilization is another way to hold a direction.

| Way | Good | Bad |
| --- | --- | --- |
| Spinning the craft | Cheap, simple, nothing to run out; suits the 1950s | Holds one direction; hard to turn, hard to take pictures |
| Thrusters | Strong, quick turns | Every turn uses propellant |
| Reaction wheels | Precise, need only power | Weak and slow, wear out, saturate |
| Control moment gyroscopes | Far stronger than wheels, need only power | Heavy, complex, wear out, saturate |

The details are Proposed:

- **How wheels saturate.** A wheel turns the craft by spinning the other way. A steady push, such as sunlight on a
  lopsided craft (#294) or gravity pulling harder on one end, has to be absorbed all the time, so the wheels spin faster
  until they reach their limit. Thrusters then hold the craft while the wheels slow down.
- **A mission can run out of turning.** The propellant for this is a budget of its own, and often what ends a long
  mission.
- **Magnetic coils empty the wheels without propellant** where the planet's field is strong enough. The coil pushes against
  the field, and the stored spin passes into the planet. An early technology: such coils flew on weather satellites
  around 1960, and Hubble has no thrusters at all.
  - They are weak, so they work a little at a time, all the time. They also stop a tumbling craft.
  - They cannot twist the craft around the field line itself. A tilted orbit helps, since the field's direction changes along it.
  - The field fades with the cube of the distance: good in low Earth orbit, some 300 times weaker at geostationary height,
    useless between planets. So resets are free near Earth and cost propellant beyond.
  - Jupiter's field at about 2.4 radii is as strong as in low Earth orbit, but that is deep in its radiation belts.
- **Wanted: control moment gyroscopes as the step up from wheels,** for stations and other large craft. The wheel keeps a
  constant speed and is tilted instead. The ISS has four, each giving about 250 N·m, where a reaction wheel usually gives
  well under 1. They saturate when all have tilted the same way. Two of the station's failed and were replaced on
  spacewalks.
- **Wanted: turns that cost nothing, as a late planning unlock.** In 2007 the ISS turned 180° without propellant, on a
  slow, planned path that let gravity and drag do part of the work. Proposed: the player trades time for propellant. The
  same knowledge gives a resting angle where those pushes nearly cancel, so the gyroscopes fill up slowly.
- **Losing wheels is a new situation, not the end.** Three can point anywhere, so a fourth is the spare. Kepler lost two
  of four, and flew on for years by balancing against sunlight.
- **Mass and small pushes.** Propellant used for turning makes the craft lighter, and unbalanced thrusters nudge its path.
  A first version can set the propellant aside before launch and leave the path alone.

**Spin**

- **It suits the first missions.** Explorer 1 was spun about its long axis. Its flexible antennas lost energy as it
  wobbled, and it ended up tumbling end over end. A craft is only stable for long when it spins about its fattest axis.
- **It stays useful.** Pioneer 10 and 11 spun with their dishes on Earth, Juno spins too, and solid upper stages are
  often spun up to keep their burn straight. Spinning also evens out heating.
- **What Principia does:** it keeps a craft's rotation through time warp and works out the motion of a free-spinning rigid
  body from a formula (`physics/euler_solver.hpp`, after Celledoni and others; MIT license). A formula suits sendit, since
  any moment can be computed directly, at any warp. Ours would be written in the Rust core if the result can affect a
  flight (`docs/rust-and-typescript.md`).
- **What that leaves out:** a perfectly rigid body never loses energy, so the solver alone would not show Explorer 1's
  tumble. That needs a small extra rule for flexible parts and sloshing propellant.
- It needs the craft's mass distribution, which the builder would supply. Until then each design can have a simple
  "spins stably or not" rating.

### The tech tree

**Wanted:** better technology makes a part stronger for the same mass, the same price, or both.

**Proposed:** an unlock changes a real input of the sizing formulas, never an arbitrary bonus.

| Branch | Example unlocks | What changes |
| --- | --- | --- |
| Materials | Aluminum, aluminum-lithium, carbon composite | Strength, stiffness, density |
| Construction | Plain skin, stringers, isogrid, balloon tanks, common bulkheads | Buckling resistance per kg |
| Manufacturing | Riveting, welding, friction-stir welding, 3D printing | Joint strength, price, thinnest wall |
| Analysis and testing | Hand calculations, test articles, flight data | Smaller safety factors |
| Guidance | Early gyros, modern avionics | Smaller burn errors (`docs/burn-errors.md`) |
| Electronics, power, comms | Radiation hardening, RTGs, solar cells, larger dishes | Lifetime, power, data rate |

- **Unlocks add choices.** Older technology should sometimes still be the right answer: steel is heavy, but
  cheap and good with heat.
- **Testing earns thinner margins** on a design you have broken on the ground or flown.
- Materials and construction methods are data: year, price and properties.
- Sandbox has everything unlocked.

### Game-changing unlocks (Proposed)

The test for a big unlock: it makes a mission possible that was not before, rather than one slightly cheaper.
None of these is chosen yet.

Mostly built on what sendit already does:

| Unlock | Earned by | What changes |
| --- | --- | --- |
| Deep space network | Flying probes ever farther out | Tracking settles sooner, so corrections come early and cheap |
| Positions of outer moons, asteroids and comets | Flybys, imaging on approach | The first visit is a wide pass; later ones can be close |
| Engine restarts | Relight tests in orbit | Coast, then burn again: high orbits, better departures |
| Ion engines | Long tests in space, solar power | Months of tiny thrust on little propellant; needs its own way of planning |

Needs new simulation:

| Unlock | Earned by | What changes |
| --- | --- | --- |
| Aerobraking, then aerocapture | Atmosphere probes, reentry tests | Brake with air instead of propellant |
| RTGs | Materials and power research | Missions beyond the reach of solar panels |
| Onboard autonomy | Long missions, computing | Burns while out of contact, such as behind a planet |
| Docking and refueling | Rendezvous practice | A mission no longer has to fit on one rocket |
| Making propellant on site | Finding ice from orbit, then a lander | Refuel at the Moon or Mars |

- **Wanted: radar is known from the start.** So the planets' positions are not something to unlock.
- Do not lock the planning tools (the flyby chain planner, say). Hiding a tool the player enjoys feels like a
  punishment.
- Suggested for the smallest career: gravity scans, the deep space network and engine restarts.

### Money (Proposed)

- Money limits what you can build; science decides what you know how to build.
- **Tooling**, as in RP-1: a new tank diameter is expensive the first time and cheap to reuse. That rewards
  designing a rocket family over a one-off for each mission.

## The part editor

**Wanted:** design custom parts in the game, and have the game make sure they are structurally sound.

The problem it solves is Atlas's stage and a half. With procedural parts and no custom models it could hardly
be built without overlapping parts: a hollow skirt with two booster engines drops away around a sustainer that
stays, and all three engines drink from the same tanks.

### Shapes (Proposed)

A few kinds of part, not a general 3D modeler. Each kind has known engineering formulas; free-form meshes do
not.

| Kind | How you make it | Covers |
| --- | --- | --- |
| Shells | Draw a side profile and spin it | Tanks, skirts, interstages, fairings |
| Struts | Connect points | Thrust frames, trusses, landing legs |
| Panels | Draw an outline, set the thickness | Fins, solar panels |
| Catalog | Pick one | Engines, avionics, RCS |

Three rules differ from KSP's tree of parts:

- **Nesting.** Parts have real interiors, so an engine can sit inside a skirt. Only true collisions are
  flagged.
- **Separation is a cut.** You choose what leaves, and the editor checks that it slides clear.
- **Plumbing is separate from structure.** Any engine can feed from any tank, including one that outlives it.

### Structures (Proposed)

**The player draws the shape and the game sizes the structure.** An impractical design is not refused; it
comes out heavy.

- Treat the rocket as a beam. Find compression, bending and pressure at each height for a few cases: fueled on
  the pad, liftoff, peak aerodynamic load, highest acceleration.
- Size each wall against bursting, crushing and buckling, with a safety factor.
- Walls are sized automatically by default. The player can override thickness, material, stiffening and
  pressure.
- Color the rocket by margin and name the weakest spot ("buckles here at max-Q, 12% short").
- Cutouts, joints and side loads get mass penalties and conservative factors, because simple formulas miss
  local stress.
- If flying is built, the ship is one rigid body that breaks where a limit is exceeded. No wobbling joints.

Sanity check: a steel tank of 1.5 m radius at about 2 bar needs a wall of roughly 0.3 mm to hold the pressure,
the right order for Atlas's thin skin. Without pressure such a wall buckles.

**Acceptance test: Atlas.** Built with no overlap, staged correctly, and close to its published masses and
payload.

### What it needs from the core

Today a stage owns its engines and its propellant, and a separation drops both. Atlas can be imitated with two
serial stages: the first has all three engines, the skirt's mass and the propellant burned before booster
cutoff. That fixes the cutoff in the design.

Proper support makes tanks, engines and jettison groups separate things: a new plan format and a physics
release. Where the mass model lives (Rust core or TypeScript) follows `docs/rust-and-typescript.md`; career
flights are not on the leaderboard, so the server never has to verify a custom rocket.

This would largely cover #17 (custom launcher builder).

## Flying

Discussed as the other half of KSP. **The owner has not said when, or whether, a career needs it.** The computed
ascent lets a career start without it.

| Piece | Needed | Size |
| --- | --- | --- |
| Flying | Attitude, torque, gimbal, RCS, throttle, SAS, a live control loop | Large |
| Atmosphere | Drag, lift and heating on the flying ship | Medium |
| Landing | Terrain with collision, legs, crashes | Largest |
| Several ships | Tracking dropped stages, then docking | Large |
| Art and sound | Parts, plumes, pads, navball | Large |

- **Proposed:** a flown mission is a recording of control inputs at fixed ticks, replayed by the Rust core, so
  saves and replays reproduce the flight exactly.
- It is feasible in a browser. The costs are streaming terrain and models, and hundreds of jointed parts, which
  the single rigid body avoids.
- A real-scale ascent takes about 9 minutes, so it needs good autopilot help, time warp, or both.
- Order: Falcon 9 from pad to orbit, Moon landing, then several ships, docking and reentry.

## Scoring and the leaderboard

- **Wanted: the leaderboard is for pre-configured flights only.** Career flights never go on it, whatever rocket
  or technology they use.
- **Wanted:** a career can have its own "campaign score", separate from the leaderboard. How it is calculated is
  open (Q22).
- So the career's balance, custom rockets and technology can change without touching leaderboard entries, as long
  as the shared physics and the pre-configured missions stay the same.

## Rewinding

**Wanted:** a difficulty setting. Free rewinds by default, as today, and a hard mode where what is done is done.
Details are open (Q1).

## Build order (Proposed)

Each step should be fun, or at least tell us something, on its own.

1. **One tank.** Drag a profile, choose material and pressure, and watch wall thickness, mass and weak spots. A
   year slider from 1955 to 2025 shows the same tank getting lighter. No physics change. *Answers: is designing
   parts fun, and does progress feel rewarding?*
2. **A simple rocket builder.** Tanks from step 1, period engines and a payload, stacked into stages and flown on
   the computed ascent. Useful in the sandbox at once (#17).
3. **The smallest career.** A save, the shared clock with several flights on it, and two programs: early satellites
   and first Moon probes. About ten technologies, and gravity scans as the first knowledge. *Answers: does the loop
   work?*
4. **More programs:** Earth science, communications, then Venus and Mars, then the outer planets. The full tech tree
   and affinities grow with them.
5. **The full part editor.** Nesting, cuts, plumbing, tooling costs. Atlas is the test. The new plan format comes here.
6. **Flying**, if wanted: ascent, then reentry (which unlocks the heat-shield science), then landing.

## Needs refinement

**Blocks the smallest career (step 3)**

- **Q1. Rewinding details.** The difficulty setting is agreed. Still open: does a rewind also restore money,
  science and the other flights on the calendar, and can the setting be changed during a career? Suggested: it
  restores everything. Otherwise you could undo a failed mission and keep its science.
- **Q2. Several flights at once.** One shared clock is agreed. Still open: what the calendar and main screen look
  like, how many flights can coast at once, and what a rewind does to the other flights.
- **Q3. Before the first satellite.** The late 1950s start is agreed. RP-1 begins with sounding rockets, but
  sendit's launches go to a parking orbit or direct injection. Suggested: the first satellite is the first mission,
  and suborbital flight may come later. Also open: the exact start date.
- **Q4. Early engines.** Players build their rockets, so the builder needs engines of the 1950s and 1960s with sourced
  thrust, specific impulse and mass. A few real rockets are needed only to check the results against.
- **Q5. Money.** Suggested: programs pay a budget over their years, and only a few can run at once. How many slots,
  can a program be abandoned, and what happens when the money runs out?
- **Q6. Saves.** Browser storage only, or an account and a server? Browser storage can be cleared, so at least an
  export is needed.

**Science and technology**

- **Q7. The affinity table.** The fields, their number, and how much related data counts. Fewer fields are
  easier to follow.
- **Q8. How visible are yields?** Suggested: show the fields and a rough range before launch, and leave the exact
  amount and an occasional surprise for the flight.
- **Q9. What counts as "new conditions"?** Needs a measure per experiment (speed, distance, dose, duration).
- **Q10. Years and unlocks.** Is a technology's historical year a hard limit, a price factor, or only a label?
- **Q11. Reentry science before flying.** Trajectories already give entry speed, but nothing flies through
  the atmosphere. Is a simple computed reentry good enough at first?
- **Q12. Comms, power and radiation.** None of these are modeled. How simple can each be and still matter?
- **Q13. Failures.** Agreed for hazards: a mix of predictability and chance. Still open: do parts also fail at random, and
  does testing make them reliable, as in RP-1? And does a rewind roll the dice again? Suggested: no. The luck is fixed
  for each flight, so the same route meets the same grain, and only a different plan changes the outcome.
- **Q29. Which hazards first?** Suggested: accumulated dose, since it needs only the trajectory and a belt model. How
  rough can the belt and dust models be and still give the right choices?
- **Q30. Pointing and turning.** Agreed: automatic first, manual override later. Still open: what an override can change (a
  direction, the time of a turn, wheels or thrusters), and whether spin is a full simulation or a simple rating at first.
- **Q23. Showing what is unknown.** The band must be honest without giving the answer away. For gravity, the typical
  size of unmeasured terms is known from a power law (Kaula's rule), so it could be drawn from that.
- **Q24. Steps of a gravity model.** Agreed: it improves in clear steps (coarse, medium, fine), not region by
  region. Still open: how many steps, and what coverage and altitude each needs.
- **Q25. Starting knowledge and technology.** The late 1950s, with radar. Still to list: the exact materials,
  engines and electronics, and what is known about each body. Earth's own gravity field was barely known before
  the first satellites.
- **Q26. Knowledge and rewinding.** With free rewinds you can fly on, see the impact and go back. Is that fine in the
  easy setting?
- **Q27. Altitude records.** Do they unlock anything, and is it access to the next band, a specific technology, or both?
- **Q28. Atmospheric flights before flying exists.** Is a computed test flight interesting enough, or should this wait
  until aircraft can be flown?

**Part editor and structures**

- **Q14. How much by hand?** The owner has not chosen between automatic sizing and doing more of the structure
  themselves.
- **Q15. How accurate must the mass model be?** Pick real tanks and stages to check against, and an error we
  accept.
- **Q16. Loads.** Peak aerodynamic load depends on wind and steering, which the ascent model leaves out. A fixed
  design case is the simple answer.
- **Q17. Engines.** Catalog only at first. An engine designer would be a separate project.
- **Q18. Strap-on boosters, clusters and wings.** They break the simple beam picture. When are they needed?

**Bigger choices**

- **Q19. Does a career need flying?** If so, must every launch be flown, or can a proven rocket fly itself?
  Sustained atmospheric flight is one reason for it.
- **Q20. Crew.** Life support is in the affinity table, but crewed flight was never discussed.
- **Q21. Existing campaign.** Its missions stay as the pre-configured, leaderboard flights. Can a career also offer
  them as contracts, without a leaderboard entry? The two also need clearly different
  names: sendit already calls these missions the campaign, so "career score" may be clearer than "campaign score".
- **Q22. Campaign score.** What should it reward: science, money left, time taken, missions flown? Does the
  rewind setting affect it, and is it only for yourself or something to share? Suggested: mostly science and firsts. If
  money counts too much, the best strategy is to fly as little as possible.

## Related issues

#17 custom launcher builder · #16 launch vehicle per site · #202 running clock · #256 targets, later other
vessels · #137 missions stored outside the build · #50 MESSENGER-style Mercury mission
