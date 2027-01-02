/**
 * The app's single adapter to src/planning (as physics.ts is to the ephemeris
 * and mission-layer.ts to src/mission). Nothing else in src/app imports the
 * planning modules. Planning is advisory: whatever it proposes enters the
 * plan only as ordinary nodes through nodes.ts, and is then judged by the
 * scoring replay like any hand-made node.
 */
export { bForPeriapsis, correctBurn, type BPlaneTarget, type CorrectorResult, type PositionTarget } from '../planning/corrector';
export { bPlane, flyToTarget, osculatingVInf, planDeparture, type DeparturePlan } from '../planning/departure';
export { costAfter, headStart, restOfChain, type FlownChain, type RestOfChain } from '../planning/chain-rest';
export { ballisticPeriapsis, eccentricity, evaluateChain, maxTurn, optimizeChain, turnSide, type ChainLeg, type ChainResult, type FlybyReport, type LegBranch, type LegSpec, type LegType, type Resonance, type ResonantLeg } from '../planning/flyby';
export { cheapestCell, ChainSolver, dayTime, dropBadResonances, GridJob, lineFlyby, moveStop, nearestWithinBudget, resonantAllowed, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, type ChainSpec, type GridWindow, type LegGrid, type ReturnTimes } from '../planning/chain-grid';
export { flownLeg, type FlownLeg, type FoundLeg } from '../planning/flown-leg';
export { computePorkchopAsync, gridMinimum, PorkchopJob, type PorkchopGrid, type PorkchopPoint, type ArrivalOrbit, type PorkchopSpec, type TimeRange } from '../planning/porkchop';
export { arrivalLeast, circular, curve, meetingAt, onePass, orbitAt, orbitMeeting, orbitPeriod, orbitThrough, passesNeeded, progradePumps, pumpAt, resonancePumps, turning, vInfAt, type CurvePoint, type Meeting, type Orbit, type Ratio } from '../planning/tisserand';
export { comeBack, flightOf, goals, goOn, hereOf, leaveOn, lineOf, reachOfPass, routeOf, slowest, THERE, type Flight, type Here, type Place, type Refusal, type RoutePlan, type Step, type Tour as Exploration } from '../planning/explore';
export { searchRoutes, type Route, type RouteLeg, type RoutePlanet, type RouteQuery } from '../planning/routes';
export { aimMiss, flyable, flightTimes, flungTime, lapsOn, legOrbits, legPaths, NEAR_ORBIT, orbitMiss, searchChainDates, type DateSearch, type DateSearchResult, type LegAim, type TourAim } from '../planning/chain-search';
export { findBody, minFlybyAltitude, parkingAltitude, type PlanningBody } from '../planning/bodies';
export { memberOf, rootOf, systemOf, systemsOf, type Scale, type System, type SystemMember } from '../planning/system';
export { propagate, setPropagator, type Propagator, type PlanningPropagateOptions } from '../planning/propagator';
export { captureDv, keplerPropagate } from '../planning/kepler';
export { captures, EFFORTS, startsOf, type CaptureStart as MoonStart } from '../planning/moon-capture';
export { passPicture, reachOf, resonanceOf, type PassChoice, type PassRefusal } from '../planning/moon-choice';
export { impactAt, hillRadius, realCoaster, SEARCHED, searchMoonCapture, type CaptureStart, type MoonCapture, type MoonCaptureInput, type MoonCaptureResult } from '../planning/moon-capture';
export { lastBurn, realLeg } from '../planning/moon-real';
export { approachPass, crossed, insertionDv, moonSystem, overEscape, relativeState, type ApproachPass, type Moon, type MoonSystem } from '../planning/moon-system';
export { closeWithKick, coast, conicOf, hyperbola, meanAt, patched, TourSearch, wayAtTop, type Arrival, type Tour, type TourLeg, type TourSettings } from '../planning/moon-tour';
export { EACH, GoalValue, NEVER, wear, planetEnd, type MoonGoal } from '../planning/moon-value';
