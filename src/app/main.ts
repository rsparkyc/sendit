/**
 * Entry point: the flight-plan editor. Wires the worker-fed ephemeris, the
 * replay worker, the store, camera, scene, labels, HUD and editor panels, and
 * runs the frame loop.
 *
 * Data flow: an edit changes `plan` in the store -> the replay client replays
 * it in the worker with the mission layer's `replay` (the scoring path) ->
 * the flight lands in `replay` in the store (the coast beside it in `ahead`) -> the
 * trajectory, burn arcs, event markers and panels are redrawn from it. No
 * trajectory is ever computed any other way.
 */
import { flying, lookingThrough, pauseLook, playKey, startLook, stepLook } from './look-through';
import { asking } from './ask-dialog';
import { timeEl } from './time-el';
import { coreModule } from './core-module';
import { installAscentCore, sandboxSpheres } from './core-ascent';
import { ATMOSPHERE_HEIGHT } from '../mission/world';
import { LineBuffers } from './line-buffers';
import { LiveEvents, previewEvents } from './live-events';
import { afterEdit, clearOf, follow, identify, loadLocks, sameLock, saveLocks, whichOne, within, type Lock, type LockPoint, type Rect, type Span } from './locks';
import { LockLabels } from './lock-labels';
import { lostPeriapsis, periapsisRadius, withChange, type ApsisHeight } from './drag-change';
import type { TrajectoryEvent } from './mission-layer';
import './style.css';
import './window.css';
import './planner.css';
import './nodes.css';
import { deriveMeta } from './body-meta';
import { OrbitCamera } from './camera';
import { Editor } from './editor';
import { bodyName, groundSpeedText, CraftPanel, DV_LEVELS, T_LEVELS, EventsPanel, MissionPanel, NodesPanel, ResultsPanel, StartPanel, type UiContext } from './editor-ui';
import { EventLister, thinEvents, isApsis, eventMarker, eventExplain, eventWords, type ListedEvent } from './events-view';
import { chooseApsides, type ApsisChoice, type ApsisWhy } from './apsides';
import { followCrossing, type FlightCrossings } from './crossing-pick';
import { crossingsJob, crossingsNear, type PlacedCrossings, type PlaneCrossing } from './plane-nodes';
import { drawnEnd, defaultDiscRadius, loadViewSettings, orbitsAnimated, saveViewSettings } from './view-settings';
import { bodyGlow, GLOW_QUICK, glowParts, keepParts, OrbitGlow, partsUntil, trajectoryGlow, type GlowPart, type LineGlow } from './orbit-glow';
import { ViewOptions } from './view-ui';
import { SettingsPanel } from './settings-ui';
import { Timeline } from './timeline';
import { ClockBar, REWIND_HINT } from './clock-ui';
import { advance, atIgnition, burnsIgnited, earliestIgnition, firingBurn, flightOver, flightRecord, nextIgnition, nowMet, nowT, openPlan } from './flight';
import { levelsAt } from './tracking';
import { spreadText } from './tracking-view';
import { fromSurface, onDistanceMode, setDistanceMode } from './units';
import { mul3 } from './body-rotation';
import { computeFrame, frameCenter, frameKey, newFrameState, parseFrameKey, sameFrame, toFrame, type FrameSpec } from './frames';
import { LAGRANGE_NAMES, lagrangeDescription, lagrangePair, lagrangePoints } from './lagrange';
import { Hud, type Readout } from './hud';
import { bodyOrientation, displayPole } from './orientation';
import { Layout } from './layout';
import { panelFold } from './folds';
import { readout as readoutOf, span } from './readouts';
import { ReadoutsPanel } from './readouts-ui';
import { TOOLS } from './tools';
import { installTapLayer } from './tap';
import { LeaderboardPanel } from './leaderboard-ui';
import { MapInput } from './map-input';
import { AWAKE_DRAW_MS, MapLoop, REST_DRAW_MS, wakeOnUse } from './map-loop';
import { CoreEngine } from './core-engine';
import { newNodeFrame, nodeGroundAxes, overGround, stopOverGround, type Axes, type GroundWorld, type NodeFrame } from './ground';
import { burnAxes, ManeuverGizmo, type ScreenAxis } from './gizmo';
import { BurnWay, burnTimeWithin, partDue, sameBefore } from './burn-way';
import { dragReach, LONG_SEGMENT, sampleIndexAt, type ScreenPt, type Slide, slideAlong } from './path-drag';
import { DOT_TAP_RADIUS, dotUnderTap, isDoubleTap, kindOfLabel, pickTarget, type PickCandidate } from './pick';
import { poolSizing } from './schedule';
import { objectiveBodies, statusOf } from './status';
import { autoPaths, resolvePaths } from './orbit-lines';
import { button, el, note, valueRow } from './dom';
import { setBurnCountdown } from './burn-countdown';
import { fmtTime, otherTime, parseTime, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import { Labels, type LabelItem } from './labels';
import type { Placed } from './label-layout';
import { geocentricLatitudeDeg, LAUNCH_SITES, REPLAY_SAMPLE_STRIDE, WORLD_FINGERPRINT, PHYSICS_MODEL, randomSeed, simulationStartOffset, snapSeparationTime, planErrors, errorCount, type EventKind, type MissionPlan } from './mission-layer';
import { moonShape } from './moon-shapes';
import { initialPlan, isHistorical, launchOf, loadedPlan, missionById, missionForLoadedPlan, MISSIONS } from './missions';
import { nodePrecision, nodesOf, separationsOf, stageAt } from './nodes';
import { orbitAbout, OrbitPanel, type OrbitSource } from './orbit-ui';
import { ECLIPTIC_POLE } from './orbit-elements';
import { VIRTUAL, orbitNormal, withThe, type TrackedTarget } from './target';
import { TargetReader, bodyTarget } from './target-now';
import { PassFinder } from './target-passes';
import { TargetMark, TargetPanel } from './target-ui';
import { VirtualOrbitMap } from './virtual-map';
import { GroundStand } from './virtual-line';
import { tracer } from './virtual-trace';
import { hasSunFrame, sunRate, sunwardAxes } from './sun-frame';
import { driftText, lonText, nearSlot, stillIn } from './over-ground';
import { sameView } from './frame-switch';
import { firstPlace, groundOf, placeBody, presetPlace, roomOf, spinOf, type PlaceWorld } from './virtual-place';
import { VirtualPanel } from './virtual-ui';
import { separationTag, stageRows } from './vehicle';
import { MAP, stageStyle } from './palette';
import { fmtSpeed, siteShort } from './numfmt';
import { MapLegend } from './legend';
import { VehiclePanel, ascentMetrics } from './vehicle-ui';
import { nearestSample, pathBlocks, type PathBlocks } from './path-pick';
import { anchorRuns, anchorSegments, bodyPath, boundOf, coneFill, CONE_FILL_RINGS, frameAt, pathArcs, refineRuns, trajectoryPath, type AnchoredSegment, type Bound, type ConeMesh, type FrameContext, type FramePath, type SlicedJob } from './paths';
import { isEven, LineSegments, sameEnd, sameVertices, sharedSamples, sharing, smoothPath, smoothStale, smoothTrajectoryJob, type SmoothPath } from './smooth-path';
import { assetChunkRange, BODIES, BODY_DATA, BODY_GM, bodyIndex, Ephemeris } from './physics';
import { coreFailure } from './core-failure';
import { ChunkPool } from './chunk-pool';
import { EphemerisGaps } from './ephemeris-gaps';
import { PlannerWindow } from './planner-ui';
import { ReplayClient } from './replay-client';
import { piecesOf, putPiece, seamBetween, seamsOf, type Piece } from './seams';
import { drawnOf, joinShown, plansPart, validPart } from './replay-trim';
import { COAST_LEG, LEG_REVS, bestEstimate, brightEnd, cutSamples, flownOpacity, positionSpread, revolutionTimes, spreadOf, legRings, legsFrom, splitFlight, splitPath, vertexAt, type BandLeg, type PathSplit } from './ahead';
import { coreReports } from './core-report';
import { SceneView, UNIT } from './scene';
import { burnLabel } from './node-names';
import { markOf, stopOfBurn, tourLine } from './kept-tour';
import { cleanProfile, passesOf, type Pass } from './profile';
import { ProfileKeeper } from './profile-keeper';
import { BodyShadows, explainShadow, LEAST_PX, oneMark, shadowName, uncrowded, type Outline, type ShadowPass } from './body-shadows';
import { ProfileMap } from './profile-map';
import { passTable } from './profile-ui';
import { atPass, bodyName as passBody, EXPLAIN_SHIP, explainPass, livePairs, nowLabel, pairOf, passAround, passLate, passPairs, passShown, plannedLabel, shipAtPassLabel, shipLabel, shipOff } from './profile-view';
import { noteLeft, takeLeft } from './left-address';
import { loadSaved, tourFor, parsePlanHash, planHash, save, versionNotice } from './share';
import { decodeView, encodeView } from './view-hash';
import { pickCrossing, pickEvent, Store, WARP_RATES, type AppState, type ReplayView } from './store';
import { ownSelects } from './select-list';
import { isTypingTarget, matchBinding, stepLevel } from './shortcuts';
import { TimeKeys } from './time-keys';
import { averageInterval, sliceMs } from './frame-interval';
import { farMoons } from './far-moons';
import { createFullscreenButton, maybeShowInstallHint, toggleFullscreen } from './fullscreen';
import { calendarToTdb, formatCalendar, JULIAN_YEAR, parseCalendar, tdbToCalendar, utcMsToTdb } from './time';
import { SAMPLE_STRIDE, stateAt, trajectoryFrom, type Trajectory } from './trajectory';

const SPACECRAFT = -1;
const PATH_SAMPLES = 360;
/** Cap on a body path's samples after refinement (refinePath), to bound main-thread work. */
const PATH_MAX_SAMPLES = 8000;
const n = BODIES.length;
const meta = deriveMeta(BODIES);
const sunIndex = meta.findIndex((m) => m.parent < 0);

// ---------------------------------------------------------------------------
// Ephemeris fed by the chunk pool (any date, from the checkpoint asset) and by the replay worker (flight spans)

const eph = new Ephemeris();
const metrics = {
  chunkMs: [] as number[],
  frameCpuMs: 0,
  frameIntervalMs: 0,
  /** Edit to trajectory-on-screen, ms: replay client latency plus the redraw. */
  redrawLatencyMs: 0,
  /** Gizmo drag: edit to the first preview slice delivered, ms. */
  previewLatencyMs: 0,
  errors: [] as string[],
};
let coverageVersion = 0;
/** Runs `tick` while there is something to draw or to animate; `wake` it when something the map shows has changed (map-loop.ts). */
const loop = new MapLoop();
const wake = () => loop.wake();
/** Viewable dates: from 1900 (before 1950, where the checkpoints begin, chunks integrate outward, slowly) to their end. */
const VIEW_LIMIT = {
  lo: eph.chunkIndex(calendarToTdb({ year: 1900, month: 1, day: 1, hour: 0, minute: 0, second: 0 })),
  hi: assetChunkRange(eph.chunkSpan).hi,
};
/** Phones and small tablets: fewer chunk workers and a smaller chunk budget, whatever the core count claims. */
const smallTouch = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
const sizing0 = poolSizing(navigator.hardwareConcurrency, (navigator as { deviceMemory?: number }).deviceMemory);
const sizing = smallTouch ? { workers: Math.min(2, sizing0.workers), budget: Math.min(48, sizing0.budget) } : sizing0;
const pool = new ChunkPool(eph, VIEW_LIMIT, {
  onInstall() {
    coverageVersion++;
    wake();
  },
  onError(message) {
    metrics.errors.push(message);
    console.error('chunk worker:', message);
  },
}, sizing);
metrics.chunkMs = pool.stats.buildMs;

const fingerprint = WORLD_FINGERPRINT;
// The sandbox spheres of influence (drawn spheres, the event list, the dominant body), from the
// Rust core (core-ascent.ts sandboxSpheres): empty until the core is installed below, then filled
// in place (every holder of this map sees them) and the plan re-set so everything re-renders.
const soi = new Map<string, number>();

// ---------------------------------------------------------------------------
// Initial state: shared link (#m=..&p=..) > saved work > sandbox. View params (#t=, frame=, ...) still apply.

// A reload opens the address as it was before the page was left (left-address.ts).
try {
  const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const left = takeLeft(sessionStorage, location.hash, nav?.type);
  if (left !== location.hash) history.replaceState(null, '', left);
} catch {
  // Storage blocked: the address as it is.
}
const params = new URLSearchParams(location.hash.slice(1));
/** The whole view from a link's `v=` (view-hash.ts); it wins over the loose view params. Null without one or if malformed. */
const urlView = decodeView(params.get('v'));
const earth = bodyIndex('earth');
const home = earth >= 0 ? earth : 0;

function initialEditor(): Pick<AppState, 'missionId' | 'plan' | 'now' | 'parked' | 'nodeNames' | 'nodeGround' | 'aims' | 'profile' | 'tour' | 'planned' | 'plannedState' | 'selectedPass' | 'notice'> {
  const link = parsePlanHash(location.hash, fingerprint);
  const saved = loadSaved();
  const from = link.plan ? { missionId: link.missionId ?? undefined, plan: link.plan, parked: [], names: link.names, aims: link.aims, ground: link.ground, profile: link.profile, source: 'link' as const } : saved ? { ...saved, names: saved.names ?? [], source: 'saved' as const } : null;
  if (!from) return { missionId: 'sandbox', plan: initialPlan(MISSIONS[0], fingerprint), now: null, parked: [], nodeNames: [], nodeGround: [], aims: [], profile: null, tour: null, planned: null, plannedState: 'none', selectedPass: null, notice: link.error };
  const open = openPlan(loadedPlan(from.missionId, from.plan), fingerprint);
  const m = missionForLoadedPlan(from.missionId, open.plan);
  const notes = [link.error, versionNotice(open.plan, fingerprint, from.source), isHistorical(m.missionId) ? null : open.notice, m.notice];
  return { missionId: m.missionId, plan: open.plan, now: open.now, parked: from.parked, nodeNames: from.names, nodeGround: from.ground ?? [], aims: from.aims ?? [], profile: cleanProfile(from.profile, open.plan), tour: (from.source === 'saved' ? from.tour : link.plan && tourFor({ missionId: link.missionId, plan: link.plan }, saved)) || null, planned: null, plannedState: 'none', selectedPass: null, notice: notes.filter(Boolean).join('\n') || null };
}

/** The body that the axis of a frame turning with a pair points at, unless chosen: the heaviest that goes around `c` and that `c` feels, else what `c` goes around. */
function defaultSecondary(c: number): number {
  let best = -1;
  BODIES.forEach((b, i) => {
    if (meta[i].parent === c && !b.onPath && (best < 0 || b.gm > BODIES[best].gm)) best = i;
  });
  if (best >= 0) return best;
  return meta[c].parent >= 0 ? meta[c].parent : (c + 1) % n;
}

const ed0 = initialEditor();
function initialTime(): number {
  if (urlView) return urlView.t;
  const p = params.get('t');
  if (p !== null) {
    if (/^-?\d+(\.\d+)?(e\d+)?$/.test(p)) return Number(p);
    const c = parseCalendar(p);
    if (c) return calendarToTdb(c);
  }
  // Where the flight is; a historical flight (all flown) opens at its start, to be looked through.
  return isHistorical(ed0.missionId) ? ed0.plan.epoch + simulationStartOffset(ed0.plan.start) : nowT(ed0);
}
const focusParam = urlView?.focus ?? params.get('focus');
const initialFocus = focusParam === 'sc' ? SPACECRAFT : focusParam && bodyIndex(focusParam) >= 0 ? bodyIndex(focusParam) : home;
const linkedFrame = parseFrameKey(urlView?.frame ?? params.get('frame') ?? '', bodyIndex);
// (A frame its body does not have is as good as none.)
const initialFrame: FrameSpec = linkedFrame && (linkedFrame.kind !== 'sunward' || hasSunFrame(linkedFrame.center)) ? linkedFrame : { kind: 'inertial', center: home };
const t0 = initialTime();

const store = new Store<AppState>({
  t: t0,
  // A flight that can still advance opens paused: opening a page must never fire a burn.
  paused: !flightOver(ed0, null) || (urlView ? urlView.paused : params.get('paused') !== '0'),
  clock: flightOver(ed0, null) ? 'cursor' : 'flight',
  lookHeld: null,
  warpIndex: Math.max(0, Math.min(WARP_RATES.length - 1, urlView?.warp ?? Number(params.get('warp') ?? 3))),
  focus: initialFocus,
  frame: initialFrame,
  loadingTarget: t0,
  loadingChunks: 0,
  ...ed0,
  selectedNode: urlView?.node != null && urlView.node < ed0.plan.burns.length ? urlView.node : null,
  selectedSeparation: urlView?.sep != null && urlView.sep < (ed0.plan.separations?.length ?? 0) ? urlView.sep : null,
  selectedEvent: null,
  selectedCrossing: null,
  replay: null,
  ahead: null,
  cut: null,
  spread: null,
  replayStatus: 'idle',
});
// The first to be told of a new plan: whatever shows a time is told after it, and counts from the new epoch (#261).
setTimeEpoch(store.get().plan.epoch);
store.subscribe((s, p) => { if (s.plan.epoch !== p.plan.epoch) setTimeEpoch(s.plan.epoch); });
const editor = new Editor(store, fingerprint);

// ---------------------------------------------------------------------------
// Scene, camera, labels, HUD, panels

const canvas = document.getElementById('view') as HTMLCanvasElement;
const overlay = document.getElementById('labels') as HTMLElement;
const hudRoot = document.getElementById('hud') as HTMLElement;
ownSelects(); // every dropdown opens the app's own list
installTapLayer(); // every button-like control acts once per clean touch tap, even when the browser drops its click
// A first visit shows the readouts and, under them, the mission; whatever opens keeps clear of the body in focus and the selected burn.
const layout = new Layout(hudRoot, ['readouts', 'mission'], () => mapKeepsClear());
document.documentElement.classList.toggle('touch', matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
reducedMotion.addEventListener?.('change', wake);

/** Startup failed for good (no WebGL): say so on the page instead of leaving it blank, and stop. */
function startupFailed(message: string, e: unknown): never {
  document.documentElement.dataset.appError = message;
  const box = note('warn', message, '', { role: 'alert' });
  box.style.cssText = 'position:fixed;inset:auto 1rem 1rem 1rem;z-index:10;padding:1rem;';
  document.body.append(box);
  throw e;
}
let sceneView: SceneView;
try {
  sceneView = new SceneView(
    canvas,
    BODIES.map((b, i) => ({ radius: b.radius, color: meta[i].color, emissive: i === sunIndex })),
    sunIndex,
  );
} catch (e) {
  startupFailed('This browser could not create a WebGL context, which the map needs. Check that WebGL (hardware acceleration) is enabled, or try another browser.', e);
}
const scene = sceneView;
// Device pixel ratio: 2 at most, 1.5 on small touch screens (fill rate, battery).
const DPR_CAP = smallTouch ? 1.5 : 2;
const pixelRatio = (): number => Math.min(DPR_CAP, window.devicePixelRatio || 1);
scene.renderer.setPixelRatio(pixelRatio());
wakeOnUse(wake, canvas);
canvas.addEventListener('webglcontextrestored', () => { viewDirty = true; });
/** A body's map has come, or can be asked for: to be drawn, though not a sign of use. */
let mapsCame = false;
scene.visuals.onChange = () => { mapsCame = true; };
const camera = new OrbitCamera();
camera.inertia = !reducedMotion.matches;
reducedMotion.addEventListener?.('change', () => (camera.inertia = !reducedMotion.matches));
scene.sunFx.still = reducedMotion.matches;
reducedMotion.addEventListener?.('change', () => { scene.sunFx.still = reducedMotion.matches; viewDirty = true; });
camera.setDistance(Number(params.get('dist') ?? 6e7), true);
if (params.has('az')) camera.azimuth = Number(params.get('az'));
if (params.has('el')) camera.elevation = Number(params.get('el'));
if (urlView) {
  camera.setDistance(urlView.dist, true);
  camera.azimuth = urlView.az;
  camera.elevation = urlView.el;
}

/** Label clicks: a single click is a pick (labelPick); the second of a double click focuses (focusAt, same precedence as the map). */
let lastLabelTap: { t: number; x: number; y: number } | null = null;
const labels = new Labels(overlay, (key, x, y) => {
  const now = performance.now();
  if (isDoubleTap(lastLabelTap, now, x, y)) {
    lastLabelTap = null;
    focusAt(x, y, true, key);
    return;
  }
  lastLabelTap = { t: now, x, y };
  labelPick(key);
}, canvas, (x, y) => {
  // Marker dots that take a tap (as candidatesAt counts them: drawn, not occluded, not absorbed into a cluster).
  const rect = canvas.getBoundingClientRect();
  const touch = document.documentElement.classList.contains('touch');
  const shown = new Map(lastLayout.map((p) => [p.key, p]));
  const dots = lastItems.flatMap((it) => {
    const p = shown.get(it.key);
    const kind = kindOfLabel(it.key);
    if (!p || p.hidden || p.clusteredInto || !it.marker || !it.onScreen || it.occluded || !kind || kind === 'body') return [];
    return [{ key: it.key, x: p.x, y: p.y }];
  });
  return dotUnderTap(dots, x - rect.left, y - rect.top, touch ? DOT_TAP_RADIUS.touch : DOT_TAP_RADIUS.mouse);
}, (key) => menuAt(key), () => { viewDirty = true; });
/** What a single click on a label (or the map near one) does. */
function labelPick(key: string): void {
  const lay = lastLayout.find((p) => p.key === key);
  if (lay && lay.clusterSize > 0 && labels.expanded !== key) {
    // A cluster of co-located markers: the first tap fans them out; tap one of them to pick it.
    labels.expanded = key;
    return;
  }
  const at = labelPoint(key);
  if (key.startsWith('pn:')) {
    const c = crossings[Number(key.slice(3))];
    if (!c) return;
    const t = c.t;
    store.set({ ...pickCrossing(c), t, paused: true, loadingTarget: t });
    showTapPop(t - store.get().plan.epoch, at.x, at.y, `${c.ascending ? 'Ascending' : 'Descending'} node: the orbit crosses ${crossingLabel} at ${c.inclinationDeg.toFixed(2)}° relative inclination. A plane change is cheapest here.`, lockButtons(key));
    return;
  }
  if (key.startsWith('pp:')) {
    const i = Number(key.slice(3)), s = store.get(), p = passPairs(s)[i];
    if (!p) return;
    store.set({ selectedPass: i });
    const go = button('Correct course for this pass…', () => { hideTapPop(); planner.correctPass(i); }, 'tp-correct');
    const look = button('Look at this time', () => { hideTapPop(); lookAt(p.planned.t); }, '', { title: 'Move the time cursor to the planned time of this pass: the planned ship is here then, and yours where it is at that moment' });
    const table = passTable(s, i);
    showTapPop(null, at.x, at.y, explainPass(p), [...(table ? [table] : []), look, ...(p.planned.t > nowT(s) && !p.off?.onPlan ? [go] : [])], `${passBody(p.planned.body)} pass`);
    return;
  }
  if (key.startsWith('bs:')) {
    const [, kind, k] = key.split(':'), q = shadows.shown[Number(k)];
    if (!q) return;
    if (kind === 'planned' && q.pair !== null) return labelPick(`pp:${q.pair}`);
    const t = kind === 'planned' ? q.planned : q.now;
    const look = button('Look at this time', () => { hideTapPop(); if (t !== null) lookAt(t); }, '', { title: 'Move the time cursor to the ship’s closest approach' });
    showTapPop(null, at.x, at.y, explainShadow(kind as 'now' | 'both', BODIES[q.body].name, q.late), [look], `${BODIES[q.body].name} pass`);
    return;
  }
  if (key === 'pship') {
    showTapPop(null, at.x, at.y, EXPLAIN_SHIP, [], 'Planned ship');
    return;
  }
  if (key === VIRTUAL) return virtualMenu();
  if (key.startsWith('vslot:')) return virtual.aim(Number(key.slice(6)));
  if (key === 'vcarrier') return virtual.aimPhasing();
  if (key === 'vdrop') {
    const p = virtual.phasing;
    if (p) showTapPop(p.first - store.get().plan.epoch, at.x, at.y, `The phasing orbit touches the ships' orbit here. Each time round, ${span(p.motion.period)}, the slot that is here is the next one: a ship leaves and changes its speed by ${fmtSpeed(p.dv)} to stay in it.`);
    return;
  }
  if (key.startsWith('site:') || key.startsWith('ax') || key.startsWith('lp:')) {
    const m = siteAndAxisTitles.get(key);
    if (m) showTapPop(null, at.x, at.y, m);
    return;
  }
  if (key === 'sc') store.set({ focus: SPACECRAFT });
  else if (key === 'now') lookAt(nowT(store.get()));
  else if (key.startsWith('node:')) store.set({ selectedNode: Number(key.slice(5)) });
  else if (key.startsWith('burn:')) store.set({ selectedNode: Number(key.split(':')[1]) });
  else if (key.startsWith('sep:')) {
    const j = Number(key.slice(4));
    const m = markers.find((x) => x.key === key);
    store.set({ selectedSeparation: j, selectedNode: null, ...(m ? { t: m.t, paused: true, loadingTarget: m.t } : {}) });
    if (m && m.title && document.documentElement.classList.contains('touch')) showTapPop(null, at.x, at.y, m.title);
  } else if (key.startsWith('ev:')) {
    const i = Number(key.slice(3));
    const ev = bestEstimate(store.get())?.result.events[i];
    if (!ev) return; // of the flight before an edit: gone in a moment
    store.set({ ...pickEvent(i), t: ev.t, paused: true, loadingTarget: ev.t });
    const x = allListed.find((y) => y.index === i);
    // (A pass as high as planned has no ring of its own on the map: from here to when it was to be.)
    const plan = x && pairOf(pairsShown(), x.ev), look = button('Look at its planned time', null, '', { title: 'Move the time cursor to when this pass was planned: the planned ship is here then, and yours where it is at that moment' });
    if (plan) look.onclick = () => { hideTapPop(); lookAt(plan.planned.t); };
    if (x) showTapPop(null, at.x, at.y, eventExplain(x, bodyName), [...(plan ? [look] : []), ...lockButtons(key)]);
  } else store.set({ focus: Number(key) });
}
/** Screen position of a label's anchor point (for popovers). */
function labelPoint(key: string): { x: number; y: number } {
  const e = overlay.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement | null;
  const m = e ? /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(e.style.transform) : null;
  const r = canvas.getBoundingClientRect();
  return m ? { x: Number(m[1]) + r.left, y: Number(m[2]) + r.top } : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}
const siteAndAxisTitles = new Map<string, string>();

function jumpTo(t: number): void {
  store.set({ paused: true, loadingTarget: t });
}
/** Move the time cursor (only the cursor: the clock stops, and nothing else changes). */
function lookAt(t: number): void {
  store.set({ t, paused: true, loadingTarget: t, lookHeld: null });
}

/** The coast to draw while a burn fires (cut.ts); null when none does. */
function cutShown(s: AppState): AppState['cut'] {
  const k = firingBurn(s);
  return k !== null && s.cut?.k === k && s.cut.plan === bestEstimate(s)?.plan ? s.cut : null;
}

/** A burn's axis is being dragged on the map (dragPreview): the lists and the timeline follow a few times a second. */
let handleHeld = false;
/** It has been let go, and the whole flight, flown and scored, is on its way or has just come: its line is there already, so there is no hurry. */
let settling = false;
/** After the flight has come, ms. */
const SETTLE_MS = 500;
/** What comes with a new flight, but need not come in the same frame (paced.ts), may wait. */
const mayWait = () => handleHeld || settling;

// The drawn flight's trajectory (ahead.ts bestEstimate). Subscribed before the top bar and the panels so they see it updated.
let trajectory: Trajectory | null = null;
/** The part of it that numbers are read from: all but what is kept of the flight before an edit (store.ts Kept). */
let readable: Trajectory | null = null;
store.subscribe((s, p) => {
  const r = bestEstimate(s);
  if (r !== bestEstimate(p)) {
    const x = r && drawnOf(r).samples;
    trajectory = x && flightLine(x, r.seams);
    strideHad = x && { samples: x, out: trajectory!.data };
    if (likeBefore?.of !== x) likeBefore = null;
    readable = x && r.kept ? flightLine(cutSamples(x, -Infinity, r.kept.from, Infinity, 1)) : trajectory;
  }
  if (r !== bestEstimate(p) || s.ahead !== p.ahead) trajectoryDirty = true;
  // While a burn fires, only the purple line moves (drawCut); when it starts or ends, all of what is ahead is drawn anew.
  if (cutShown(s)?.k !== cutShown(p)?.k) trajectoryDirty = true;
  else if (s.cut !== p.cut) viewDirty = true;
});

/** The Orbit panel's state source; the status line's orbit reads it too (one orbit computation: orbit-ui.ts orbitAbout). */
let orbitSrc: OrbitSource | null = null;
const hud = new Hud(
  layout.topbar,
  hudRoot,
  store,
  BODIES.map((b, i) => ({ name: b.name, defaultSecondary: defaultSecondary(i) })),
  {
    jumpTo,
    presets: [
      {
        label: 'Flight start',
        get t() {
          const pl = store.get().plan;
          return pl.epoch + simulationStartOffset(pl.start);
        },
      },
      { label: 'Today', t: utcMsToTdb(Date.now()) },
      { label: 'J2000', t: 0 },
    ],
    spacecraftName: 'Spacecraft',
    edits: editor,
    openResults: () => layout.openWindow('results'),
    togglePlay: () => togglePlay(),
    status: (s) => statusOf(s, bodyName, (id) => (orbitSrc ? orbitAbout(orbitSrc, s.t, id, 'equator') : null)),
  },
);
// Full screen (#79): a topbar button where the Fullscreen API exists, else (iOS Safari) an Add to Home Screen hint.
const fullscreenBtn = createFullscreenButton();
if (fullscreenBtn) layout.topbar.append(fullscreenBtn);
maybeShowInstallHint(hudRoot, layout.topbar);

const tmpState = new Float64Array(6);
const tmpPos = new Float64Array(3 * n);

/** Body (id) whose sphere of influence holds the craft at mission time t; the launch / start body otherwise. */
function dominantBody(tMission: number): string {
  const plan = store.get().plan;
  const fallback = plan.start.kind === 'state' ? plan.start.center : 'earth';
  const t = plan.epoch + tMission;
  if (!trajectory || !stateAt(trajectory, t, tmpState) || !eph.evaluate(t, tmpPos, null)) return fallback;
  return BODIES[holderOf(tmpState, tmpPos)].id;
}
/** The body (index) whose sphere of influence, the smallest one, holds a craft at `st` with the bodies at `at`. */
function holderOf(st: ArrayLike<number>, at: Float64Array): number {
  let best = sunIndex;
  let bestR = Infinity;
  for (let i = 0; i < n; i++) {
    const r = soi.get(BODIES[i].id);
    if (r === undefined || r >= bestR) continue;
    const d = Math.hypot(st[0] - at[3 * i], st[1] - at[3 * i + 1], st[2] - at[3 * i + 2]);
    if (d < r) {
      best = i;
      bestR = r;
    }
  }
  return best;
}
/** The orbital period of a craft in state `st` at absolute time t; NaN if unbound or not known. */
function periodOf(st: Float64Array, t: number): number {
  const p = new Float64Array(3 * n), v = new Float64Array(3 * n);
  if (!eph.evaluate(t, p, v)) return NaN;
  const i = holderOf(st, p), mu = BODIES[i].gm;
  const inv = 2 / Math.hypot(...[0, 1, 2].map((k) => st[k] - p[3 * i + k])) - [0, 1, 2].reduce((a, k) => a + (st[3 + k] - v[3 * i + k]) ** 2, 0) / mu;
  return inv > 0 ? 2 * Math.PI * Math.sqrt(1 / inv ** 3 / mu) : NaN;
}

/**
 * The body whose sphere the craft is in at an event (which has where it is). Remembered per event: a flight has thousands of
 * them, two about the Sun for each revolution, and while a burn is dragged those before it are the same objects in every flight.
 */
let dominantOf = new WeakMap<TrajectoryEvent, string>();
function dominantAt(t: number, ev: TrajectoryEvent): string {
  const had = dominantOf.get(ev);
  if (had !== undefined) return had;
  const b = 3 * bodyIndex(ev.body);
  if (!eph.evaluate(t, tmpPos, null)) return dominantBody(t - store.get().plan.epoch);
  const id = BODIES[holderOf([tmpPos[b] + ev.rel[0], tmpPos[b + 1] + ev.rel[1], tmpPos[b + 2] + ev.rel[2]], tmpPos)].id;
  dominantOf.set(ev, id);
  return id;
}

/** The frame a node added by hand at mission time t starts in: the one in view (ground.ts newNodeFrame). */
function frameForNewNode(tMission: number): NodeFrame {
  const s = store.get();
  const t = s.plan.epoch + tMission;
  return newNodeFrame(s.frame, dominantBody(tMission), (body) => {
    const i = bodyIndex(body);
    const r = soi.get(body);
    if (r === undefined || !Number.isFinite(r) || !trajectory || !stateAt(trajectory, t, tmpState) || !eph.evaluate(t, tmpPos, null)) return false;
    return Math.hypot(tmpState[0] - tmpPos[3 * i], tmpState[1] - tmpPos[3 * i + 1], tmpState[2] - tmpPos[3 * i + 2]) < r;
  });
}

function shareUrl(): string | null {
  const s = store.get();
  const h = planHash(s.missionId, flightRecord(s), s.nodeNames, s.aims, s.nodeGround, s.profile);
  return h ? `${location.origin}${location.pathname}${h}&v=${viewParam()}` : null;
}

/** The current view as a `v=` value (view-hash.ts): share links and the address bar reproduce what is on screen. */
function viewParam(): string {
  const s = store.get();
  return encodeView({
    focus: s.focus === SPACECRAFT ? 'sc' : BODIES[s.focus].id,
    frame: frameKey(s.frame, (i) => BODIES[i].id),
    t: s.loadingTarget ?? s.t,
    warp: s.warpIndex,
    // (A look-through is over with the page that plays it, but for a flight that is over: that one opens playing, as it always has.)
    paused: s.paused || (lookingThrough(s) && !flightOver(s, bestEstimate(s))),
    az: camera.azimuth,
    el: camera.elevation,
    dist: camera.targetDistance,
    node: s.selectedNode,
    sep: s.selectedSeparation,
  });
}

// ---------------------------------------------------------------------------
// Burns relative to a turning surface (ground.ts): a core engine on this thread flies the short coasts and trial burns
// behind their axes and "Stop relative to ground", with the ephemeris chunks the page holds. Null until it is made.

let ground: GroundWorld | null = null;
coreModule().then((m) => CoreEngine.create(m, null)).then((engine) => {
  const pos = new Float64Array(3 * n), vel = new Float64Array(3 * n);
  const held = new Set<number>();
  ground = {
    engine,
    cover(ta, tb) {
      const a = eph.chunkIndex(ta), b = eph.chunkIndex(tb);
      for (let k = a; k <= b; k++) {
        if (engine.has(k)) continue;
        const c = eph.chunk(k);
        if (!c) return false;
        engine.addChunk(k, c);
        held.add(k);
      }
      // A few are enough: the ones around the nodes edited lately.
      for (const k of held) if (held.size > 8 && (k < a || k > b)) { engine.evict(k); held.delete(k); }
      return true;
    },
    body(i, t, out) {
      if (!eph.evaluate(t, pos, vel)) return false;
      for (let k = 0; k < 3; k++) { out[k] = pos[3 * i + k]; out[3 + k] = vel[3 * i + k]; }
      return true;
    },
    orient: bodyOrientation,
  };
  markersDirty = true;
  store.set({ fmt: (store.get().fmt ?? 0) + 1 });
}, (e: unknown) => console.warn('burns relative to the ground: the core did not load:', e instanceof Error ? e.message : e));

/** The flight the axes over the ground come from: the best estimate, as drawn. */
const knownFlight = () => { const r = bestEstimate(store.get()); return r && { plan: r.plan, samples: r.samples }; };
/** Axes already worked out for this flight and plan (they are read every frame). */
let groundMemo: { replay: unknown; plan: unknown; world: unknown; axes: Map<string, Axes | null> } | null = null;
editor.groundAxes = (plan, i, body) => {
  const s = store.get();
  if (!ground) return null;
  if (!groundMemo || groundMemo.replay !== s.replay || groundMemo.plan !== plan || groundMemo.world !== ground) groundMemo = { replay: s.replay, plan, world: ground, axes: new Map() };
  const key = `${i}:${body}`;
  let a = groundMemo.axes.get(key);
  if (a === undefined) groundMemo.axes.set(key, (a = nodeGroundAxes(ground, knownFlight(), plan, i, body)));
  return a;
};

const ui: UiContext = {
  store,
  editor,
  soi,
  dominantBody,
  frameForNewNode,
  focusBody(id) {
    const i = bodyIndex(id);
    if (i >= 0) store.set({ focus: i });
  },
  shareUrl,
  overGroundAfter(i) {
    const s = store.get();
    const r = bestEstimate(s);
    const body = s.nodeGround[i];
    // While an edit's replay is on its way, the flight before it (the panel dims it): a drag's readout follows a moment behind.
    if (!ground || !body || !r || !trajectory || !sameNodeTimes(r.plan, s.plan)) return null;
    const flown = r.result.burns[i];
    const t = r.plan.epoch + r.plan.burns[i].start + (flown?.burnTime ?? 0);
    // (A burn the flight never reached has a time of zero.)
    return flown?.burnTime > 0 && stateAt(trajectory, t, tmpState) ? overGround(ground, body, tmpState, t) : null;
  },
  stopOverGround(i) {
    const s = store.get();
    const body = s.nodeGround[i];
    return ground && body ? stopOverGround(ground, knownFlight(), s, i, body) : { ok: false, reason: 'unknown' };
  },
  openPlanner(tab, node) {
    planner.open(tab, node ?? null);
  },
};

function failureKinds(): readonly EventKind[] {
  const def = missionById(store.get().missionId)?.def;
  const reentry = def ? JSON.stringify(def.objectives).includes('"reentry"') || JSON.stringify(def.objectives).includes('"return"') : false;
  return reentry ? ['impact'] : ['impact', 'atmosphere-entry'];
}

const planner = new PlannerWindow(store, editor, eph, pool, layout, (i) => { burnToShow = i; viewDirty = true; });
const nodesPanel = new NodesPanel(ui, planner.aim);
const eventsPanel = new EventsPanel(ui, () => ({ failureKinds: failureKinds(), targets: eventTargets(), dominant: dominantAt }), mayWait);
/** Bodies whose closest approach counts as an encounter: the mission's objective bodies, the target, the node-plane body. */
function eventTargets(): string[] {
  const def = missionById(store.get().missionId)?.def;
  const out = def ? objectiveBodies(def.objectives) : [];
  if (viewSettings.nodePlane !== 'equator') out.push(viewSettings.nodePlane);
  if (bodyTarget(viewSettings.target)) out.push(viewSettings.target);
  return out;
}
const leaderboard = new LeaderboardPanel(store, editor, () => { layout.openWindow('settings'); settingsPanel.showKey(); });
hudRoot.append(leaderboard.dialog);
hud.addStatusAction(leaderboard.barSubmit);
const viewSettings = loadViewSettings();
setDistanceMode(viewSettings.distances);
setTimeMode(viewSettings.timeMode);
setBurnCountdown(viewSettings.burnCountdown);
onTimeMode(() => {
  markersDirty = true;
  viewDirty = true;
  // Display only: bump the format version so panels re-render their text. Never replace the
  // replay here: a new replay object rebuilds the trajectory (every sample) and every panel.
  store.set({ fmt: (store.get().fmt ?? 0) + 1 });
  if (crossings.length) nodeSummary();
});
onDistanceMode(() => {
  markersDirty = true;
  viewDirty = true;
  store.set({ fmt: (store.get().fmt ?? 0) + 1 }); // display only, as for the time mode
});
const viewOptions = new ViewOptions(store, viewSettings, () => {
  viewDirty = true;
  crossingsDirty = true;
  updateDrawn();
  trajectoryDirty = true; // the drawn span splits the lines ahead and sets the glow's pulses
  orbitPanel?.schedule();
});
const settingsPanel = new SettingsPanel(viewSettings, hud.perfPanel, () => applyGlow());
const orbitMass = (t: number): number => {
  const r = bestEstimate(store.get());
  if (!r) return NaN;
  const sm = drawnOf(r).samples;
  const N = sm.length / REPLAY_SAMPLE_STRIDE;
  let lo = 0, hi = N - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (sm[mid * REPLAY_SAMPLE_STRIDE] <= t) lo = mid; else hi = mid; }
  return sm[lo * REPLAY_SAMPLE_STRIDE + 7];
};
const orbitPanel: OrbitPanel = new OrbitPanel(store, orbitSrc = {
  craft: (t, out) => { if (!readable || !stateAt(readable, t, out)) return false; out[6] = orbitMass(t); return true; },
  bodies: (t, pos, vel) => eph.evaluate(t, pos, vel),
  dominant: (tm) => dominantBody(tm),
  planeNormal: (center, t, pos, vel) => {
    const plane = viewSettings.nodePlane;
    const nrm = [0, 0, 0];
    if (plane === 'ecliptic') return { n: [...ECLIPTIC_POLE], label: 'ecliptic' };
    const target = bodyIndex(plane);
    const use = plane === 'equator' || target === center ? 'equator' : plane;
    if (!planeNormalAt(center, use, t, pos, vel, nrm)) return null;
    return { n: nrm, label: use === 'equator' ? `${BODIES[center].name}'s equator` : `${BODIES[target].name}'s orbital plane` };
  },
  orientation: (center, t, out) => bodyOrientation(center, t, out),
  stage: (tm) => { const p = store.get().plan; if (!(p.lowerStages?.length)) return null; const k = stageAt(p, tm); const row = stageRows(p)[k]; return row ? { tag: row.tag, name: row.name } : null; },
});
orbitPanel.onDetails = () => layout.openWindow('orbit');

// The target (target.ts): a body, the virtual craft or none, remembered with the view settings, never part of the plan.
const virtual = new VirtualOrbitMap({
  changed(how) {
    viewDirty = true;
    targetKnown();
    targetPanel.update();
    // The nodes against its plane follow a drag about ten times a second.
    if (how === 'done') crossingsDirty = markersDirty = true;
    else if (performance.now() - virtualNodesAt > 100 && !crossingWork) { crossingsDirty = true; virtualNodesAt = performance.now(); }
  },
  redraw: () => { viewDirty = true; },
  behind: (p) => behindBody(p, 0),
  spots() {
    const g = gizmo.boxes(), rc = canvas.getBoundingClientRect();
    const marks = lastItems.filter((x) => x.onScreen && /^(node:|burn:|sep:|sc$)/.test(x.key)).map((x) => ({ x: x.x, y: x.y, r: 26 }));
    return [...marks, ...g.map((b) => ({ x: b.x + b.w / 2 - rc.left, y: b.y + b.h / 2 - rc.top, r: b.w / 2 + 18 }))];
  },
  reach: (i) => virtualReach(i),
  room: (i) => (soi.size ? roomOf(i, virtualReach) : null), // (the spheres come with the core)
  says: (id) => { const x = readoutSource(); return readoutOf(id).value(x) ?? ''; },
  show(i, r) {
    if (store.get().focus !== i) store.set({ focus: i });
    camera.setDistance(4.5 * Math.max(r, BODIES[i].radius));
  },
  free: () => freeMap(),
  wheel: (e) => mapInput.wheel(e),
  menu: (x, y) => mapMenu(x, y, false),
  plan: () => store.get().plan,
  clicked: () => virtualMenu(),
});
let virtualNodesAt = 0;
for (const l of virtual.lines) scene.addLayer(l);
scene.addLayer(virtual.stand);
/** The flight as planned (profile.ts), beside the one expected now. */
const profileMap = new ProfileMap(UNIT, () => PARENTS), PROFILE_CSS = `#${MAP.profile.toString(16)}`;
scene.addLayer(profileMap);
new ProfileKeeper(store);
store.subscribe((s, p) => { if (s.planned !== p.planned) markersDirty = true; });
const pairsShown = () => (viewSettings.showProfile ? passPairs(store.get()) : []);
/** From the craft down to the ground it all but stands still over, in the color of the flight ahead. */
const craftStand = new GroundStand(MAP.coast, UNIT), COAST_CSS = `#${MAP.coast.toString(16)}`;
scene.addLayer(craftStand);
/** How far from body i an orbit about it can go: its sphere of influence; about the Sun, twice Neptune's distance; nowhere about a moon whose sphere is inside it. */
const virtualReach = (i: number): number => (BODIES[i].id === 'sun' ? 9e12 : soi.get(BODIES[i].id) ?? (soi.size ? 0 : 9e12));
/** What a virtual orbit is made from: the plan, the flight at the cursor, the bodies. */
function placeWorld(): PlaceWorld {
  const s = store.get(), state = new Float64Array(6);
  const flying = !!readable && stateAt(readable, s.t, state);
  return { plan: s.plan, t: s.t, craft: flying ? { state, about: bodyIndex(dominantBody(s.t - s.plan.epoch)) } : null, bodies: (t, which, p, v) => eph.evaluateBodies(t, which, p, v), reach: virtualReach };
}
/** The frame the virtual orbit holds still in (over-ground.ts), and the one it was gone to from. */
function stillFrame(): { kind: 'surface' | 'sunward' | 'inertial'; center: number } | null {
  const m = virtual.moving, i = m ? bodyIndex(m.orbit.body) : -1;
  return m && { kind: stillIn(m, spinOf(i, store.get().t).spin, sunRate(i)), center: i };
}
let stillFrom: { from: FrameSpec; focus: number; to: FrameSpec } | null = null;
/** Go there, or back: the same side of the body stays in view, or the nearest to it with daylight where the Sun has a side. */
function viewStill(): void {
  const s = store.get(), to = stillFrame();
  if (!to) return;
  const back = sameFrame(s.frame, to), frame = back ? stillFrom?.from : to, f = frame && frameAt(ctx, frame, s.t);
  if (!frame || !f) return;
  const v = sameView([0, 1, 2].map((k) => camera.position[k] - camera.target[k]), fs.axes, f.axes, frame.kind === 'sunward');
  const r = virtual.orbit!.ra, d = camera.targetDistance, near = s.focus === to.center && d > 1.5 * r && d < 40 * r;
  const focus = back ? stillFrom!.focus : to.center;
  stillFrom = back ? null : { from: s.frame, focus: s.focus, to };
  camera.stop();
  store.set({ frame, focus });
  camera.azimuth = v.azimuth;
  camera.elevation = v.elevation;
  if (!back && !near) virtual.lookAt();
}
/** The target; null: none is set. */
const currentTarget = (): TrackedTarget | null => (viewSettings.target === VIRTUAL ? virtual.target : bodyTarget(viewSettings.target));
if (!currentTarget()) viewSettings.target = '';
const passFinder = new PassFinder({
  flight: () => readable,
  craft: (t, out) => !!readable && stateAt(readable, t, out),
  bodies: (t, which, p, v) => eph.evaluateBodies(t, which, p, v),
  reach: (id) => soi.get(id) ?? Infinity,
  coverage: () => coverageVersion,
  found: () => targetKnown(),
});
const targetReader = new TargetReader({
  craft: (t, out) => !!readable && stateAt(readable, t, out),
  bodies: (t, which, p, v) => eph.evaluateBodies(t, which, p, v),
  dominant: (tm) => dominantBody(tm),
  crossings: () => ({ list: readCrossings(), of: crossingTarget, gaps: crossingGaps.any || !!bestEstimate(store.get())?.kept }),
  passes: (target) => (virtual.dragging ? null : passFinder.read(target)), // (looked for once it is let go)
});
function setTarget(id: string): void {
  // The virtual orbit is made when it is first asked for, ready to be shaped.
  const made = id === VIRTUAL && !virtual.target;
  if (made) virtual.create(firstPlace(placeWorld()));
  viewSettings.target = id;
  saveViewSettings(viewSettings);
  virtual.edit(made);
  scene.setTargetPath(bodyIndex(id));
  viewOptions.targetChanged();
  crossingsDirty = markersDirty = viewDirty = true;
  store.set({ fmt: (store.get().fmt ?? 0) + 1 }); // display only, as for the time mode
}
/** What the readouts read. */
const readoutSource = () => {
  const s = store.get(), target = currentTarget();
  return { s, orbit: orbitPanel.last, target: target && targetReader.read(s, target), frame: hud.shown, shownDv: (i: number) => editor.shownDv(i) };
};
const targetPanel: TargetPanel = new TargetPanel(readoutSource, setTarget, new VirtualPanel(virtual, {
  t: () => store.get().t,
  reach: virtualReach,
  pole: (i, t) => spinOf(i, t).pole,
  place: (i) => { const w = placeWorld(); return soi.size ? presetPlace(w, i ?? placeBody(w)) : null; }, // (the spheres come with the core)
  tune: (o, key) => virtual.load(o, key),
  gesture: (open) => virtual.gesture(open),
  load(o) {
    if (!virtual.orbit) virtual.load(o);
    else o = { ...o }; // (another one than any before it)
    if (viewSettings.target !== VIRTUAL) setTarget(VIRTUAL);
    virtual.edit(true);
    if (virtual.orbit !== o) virtual.load(o);
  },
  target: () => viewSettings.target,
  still() {
    const s = store.get(), to = stillFrame();
    if (stillFrom && !sameFrame(s.frame, stillFrom.to)) stillFrom = null; // (gone elsewhere since)
    if (!to || !sameFrame(s.frame, to)) return to && 'View where it holds still';
    return stillFrom && sameFrame(stillFrom.to, to) ? (stillFrom.from.kind === 'inertial' ? 'Back to fixed stars' : 'Back to the view before') : null;
  },
  viewStill,
  when: (t) => fmtTime(t - store.get().plan.epoch, 0),
  reads: (id) => readoutOf(id).value(readoutSource()) ?? '',
  create: () => setTarget(VIRTUAL),
  remove: () => { virtual.remove(); setTarget(''); },
}));
/** More is known about the target than when it was last shown: ephemeris has arrived, or its plane's crossings have been worked out. */
const targetKnown = () => {
  if (!viewSettings.target) return;
  readouts.update();
  targetPanel.update();
};

// The windows and their buttons in the toolbar. Each panel is in one window, named after what it is about.
const readouts = new ReadoutsPanel(readoutSource);
orbitPanel.onOrbit = () => readouts.update();
store.subscribe(() => { readouts.update(); targetPanel.update(); });
const startPanel = new StartPanel(ui);
const page = (...parts: HTMLElement[]) => el('div', { className: 'win-page' }, ...parts);
const missionPanel = new MissionPanel(ui, leaderboard.missionSubmit);
layout.addWindow('mission', 'Mission', missionPanel.root, {
  // As wide as the readouts above it; wider for a mission with variants, whose picker says what each one flies.
  size: { get w() { return missionById(store.get().missionId)?.variants?.length ? 356 : 280; }, h: 700 },
  fit: true, side: 'right', tools: [missionPanel.resetBtn],
});
store.subscribe((s, p) => { if (s.missionId !== p.missionId) layout.arrange(); });
layout.addWindow('launch', 'Launch', startPanel.root, { size: { w: 398, h: 760 }, min: { w: 350, h: 140 }, fit: true });
layout.addWindow('vehicle', 'Vehicle', page(new VehiclePanel(ui).root, panelFold('vehicle-craft', new CraftPanel(ui).root, true)), { size: { w: 360, h: 760 }, min: { w: 300, h: 140 }, fit: true });
nodesPanel.onTourFold = () => { markersDirty = true; };
layout.addWindow('burn', 'Burns', nodesPanel.root, { size: { w: 420, h: 2000 }, min: { w: 300, h: 140 }, fit: true });
layout.addWindow('readouts', 'My readouts', readouts.root, { size: { w: 280, h: 560 }, fit: true, side: 'right', tools: [readouts.chooseBtn], opened: () => readouts.opened() });
readouts.onResize = () => layout.arrange(); // (the windows below make room)
layout.addWindow('orbit', 'Orbit', orbitPanel.root, { size: { w: 360, h: 640 }, fit: true, side: 'right' });
layout.addWindow('target', 'Target', targetPanel.root, { size: { w: 340, h: 560 }, min: { w: 310, h: 140 }, fit: true, side: 'right', opened: () => targetPanel.show() });
targetPanel.onResize = () => layout.arrange();
layout.addWindow('results', 'Results', page(new ResultsPanel(ui).root, panelFold('results-events', eventsPanel.root, true), leaderboard.root), { size: { w: 360, h: 760 }, fit: true, side: 'right' });
// (Its key is from when it was called Map: what is kept under it, its place and its folds, stays.)
layout.addWindow('map', 'View', page(hud.viewPanel, viewOptions.root, panelFold('map-frame', hud.infoPanel), panelFold('map-time', hud.timePanel)), { size: { w: 364, h: 760 }, fit: true, side: 'right' });
layout.addWindow('settings', 'Settings', settingsPanel.root, { size: { w: 340, h: 560 }, fit: true, side: 'right', closed: () => settingsPanel.closed() });
for (const t of TOOLS) layout.addTool(t.id === 'planner' ? { ...t, open: () => planner.open() } : t);
const timeline = new Timeline(store, {
  busy: mayWait,
  events: () => listed.filter((x) => !x.distant).map((x) => ({ t: x.ev.t, label: eventMarker(x, bodyName), words: eventWords(x, bodyName), kind: x.failure ? 'failure' : x.role === 'closest' ? 'closest' : 'event', old: keptAt(x.ev.t) })),
  crossings: () => (viewSettings.showNodes ? crossings.map((c) => ({ t: c.t, ascending: c.ascending, words: `${c.ascending ? 'Ascending' : 'Descending'} node (crosses ${crossingLabel})`, old: keptAt(c.t) })) : []),
  period: (t) => periodAt(t),
  separations: () => { const p = store.get().plan; return separationsOf(p).map((x) => ({ t: p.epoch + x.time, label: `Separation ${separationTag(p, x)}` })); },
  moveSeparation: (j, t) => { editor.moveSeparation(j, Math.round(t - store.get().plan.epoch)); },
  snapSeparation: (j, t, last) => {
    // Whole seconds, then off any burn (the validator's rule): a drop inside a burn lands just before or after it.
    const p = store.get().plan;
    return p.epoch + snapSeparationTime(p.burns, Math.round(t - p.epoch), Math.round(last - p.epoch), simulationStartOffset(p.start), p.duration);
  },
  selectSeparation: (j) => { const p = store.get().plan; const sp = p.separations?.[j]; store.set({ selectedSeparation: j, selectedNode: null, ...(sp ? { t: p.epoch + sp.time, paused: true, loadingTarget: p.epoch + sp.time } : {}) }); },
  openBurn: () => layout.openWindow('burn'),
}, editor, { toggle: () => toggleLook(), warp: (d) => hud.stepWarp(d) }, () => layout.arrange());
layout.bottom.prepend(timeline.root);
// Above the timeline: the orbit at the cursor as one line, and the map legend.
const clockBar = new ClockBar(store, {
  lookAtNow: () => lookAt(nowT(store.get())),
  rewind: () => rewindTo(store.get().t - store.get().plan.epoch),
  fire: () => togglePlay(),
  correct: () => planner.open('course'),
});
layout.bottom.prepend(clockBar.root);
const legend = new MapLegend(store);
layout.bottom.prepend(el('div', { className: 'map-strip' }, orbitPanel.strip, legend.root));

let viewDirty = true;
scene.sky.onLoad = () => { viewDirty = true; wake(); };
/** Size the canvas and center the camera's focus in the part of the map between the bars. */
function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (scene.renderer.getPixelRatio() !== pixelRatio()) scene.renderer.setPixelRatio(pixelRatio());
  scene.resize(w, h);
  const f = layout.freeRect();
  const cx = (f.left + (window.innerWidth - f.right)) / 2;
  const cy = (f.top + (window.innerHeight - f.bottom)) / 2;
  scene.camera.setViewOffset(w, h, Math.round(w / 2 - cx), Math.round(h / 2 - cy), w, h);
  scene.camera.updateProjectionMatrix();
  viewDirty = true;
  wake(); // (with a new size the canvas is empty now)
}
window.addEventListener('resize', resize);
layout.onChange(resize);
resize();
store.subscribe(() => {
  viewDirty = true;
  wake();
});
document.addEventListener('visibilitychange', () => {
  last = performance.now();
  viewDirty = true;
});

// ---------------------------------------------------------------------------
// Replay: every plan change is replayed in the worker

/** The latest full (not preview) replay delivered: a drag preview draws its trajectory up to the edited burn. */
let lastFullReplay: AppState['replay'] = null;
/** The error band around the latest flight's planned path, from its burn k on (ahead.ts), and as last drawn (and what it was drawn for). */
let band: { of: ReplayView; plan: MissionPlan; k: number; legs: readonly BandLeg[]; done: boolean; drawn: { key: string; legs: readonly BandLeg[]; gaps: EphemerisGaps } & BandMeshes | null } | null = null;
/** The band on the map: the burn it starts at, its legs, and the plan and frame it was drawn for; or null. */
let bandShown: { k: number; legs: readonly BandLeg[]; plan: MissionPlan; view: string } | null = null;
let bandDirty = true;
/** Per leg's burn, the end of its bright stretch (absolute s; rebuildTrajectory). */
const legBright = new Map<number, number>();

/** The flight after the edited burn as one edit of a drag has it: how far it is flown (absolute s), and the events found on it. */
interface PreviewRun { id: number; plan: MissionPlan; t: number; done: boolean; live: LiveEvents }
/** Whose the line's pieces are that no edit of the drag has replaced: the last full flight's. */
const GRABBED = 'grabbed';
/** Slices of one of them that are not drawn yet: from `from` to where it was flown then. */
interface Slices { run: PreviewRun; from: number; to: number; done: boolean; samples: Float64Array[] }
/**
 * Drag preview (gizmo axis drag on burn `burn`; replay-client.ts requestPreview). Every edit's first revolutions come at once, and are drawn in
 * the next frame, put into the line there is; the rest of the flight follows, an edit or some old while the handle moves (replay-worker.ts).
 */
const dragPreview = {
  burn: null as number | null, used: false,
  /** The newest edit there are slices of, and those by id whose rest may still come. */
  newest: null as PreviewRun | null, runs: new Map<number, PreviewRun>(),
  /** The edit whose orbit after the burn is drawn, and from where to where (absolute s) it is of that edit without a gap. */
  line: null as { run: PreviewRun; from: number; to: number } | null,
  /** Not drawn yet: the newest edit's first slices, and what has come of the rest since `restDrawn`. */
  near: null as Slices | null, rest: [] as Slices[], nearDrawn: 0, restDrawn: 0, nears: 0,
  /** The samples and events last drawn, and how far some edit of this drag is flown (absolute s). */
  drawn: null as Float64Array | null,
  events: null as readonly TrajectoryEvent[] | null,
  /** Which edit's flight each piece of them is. Numbers: what the line there was had past its own seams. */
  pieces: [] as readonly Piece<PreviewRun | typeof GRABBED | number>[],
  reached: -Infinity,
  /** How many samples at the start are the same in all its lines. */
  same: 0,
  /** The handle has been let go; the last edit's flight is awaited, but no longer than this timer. */
  letGo: 0 as ReturnType<typeof setTimeout> | 0,
  /** It is here: over as soon as it is drawn. */
  ended: false,
};
/** Its lines, and the same as toStride7 has them. */
const dragLines = new LineBuffers(), dragPoints = new LineBuffers();
/** Of a long flight's preview the rest is drawn about this often (ms): sooner in a frame with no new orbit after the burn, later in one that it takes from that. */
const PREVIEW_REST_MS = 120;
/** And only after this many orbits after the burn, where frames are slow. */
const PREVIEW_NEARS = 5;
/** With no new orbit after the burn for this long (ms) the handle rests: the rest is drawn as it comes. */
const PREVIEW_RESTS_MS = 50;
/** After the release the last edit's flight is flown to its end for no longer than this (ms), then the whole of it, scored. */
const PREVIEW_END_MS = 1000;
const liveEvents = (): LiveEvents => new LiveEvents(LIVE_BODIES, (t, which, p, v) => eph.evaluateBodies(t, which, p, v));
const LIVE_BODIES = BODIES.map((b) => ({ id: b.id, refRadius: b.refRadius, atmosphere: ATMOSPHERE_HEIGHT[b.id] ?? 0 }));
/** While a line comes in nearly every frame of a drag, its crossings wait for a frame without one, but no longer than this, ms (five times that with the cursor before the burn: those shown are around it, and stay as they are). */
const CROSSINGS_WAIT_MS = 100;
/** Since when crossings have been waiting; 0: they are not. */
let crossingsWait = 0;

/** The flight's last sample at or before t: where a preview from there goes on. */
function sampleBefore(r: AppState['replay'], t: number): Float64Array | null {
  const S = REPLAY_SAMPLE_STRIDE, k = r ? samplesUpTo(r.samples, t) : 0;
  return k > 0 ? r!.samples.subarray((k - 1) * S, k * S) : null;
}
/** How many of the samples are at or before t. */
function samplesUpTo(x: Float64Array, t: number): number {
  let lo = 0, hi = x.length / REPLAY_SAMPLE_STRIDE;
  while (lo < hi) { const m = (lo + hi) >> 1; if (x[m * REPLAY_SAMPLE_STRIDE] <= t) lo = m + 1; else hi = m; }
  return lo;
}
/** How near the craft must be to each body for its events to be listed (events-view.ts listEvents). */
const eventReach = () => {
  const always = [...eventTargets(), BODIES[nodeCenter()].id];
  // (A moon too small for a sphere, as Mimas, never holds the craft: only hitting it counts. Watched from anywhere, its fast orbit cost more than all the rest.)
  return BODIES.map((b, i) => (always.includes(b.id) ? Infinity : 10 * (soi.get(b.id) ?? (meta[i].parent < 0 ? Infinity : 10 * b.refRadius))));
};
/** The spheres whose crossings the replay reports: the mission's, else the sandbox's. */
const eventSpheres = () => { const def = missionById(store.get().missionId)?.def; return def ? def.spheres ?? [] : sandboxSpheres() ?? []; };

/** The edited burns flown for their planned durations (the base replay's own times are for the old plan). */
function previewBurns(base: NonNullable<AppState['replay']>, plan: MissionPlan, burn: number): NonNullable<AppState['replay']>['result'] {
  const burns = base.result.burns.map((b, k) => (k < burn || !plan.burns[k] ? b : { ...b, burnTime: plan.burns[k].duration }));
  return { ...base.result, burns };
}

/** Draw slices: each is put into the line there is, between the two times it covers. Of an edit's rest only what is past the part of the one drawn. */
function drawSlices(near: Slices | null, rest: Slices | null): void {
  const base = lastFullReplay; // the flight the preview continues
  if (dragPreview.burn === null || !base) return;
  const { line } = dragPreview;
  if (rest && line) {
    const from = rest.run === line.run ? rest.from : Math.max(rest.from, line.to);
    if (from > rest.from) rest = { ...rest, from, samples: rest.samples.map((x) => x.subarray(samplesUpTo(x, from) * REPLAY_SAMPLE_STRIDE)) };
    if (rest.to > from) splice(base, rest);
  }
  if (near) {
    // Dragged in time a burn may go on from later than the one drawn did: up to there the flight is the one before the drag again.
    const S = REPLAY_SAMPLE_STRIDE, was = dragPreview.line?.from ?? Infinity;
    if (was < near.from) splice(base, { run: GRABBED, from: was, to: near.from, done: false, samples: [base.samples.subarray(samplesUpTo(base.samples, was) * S, samplesUpTo(base.samples, near.from) * S)] });
    splice(base, near, true);
    dragPreview.line = { run: near.run, from: near.from, to: near.to };
  }
  // The line is of the edit whose orbit after the burn it has; an edit's rest alone does not make it that edit's.
  if (!dragPreview.drawn || !dragPreview.line) return;
  const { plan } = dragPreview.line.run, end = plan.epoch + plan.duration;
  const view = { ...base, plan, result: { ...previewBurns(base, plan, dragPreview.burn), events: dragPreview.events ?? [] }, samples: dragPreview.drawn, seams: seamsOf(dragPreview.pieces), evaluation: null, preview: Math.min(dragPreview.reached, end) - plan.epoch };
  // The coast with no burns ahead does not depend on them (a flown burn cannot be dragged).
  const { ahead: a, cut } = store.get();
  store.set({ replay: view, ahead: a && { ...a, plan }, cut: cut && { ...cut, plan }, replayStatus: 'running' });
}
/** Put slices into the line. `on`: they go on from the flight that was grabbed; else only from the same edit's. */
function splice(base: NonNullable<AppState['replay']>, { run, from, to, done, samples }: Omit<Slices, 'run'> & { run: PreviewRun | typeof GRABBED }, on = false): void {
  const S = REPLAY_SAMPLE_STRIDE, shown = store.get().replay ?? base;
  const was = dragPreview.drawn, prev = was ?? drawnOf(shown).samples;
  const head = samplesUpTo(prev, from), after = done ? prev.length / S : samplesUpTo(prev, to), tail = prev.length / S - after;
  let n = 0;
  for (const x of samples) n += x.length;
  // Up to where the first change began, every line of this drag is the flight before it.
  dragPreview.same = prev === base.samples ? head : Math.min(dragPreview.same, head);
  const { out, has } = dragLines.next(head * S + n + tail * S, dragPreview.same * S);
  out.set(prev.subarray(has, head * S), has);
  let o = head * S;
  for (const x of samples) {
    out.set(x, o);
    o += x.length;
  }
  out.set(prev.subarray(after * S), o);
  // (Two in one frame: what neither has changed.)
  const x = likeBefore?.of === prev && strideHad?.samples !== prev ? likeBefore : null;
  likeBefore = prev !== dragPreview.drawn && prev !== base.samples ? null
    : { of: out, before: x?.before ?? prev, head: Math.min(head, x?.head ?? head), tail: Math.min(tail, x?.tail ?? tail), same: dragPreview.same };
  dragPreview.drawn = out;
  if (!was) dragPreview.pieces = piecesOf<PreviewRun | typeof GRABBED | number>(GRABBED, (k) => k, shown.seams);
  dragPreview.pieces = putPiece(dragPreview.pieces, run, from, done ? Infinity : to, on);
  dragPreview.events = previewEvents(dragPreview.events ?? drawnOf(shown).events, from, (run === GRABBED ? base.result : run.live).events, done ? Infinity : to);
  dragPreview.reached = Math.max(dragPreview.reached, done ? Infinity : to);
}

/** Samples of the rest drawn in one frame while the handle moves: more would hold up the next one. */
const PREVIEW_REST_SAMPLES = 5000;
/** The first of the rest that is not drawn yet, taken from what waits. */
function someRest(most: number): Slices {
  const { rest } = dragPreview, x = rest[0], S = REPLAY_SAMPLE_STRIDE;
  let k = 0, n = 0;
  while (k < x.samples.length && n < most) n += x.samples[k++].length / S;
  const last = x.samples[k - 1];
  if (k >= x.samples.length || !last?.length) {
    rest.shift();
    return x;
  }
  const to = last[last.length - S];
  rest[0] = { ...x, from: to, samples: x.samples.slice(k) };
  return { ...x, to, done: false, samples: x.samples.slice(0, k) };
}

/** A line this many samples long after the burn may be made anew whole in a frame. */
const PREVIEW_SHORT = 4000;
/**
 * At the start of a frame: draw what has come. What two lines share is taken over only before and after one change, so on a long flight it is either the orbit
 * after the burn or some of the rest.
 */
function flushPreview(now: number): void {
  const { near, line, drawn } = dragPreview;
  if (dragPreview.letGo && !near) {
    // The orbit after the burn is there already. The rest of the last edit comes in one go: it is here sooner when nothing is drawn on the way.
    if (!dragPreview.ended) return;
    dragPreview.rest = dragPreview.rest.filter((x) => x.run === dragPreview.newest);
  }
  const rest = dragPreview.rest[0];
  const short = !!drawn && !!near && drawn.length / REPLAY_SAMPLE_STRIDE - samplesUpTo(drawn, near.from) < PREVIEW_SHORT;
  if (rest && line && (short || (now - dragPreview.restDrawn >= (near ? 1.5 : 0.5) * PREVIEW_REST_MS && (!near || dragPreview.nears >= PREVIEW_NEARS)) || (!near && now - dragPreview.nearDrawn > PREVIEW_RESTS_MS))) {
    dragPreview.restDrawn = now;
    dragPreview.nears = 0;
    if (!short || !near) return drawSlices(null, someRest(now - dragPreview.nearDrawn > PREVIEW_RESTS_MS ? Infinity : PREVIEW_REST_SAMPLES));
    dragPreview.rest.shift();
    dragPreview.near = null;
    if (near.done) dragPreview.rest = []; // (it may end long before the edit they are of)
    return drawSlices(near, near.done ? null : rest);
  }
  if (near) {
    dragPreview.near = null;
    dragPreview.nearDrawn = now;
    dragPreview.nears++;
    if (near.done) dragPreview.rest = [];
    return drawSlices(near, null);
  }
  if (dragPreview.ended && !rest) endDragPreview();
}

/** A handle of burn i's gizmo is being dragged: its edits are previewed from that burn on. */
function previewFrom(i: number): void {
  if (dragPreview.letGo && dragPreview.burn === i) {
    // Grabbed again at once: the same drag goes on.
    clearTimeout(dragPreview.letGo);
    dragPreview.letGo = 0;
    dragPreview.ended = settling = false;
  } else if (dragPreview.letGo) endDragPreview();
  dragPreview.burn = i;
  handleHeld = true;
  bandDirty = true; // hidden while dragging: it is the old plan's
}

/** Nothing of this drag is drawn yet, or no more: it starts from the last full flight. */
function forgetDrawn(): void {
  dragPreview.runs.clear();
  dragLines.clear();
  dragPoints.clear();
  Object.assign(dragPreview, { newest: null, line: null, ended: false, near: null, rest: [], drawn: null, events: null, pieces: [], reached: -Infinity, same: 0 });
}

/** The drag is over: the full replay of the final plan (scored) replaces the preview. */
function endDragPreview(): void {
  if (dragPreview.letGo) clearTimeout(dragPreview.letGo);
  const { used } = dragPreview;
  forgetDrawn();
  Object.assign(dragPreview, { burn: null, used: false, letGo: 0 });
  handleHeld = false;
  bandDirty = true;
  replayClient.endPreview();
  const s = store.get();
  settling = used && errorCount(planErrors(s.plan)) === 0;
  if (settling) replayClient.request(s.plan, s.missionId, nowMet(s));
}

/** A run's own cut is as old as its request: one the page has asked for since, of the same burn, is further on. */
function newerCut(old: AppState['cut'], cut: AppState['cut']): AppState['cut'] {
  return old && cut && old.plan === cut.plan && old.k === cut.k && old.t >= cut.t && old.t <= nowMet(store.get()) + 1 ? old : cut;
}
/** A plan whose cut could not be flown: not asked for again. */
let cutFailed: MissionPlan | null = null;

const replayClient = new ReplayClient(eph, {
  onPreview(d) {
    if (dragPreview.burn === null) return;
    if (d.first) {
      dragPreview.newest = { id: d.id, plan: d.plan, t: d.from, done: false, live: liveEvents() };
      dragPreview.newest.live.begin(sampleBefore(lastFullReplay, d.from), eventReach());
      dragPreview.runs.set(d.id, dragPreview.newest);
      metrics.previewLatencyMs = d.latencyMs;
    }
    const run = dragPreview.runs.get(d.id), newest = dragPreview.newest;
    if (!run || !newest) return;
    // (The rest comes of one edit at a time, each newer than the last.)
    if (!d.first) for (const id of dragPreview.runs.keys()) if (id < d.id) dragPreview.runs.delete(id);
    run.live.add(d.samples, eventSpheres(), d.done && d.t < d.plan.epoch + d.plan.duration - 1e-3);
    run.t = d.t;
    run.done = d.done;
    const { near, rest } = dragPreview, last = rest[rest.length - 1], had = near?.run === run ? near : last?.run === run ? last : null;
    const slices: Slices = had && !d.first ? { ...had, to: d.t, done: d.done, samples: [...had.samples, d.samples] } : { run, from: d.from, to: d.t, done: d.done, samples: [d.samples] };
    if (d.first || had === near && near) dragPreview.near = slices;
    else if (had) rest[rest.length - 1] = slices;
    else rest.push(slices);
    viewDirty = true;
    wake();
    if (dragPreview.letGo && newest.done && newest.plan === store.get().plan) dragPreview.ended = true;
  },
  onBand(d) {
    if (lastFullReplay?.plan !== d.plan) return;
    // Until it is whole, the band of the flight before stays (tracking refines the same plan's: no blinking).
    if (!d.done && band?.plan === d.plan && (band.of !== lastFullReplay || d.legs.length <= band.legs.length)) return;
    band = { of: lastFullReplay, plan: d.plan, k: d.k, legs: d.legs, done: d.done, drawn: null };
    if (d.done) {
      store.set({ spread: d.spread });
      markersDirty = true;
    }
    bandDirty = true;
    viewDirty = true;
    wake();
  },
  onResult(d) {
    // The first look at a long flight, when a drag has already flown more of this very plan: what is drawn stays until the whole
    // flight is here (a month low over the Moon takes seconds, and would shrink to its first hours for them).
    const shown = store.get().replay;
    if (d.preview !== null && shown?.plan === d.plan && shown.preview !== null && shown.preview >= d.preview) {
      store.set({ cut: newerCut(store.get().cut, d.cut && { plan: d.plan, asked: false, banded: false, ...d.cut }), replayStatus: 'running' });
      return;
    }
    const view: ReplayView = { plan: d.plan, result: d.result, evaluation: d.evaluation, samples: d.samples, replayMs: d.replayMs, latencyMs: d.latencyMs, preview: d.preview, tracking: d.tracking };
    if (d.preview === null) {
      lastFullReplay = view;
      ways = { plan: d.plan, coasts: new Map() };
      if (d.ahead?.coast) gotWay(d.plan, d.ahead.k, d.ahead.coast);
    }
    if (d.preview === null && d.plan === store.get().plan && settling) setTimeout(() => { settling = false; }, SETTLE_MS);
    // After any other edit (#321), and a release whose last edits no preview had flown yet (#254): the line of the edit before goes on past the first look.
    const joined = d.preview !== null && shown ? joinShown(view, shown, store.get().ahead) : null;
    store.set({
      replay: joined?.replay ?? view,
      ...(store.get().replay?.plan === d.plan ? {} : { spread: null }),
      ahead: joined ? joined.ahead : d.ahead && { plan: d.plan, ...d.ahead },
      cut: newerCut(store.get().cut, d.cut && { plan: d.plan, asked: false, banded: false, ...d.cut }),
      replayStatus: d.stale || d.preview !== null ? 'running' : store.get().replayStatus,
    });
    if (d.preview === null) wantWay();
  },
  onWay: gotWay,
  onCut(plan, cut) {
    if (!cut) cutFailed = plan;
    else if (bestEstimate(store.get())?.plan === plan) store.set({ cut: { plan, asked: true, banded: cutBanded, ...cut } });
  },
  onChunk(k, coeffs) {
    if (eph.install(k, coeffs)) {
      coverageVersion++;
      pool.installed();
      wake();
    }
  },
  onStatus(s) {
    store.set({ replayStatus: s });
  },
  feed: (ks, give) => pool.feed(ks, give),
  onLoading(x) {
    store.set({ flightLoading: x });
  },
  onError(message) {
    settling = false;
    metrics.errors.push(message);
    console.error('replay worker:', message);
    // The status is back to idle; say why the trajectory did not update instead of showing a stale one silently.
    store.set({ notice: `The replay failed: ${message.split('\n')[0]}` });
  },
});

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** The hash the app last read or wrote; anything else in the address bar is a navigation still to be handled. */
let knownHash = location.hash;

/** The events and crossings the timeline last drew its marks from. */
let timelineMarks: [unknown, unknown] = [null, null];

/** A burn is gone from the plan: of the flight shown, only what holds without it stays until the edited plan's replay is here (#134). */
function burnDropped(): void {
  replayClient.invalidate();
  lastFullReplay = null;
  const s = store.get();
  const v = s.replay && validPart(s.replay, s.ahead, s.plan);
  // (The coast "if the engine shut down now" of a burn that is firing has none of the later burns in it.)
  store.set({ replay: v?.replay ?? null, ahead: v?.ahead ?? null, cut: v && s.cut && { ...s.cut, plan: s.plan }, spread: null, replayStatus: 'running' });
  burnGone = true;
}

function planChanged(): void {
  const s = store.get();
  if (errorCount(planErrors(s.plan)) === 0) {
    if (dragPreview.letGo) endDragPreview(); // another edit, just after a release
    // A gizmo axis drag: only the flight after the edited burn changes; the worker flies it progressively.
    else if (dragPreview.burn !== null && lastFullReplay) {
      dragPreview.used = true;
      replayClient.requestPreview(s.plan, s.missionId, dragPreview.burn);
    } else replayClient.request(s.plan, s.missionId, nowMet(s));
  }
  else store.set({ replayStatus: 'idle' });
  saveSoon();
}

/** Save the editor state and update the share link shortly (after a burst of edits settles). */
function saveSoon(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const st = store.get();
    save(st.missionId, flightRecord(st), st.parked, st.nodeNames, st.aims, st.nodeGround, st.profile, st.tour);
    // The address bar moved to a hash the app has not handled yet (a link pasted or navigated to, whose hashchange
    // event is still queued): writing now would overwrite the link before the listener below sees it (#27).
    if (location.hash !== knownHash) return;
    writeHash();
  }, 250);
}

/** Save and update the address at once: after a burn fires or a rewind (a reload must not draw another error), and on leaving. */
function saveNow(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  const st = store.get();
  save(st.missionId, flightRecord(st), st.parked, st.nodeNames, st.aims, st.nodeGround, st.profile, st.tour);
  writeHash();
}
/** The address when the page last started being left: the one a reload opens, though the clock may write newer ones before `pagehide`. */
let leftFrom: string | null = null;
addEventListener('beforeunload', () => { leftFrom = location.hash; });
addEventListener('pagehide', () => {
  // (A link pasted into the address bar and not opened yet is where the page is going: no note.)
  const at = location.hash, to = at === knownHash ? hashNow() : null;
  saveNow();
  try {
    noteLeft(sessionStorage, to === null ? [] : [leftFrom ?? at, at], to ?? at);
  } catch {
    // Storage full or blocked: a reload opens the address last written before.
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

/** The plan and the current view as a hash; null while the plan is invalid. */
function hashNow(): string | null {
  const st = store.get();
  const h = planHash(st.missionId, flightRecord(st), st.nodeNames, st.aims, st.nodeGround, st.profile);
  return h && `${h}&v=${viewParam()}`;
}

/** Put them in the address bar (no history entry). */
function writeHash(): void {
  if (location.hash !== knownHash) return;
  const full = hashNow();
  if (full && location.hash !== full) {
    history.replaceState(null, '', full);
    knownHash = location.hash;
  }
}

// The view (camera, time cursor, focus, frame, selection) follows the address bar once it holds still for a
// moment (~300 ms); while playing, the moving time cursor is written about once a second.
let lastView = '';
let savedNow: number | null = store.get().now;
let viewTicks = 0;
setInterval(() => {
  const v = viewParam();
  const playing = !store.get().paused;
  if (v === lastView || (playing && ++viewTicks >= 3)) {
    viewTicks = 0;
    if (saveTimer === null) {
      const st = store.get();
      if (st.now !== savedNow) save(st.missionId, flightRecord(st), st.parked, st.nodeNames, st.aims, st.nodeGround, st.profile, st.tour);
      savedNow = st.now;
      writeHash();
    }
  }
  lastView = v;
}, 300);

// A plan link opened in a tab that already runs the app (pasted into the address bar, or a fragment-only navigation)
// changes only the hash: the page is not reloaded, and the startup code that loads a shared link (and says why it
// was refused) does not run. Worse, the pending save above then wrote the current plan's hash over the link, so
// even a manual reload lost it. Load the link the way a fresh page does: drop the pending save and reload.
addEventListener('hashchange', () => {
  const s = store.get();
  const h = planHash(s.missionId, flightRecord(s), s.nodeNames, s.aims, s.nodeGround, s.profile);
  if (new URLSearchParams(location.hash.slice(1)).get('p') === null || location.hash === h || (h !== null && location.hash.startsWith(`${h}&v=`) && location.hash.slice(h.length + 3) === viewParam())) {
    knownHash = location.hash;
    return;
  }
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  location.reload();
});

store.subscribe((s, p) => {
  if (s.plan.epoch !== p.plan.epoch && s.loadingTarget === null) {
    // Liftoff / start moved: keep the time cursor at the same mission elapsed time, inside the flight.
    const met = Math.max(simulationStartOffset(s.plan.start), Math.min(s.plan.duration, s.t - p.plan.epoch));
    store.set({ t: s.plan.epoch + met, loadingTarget: s.plan.epoch + met });
  }
  if (s.plan !== p.plan || s.missionId !== p.missionId) {
    if (s.missionId === p.missionId && s.plan.burns.length < p.plan.burns.length) burnDropped();
    planChanged();
  }
  else if (s.parked !== p.parked || s.nodeNames !== p.nodeNames || s.nodeGround !== p.nodeGround || s.aims !== p.aims || s.profile !== p.profile || s.tour !== p.tour) saveSoon();
  if (s.nodeNames !== p.nodeNames || s.nodeGround !== p.nodeGround) markersDirty = true;
  if (s.selectedEvent !== p.selectedEvent || s.selectedNode !== p.selectedNode || s.selectedSeparation !== p.selectedSeparation) markersDirty = true;
  if (s.selectedCrossing !== p.selectedCrossing) viewDirty = true;
});
store.subscribe((s, p) => {
  // A burn fired, or seeds were discarded: keep that before anything else happens.
  if (s.plan !== p.plan && burnsIgnited(s.plan) !== burnsIgnited(p.plan)) saveNow();
});
planChanged();
// The ascent preview (planAscent: the vehicle panel, stage figures, the staging check) runs in the
// Rust core on this thread (core-ascent.ts), from the module the page compiles once. Until the
// instance is made it shows nothing; then the plan is re-set so everything that shows it re-renders
// (and the staging check runs; the replay is requested again for the new plan object, usually
// superseding the first request inside its debounce, since instantiating takes milliseconds).
// The sandbox spheres of influence come from the same instance.
coreModule().then(installAscentCore).then(
  () => {
    for (const s of sandboxSpheres() ?? []) soi.set(s.body, s.radius);
    dominantOf = new WeakMap();
    crossingsHad = null;
    store.set({ plan: { ...store.get().plan } });
  },
  (e: unknown) => console.warn('ascent preview: the core did not load:', e instanceof Error ? e.message : e),
);

/** The samples that a preview's flight (`of`) has in common with the one `before` it, at the start and at the end; `same`: with all of this drag, at the start. */
let likeBefore: { of: Float64Array; before: Float64Array; head: number; tail: number; same: number } | null = null;
/** The flight last taken apart by toStride7 as a whole, and what came of it: the next preview's is the same up to the burn. */
let strideHad: { samples: Float64Array; out: Float64Array } | null = null;
function toStride7(samples: Float64Array): Float64Array {
  const m = samples.length / REPLAY_SAMPLE_STRIDE;
  const x = likeBefore?.of === samples && strideHad?.samples === likeBefore.before ? likeBefore : null;
  const { out, has } = x ? dragPoints.next(m * SAMPLE_STRIDE, x.same * SAMPLE_STRIDE) : { out: new Float64Array(m * SAMPLE_STRIDE), has: 0 };
  if (x) {
    out.set(strideHad!.out.subarray(has, x.head * SAMPLE_STRIDE), has);
    out.set(strideHad!.out.subarray(strideHad!.out.length - x.tail * SAMPLE_STRIDE), (m - x.tail) * SAMPLE_STRIDE);
    sharing(strideHad!.out, out, x);
  }
  const from = x?.head ?? 0, to = m - (x?.tail ?? 0);
  for (let i = from, a = from * REPLAY_SAMPLE_STRIDE, b = from * SAMPLE_STRIDE; i < to; i++, a += REPLAY_SAMPLE_STRIDE, b += SAMPLE_STRIDE) for (let k = 0; k < SAMPLE_STRIDE; k++) out[b + k] = samples[a + k];
  return out;
}
/** The trajectory through samples as the worker sends them; `seams`: where they go over to another flight. */
const flightLine = (samples: Float64Array, seams?: readonly number[]): Trajectory => trajectoryFrom(toStride7(samples), samples, seams);

// ---------------------------------------------------------------------------
// Input: drag rotates, wheel zooms, a click on the trajectory adds a burn there

// Tap popover: "add node here" at the picked trajectory point (touch and pen; a mouse click adds directly).
const tapPop = el('div', { className: 'tap-pop', role: 'dialog', ariaLabel: 'Trajectory point' });
tapPop.hidden = true;
hudRoot.append(tapPop);
let tapPick: { t: number; x: number; y: number } | null = null;
function hideTapPop(): void {
  popKey = null;
  tapPop.hidden = true;
  tapPick = null;
  hoverHide();
}
/** Popover at a screen point: a sentence (optional) and, for a trajectory time t (mission time), its readout and "Add node here". */
function showTapPop(t: number | null, x: number, y: number, text?: string, extra: HTMLElement[] = [], title = 'Point'): void {
  tapPick = t === null ? null : { t, x, y };
  if (!extra.length) popKey = null;
  const kids: HTMLElement[] = [];
  const head = el('div', { className: 'tp-head' });
  const close = button('✕', hideTapPop, 'icon', { ariaLabel: 'Dismiss' });
  const parts = t === null ? null : pointParts(t);
  head.append((parts && t !== null ? timeEl(t, 0, 'tp-time') : el('span', { className: 'tp-time', textContent: title })), close);
  kids.push(head);
  if (text) kids.push(el('div', { className: 'tp-text', textContent: text }));
  if (t !== null && parts) {
    if (parts.dist !== null) {
      kids.push(el('div', {}, valueRow('Distance', parts.dist).root, valueRow('Speed', `${parts.speed} (${parts.body}-relative)`).root));
    }
    const past = t < nowMet(store.get()) - 0.06;
    if (past) {
      kids.push(el('div', { className: 'tp-text', textContent: 'Already flown: a burn can only be planned ahead of now.' }));
      const rw = button('Rewind to here', () => {
        hideTapPop();
        rewindTo(t);
      }, 'tp-rewind', { title: REWIND_HINT });
      if (!isHistorical(store.get().missionId)) kids.push(rw);
    }
    const add = button('', () => {
      const p = tapPick;
      hideTapPop();
      if (p) addNodeAt(p.t);
    }, 'primary tp-add', { ariaLabel: 'Add node here' });
    add.append(el('span', { textContent: 'Add node here' }));
    const kbd = el('kbd', { className: 'tp-kbd', textContent: 'N' });
    kbd.setAttribute('aria-hidden', 'true');
    add.append(kbd);
    if (!past) kids.push(add);
  }
  kids.push(...extra);
  tapPop.replaceChildren(...kids);
  tapPop.hidden = false;
  placeTapPop(x, y);
}
function placeTapPop(x: number, y: number): void {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const pw = tapPop.offsetWidth || Math.min(300, W - 16);
  // Never over the picked point (a second click there must reach the map): above it, or below if no room.
  const h = tapPop.offsetHeight || 80;
  const above = y - h - 20;
  const top = above >= 60 ? above : y + 20;
  // Clear of the open windows too; with no room for that, of as many as there is, those in front first.
  const point = { x: x - 8, y: y - 8, w: 16, h: 16 }, wins = layout.windowRects();
  let at: Rect;
  do at = clearOf({ x: x - pw / 2, y: top, w: pw, h }, [point, ...wins], { x: 8, y: 8, w: W - 16, h: H - 16 }, 4, 600);
  while (wins.some((o) => at.x < o.x + o.w && o.x < at.x + at.w && at.y < o.y + o.h && o.y < at.y + at.h) && wins.pop());
  tapPop.style.left = `${at.x}px`;
  tapPop.style.top = `${at.y}px`;
}

const mapInput = new MapInput(canvas, {
  rotate: (a, e) => camera.rotate(a, e),
  zoom: (f) => camera.zoom(f),
  fling: (a, e) => camera.fling(a, e),
  stop: () => camera.stop(),
  changed: () => {
    viewDirty = true;
    wake();
  },
  // A click never adds a node: on the trajectory it picks that point (select, then "Add node here" or N / Enter);
  // near a marker it goes to the marker, by the same precedence as a double click (pick.ts). Bodies have no single-click action.
  menu: (x, y, type) => mapMenu(x, y, type !== 'mouse'),
  tap: (x, y, type) => mapTap(x, y, type),
  doubleTap: (x, y, type) => focusAt(x, y, type !== 'mouse'),
});

/** Right click on the map: the event marker there, else a cluster that may hold one, else the body. */
function mapMenu(x: number, y: number, touch: boolean): void {
  const near = candidatesAt(x, y, touch, false);
  const c = pickTarget(near.filter((q) => /^(ev|pn):/.test(q.key))) ?? pickTarget(near.filter((q) => (lastLayout.find((p) => p.key === q.key)?.clusterSize ?? 0) > 0))
    ?? pickTarget(candidatesAt(x, y, touch, true).filter((q) => q.kind === 'body'));
  if (c) menuAt(c.key);
  else hideTapPop();
}
function mapTap(x: number, y: number, type: string): void {
    const c = pickTarget(candidatesAt(x, y, type !== 'mouse', false));
    if (!c || c.kind === 'trajectory') labels.expanded = null; // a tap away from an expanded cluster folds it
    if (!c) {
      hideTapPop();
      return;
    }
    if (c.kind === 'trajectory') selectPoint(Number(c.key), x, y);
    else {
      hideTapPop();
      labelPick(c.key);
    }
}

/** Candidates under or near a client point, for pickTarget. Occluded markers and far-side trajectory points are never candidates. */
function candidatesAt(x: number, y: number, touch: boolean, withBodies: boolean, preferKey?: string): PickCandidate[] {
  const rect = canvas.getBoundingClientRect();
  const px = x - rect.left;
  const py = y - rect.top;
  const R = touch ? 28 : 14;
  const out: PickCandidate[] = [];
  for (const it of lastItems) {
    const kind = kindOfLabel(it.key);
    if (!kind || kind === 'body' || !it.onScreen) continue;
    if (it.key === preferKey) {
      out.push({ kind, key: it.key, screenDist: 0, depth: 0 });
      continue;
    }
    if (it.occluded) continue;
    // Absorbed into a cluster: the cluster's leader stands for it; fanned out: at its ring position.
    const lay = lastLayout.find((p) => p.key === it.key);
    if (lay?.clusteredInto) continue;
    const d = Math.hypot((lay?.x ?? it.x) - px, (lay?.y ?? it.y) - py);
    if (d <= R) out.push({ kind, key: it.key, screenDist: d, depth: 0 });
  }
  if (withBodies) {
    const pr = { x: 0, y: 0 };
    for (let i = 0; i < n; i++) {
      if (leftOut[i] || !scene.project(lastFramePos, 3 * i, camera.position, pr)) continue;
      const dist = Math.hypot(lastFramePos[3 * i] - camera.position[0], lastFramePos[3 * i + 1] - camera.position[1], lastFramePos[3 * i + 2] - camera.position[2]);
      const rad = scene.pixelRadius(BODIES[i].radius, dist);
      const d = Math.hypot(pr.x - px, pr.y - py);
      const hit = String(i) === preferKey || (d <= Math.max(rad, touch ? 22 : 10) && !behindBody(lastFramePos, 3 * i, i));
      if (hit) out.push({ kind: 'body', key: String(i), screenDist: d, depth: dist - BODIES[i].radius });
    }
  }
  const t = pickTrajectory(x, y, R);
  if (t !== null && t >= simulationStartOffset(store.get().plan.start)) out.push({ kind: 'trajectory', key: String(t), screenDist: Math.hypot(pickScreen.x - x, pickScreen.y - y), depth: 0 });
  return out;
}

/** Double click / double tap: focus what is under the pointer (precedence in pick.ts); a burn or separation also opens the Burns window. Never adds or removes anything. */
function focusAt(x: number, y: number, touch: boolean, preferKey?: string): void {
  hideTapPop();
  const c = pickTarget(candidatesAt(x, y, touch, true, preferKey));
  if (!c) return;
  const s = store.get();
  if (c.kind === 'spacecraft') focusCraftAt(null);
  else if (c.kind === 'node' || c.kind === 'event') {
    const t = markerTime(c.key);
    if (c.key.startsWith('node:') || c.key.startsWith('burn:')) store.set({ selectedNode: Number(c.key.split(':')[1]) });
    if (c.key.startsWith('sep:')) store.set({ selectedSeparation: Number(c.key.slice(4)), selectedNode: null });
    if (/^(node|burn|sep):/.test(c.key)) layout.openWindow('burn');
    if (c.key.startsWith('ev:') || c.key.startsWith('pn:')) store.set(pickOf(c.key));
    if (t !== null) focusCraftAt(t);
  } else if (c.kind === 'site') {
    // Lagrange points are not a camera focus (yet): a double tap explains them, as a single tap does.
    if (c.key.startsWith('lp:')) labelPick(c.key);
    else focusSite(c.key);
  }
  else if (c.kind === 'body') {
    const i = Number(c.key);
    if (s.focus !== i) store.set({ focus: i });
    // Frame it: the disc fills about two thirds of the view height.
    const half = (scene.camera.fov * Math.PI) / 360;
    camera.setDistance((BODIES[i].radius / Math.sin(half)) * 1.5);
  } else if (c.kind === 'trajectory') focusCraftAt(s.plan.epoch + Number(c.key));
  lastFocusPick = c;
}
let lastFocusPick: PickCandidate | null = null;

/** What selects the event or the node crossing of a marker's key. */
function pickOf(key: string): Partial<AppState> {
  const i = Number(key.slice(3)), c = key.startsWith('pn:') ? crossings[i] : undefined;
  return key.startsWith('ev:') ? pickEvent(i) : c ? pickCrossing(c) : {};
}
/** Absolute time of a node, burn-end, event or AN / DN marker. */
function markerTime(key: string): number | null {
  if (key.startsWith('pn:')) return crossings[Number(key.slice(3))]?.t ?? null;
  const m = [...markers, ...apsisMarkers].find((x) => x.key === key) ?? burnEnds.flatMap((b) => [b.start, b.end]).find((x) => x.key === key);
  return m ? m.t : null;
}

/** Focus the spacecraft (at time t: the time cursor moves there), at a distance that shows its neighborhood. */
function focusCraftAt(t: number | null): void {
  const s = store.get();
  camera.refocus();
  if (t !== null) store.set({ t, paused: true, loadingTarget: t, focus: SPACECRAFT });
  else store.set({ focus: SPACECRAFT });
  const tt = t ?? s.t;
  let d = 2e6;
  if (trajectory && stateAt(trajectory, tt, tmpState) && eph.evaluate(tt, tmpPos, null)) {
    const di = bodyIndex(dominantBody(tt - s.plan.epoch));
    if (di >= 0) d = 0.5 * Math.hypot(tmpState[0] - tmpPos[3 * di], tmpState[1] - tmpPos[3 * di + 1], tmpState[2] - tmpPos[3 * di + 2]);
  }
  camera.setDistance(Math.max(5e4, Math.min(2e10, d)));
}

/** Focus Earth with the launch site facing the camera, in the center of the view. */
function focusSite(key: string): void {
  const p = siteFrame.get(key);
  if (earth < 0 || !p) return;
  if (store.get().focus !== earth) store.set({ focus: earth });
  const dx = p[0] - lastFramePos[3 * earth], dy = p[1] - lastFramePos[3 * earth + 1], dz = p[2] - lastFramePos[3 * earth + 2];
  const r = Math.hypot(dx, dy, dz);
  camera.azimuth = Math.atan2(dy, dx);
  camera.elevation = Math.max(-1.55, Math.min(1.55, Math.asin(dz / r)));
  camera.setDistance(BODIES[earth].radius * 2.2);
  viewDirty = true;
}

/** Screen disc (client px) of body i this frame, or null. */
function bodyDisc(i: number): { x: number; y: number; r: number } | null {
  const pr = { x: 0, y: 0 };
  if (i < 0 || !scene.project(lastFramePos, 3 * i, camera.position, pr)) return null;
  const d = Math.hypot(lastFramePos[3 * i] - camera.position[0], lastFramePos[3 * i + 1] - camera.position[1], lastFramePos[3 * i + 2] - camera.position[2]);
  const rc = canvas.getBoundingClientRect();
  return { x: pr.x + rc.left, y: pr.y + rc.top, r: scene.pixelRadius(BODIES[i].radius, d) };
}
/**
 * What a window that opens by itself should leave in view: the middle of the map with the body in focus (as large as it is
 * drawn, up to a third of the free width and height: zoomed in, it is everywhere), and the selected burn with its handles.
 */
function mapKeepsClear(): Rect[] {
  const f = freeMap(), i = store.get().selectedNode;
  const r = Math.max(60, Math.min(f.w / 6, f.h / 3, (store.get().focus >= 0 && bodyDisc(store.get().focus)?.r) || 0) + 12);
  const out: Rect[] = [{ x: f.x + f.w / 2 - r, y: f.y + f.h / 2 - r, w: 2 * r, h: 2 * r }];
  const g = i === null ? undefined : nodeGeom.get(i), at = { x: 0, y: 0 };
  if (g && scene.project(g.pos, 0, camera.position, at)) out.push({ x: at.x - 90, y: at.y - 90, w: 180, h: 180 });
  return out;
}
/** The part of the map between the bars, client px. (`freeRect` gives margins.) */
function freeMap(): Rect {
  const f = layout.freeRect();
  return { x: f.left, y: f.top, w: window.innerWidth - f.left - f.right, h: window.innerHeight - f.top - f.bottom };
}
/** A burn the planner just put in the plan, until the map has it to show. */
let burnToShow: number | null = null;
/**
 * Bring that burn to where it and its handles can be seen, unless they can be already: turn the view about the body
 * in focus so the burn is on the near side, a little right of center (the planner opens on the left); a burn far
 * from that body is gone to instead.
 */
function showPlannedBurn(): void {
  const s = store.get();
  const g = burnToShow === null || s.replay?.plan !== s.plan ? undefined : nodeGeom.get(burnToShow);
  if (!g || burnToShow === null) return;
  const t = s.plan.epoch + nodesOf(s.plan)[burnToShow].node.t;
  burnToShow = null;
  const room = 90, f = freeMap(), w = planner.rect(), at = { x: 0, y: 0 };
  const seen = scene.project(g.pos, 0, camera.position, at) && !behindBody(g.pos, 0)
    && at.x > f.x + room && at.x < f.x + f.w - room && at.y > f.y + room && at.y < f.y + f.h - room
    && !(w && at.x > w.left - room && at.x < w.right + room && at.y > w.top - room && at.y < w.bottom + room);
  if (seen) return;
  const d = s.focus >= 0 ? [0, 1, 2].map((k) => g.pos[k] - lastFramePos[3 * s.focus + k]) : [Infinity, 0, 0];
  const r = Math.hypot(...d);
  if (!(s.focus >= 0 && r < 20 * BODIES[s.focus].radius)) return focusCraftAt(t);
  camera.azimuth = Math.atan2(d[1], d[0]) - 0.6;
  camera.elevation = Math.max(-1.2, Math.min(1.2, Math.asin(d[2] / r)));
  viewDirty = true;
}

/** Single click on the trajectory: the time cursor moves to that point and a popover offers "Add node here". */
function selectPoint(tm: number, x: number, y: number): void {
  const t = store.get().plan.epoch + tm;
  store.set({ t, paused: true, loadingTarget: t });
  showTapPop(tm, x, y);
}
const lastFramePos = new Float64Array(3 * n);
/** Label items of the last rendered frame (canvas px), for hit tests; launch sites in frame coordinates. */
let lastItems: LabelItem[] = [];
/** The moons without a name or a dot in the last frame, one with their planet from there (far-moons.ts). */
let leftOut: readonly boolean[] = [];
/** This frame's label layout (clusters: a tap on a cluster expands it). */
let lastLayout: Placed[] = [];
const siteFrame = new Map<string, Float64Array>();

/** Nearest drawn, visible (not behind a body) trajectory sample to a client point (within `radius` px), as mission time. */
function pickTrajectory(x: number, y: number, radius = 14): number | null {
  const path = trajectoryPathCache;
  if (!path) return null;
  const rect = canvas.getBoundingClientRect();
  const px = x - rect.left;
  const py = y - rect.top;
  if (pickBlocks?.path !== path) pickBlocks = { path, blocks: pathBlocks(path.points) };
  const pr = { x: 0, y: 0 };
  // Far-side points hidden behind a body are not hit-testable.
  const i = nearestSample(pickBlocks.blocks, path.times.length, scene.pickView(camera.position), px, py, radius, pr,
    (k) => scene.project(path.points, 3 * k, camera.position, pr), (k) => behindBody(path.points, 3 * k));
  if (i < 0) return null;
  scene.project(path.points, 3 * i, camera.position, pr);
  pickScreen.x = pr.x + rect.left;
  pickScreen.y = pr.y + rect.top;
  return path.times[i] - store.get().plan.epoch;
}
/** The drawn path in blocks (path-pick.ts), made at the first look for a point on it. */
let pickBlocks: { path: FramePath; blocks: PathBlocks } | null = null;
const pickScreen = { x: 0, y: 0 };

/** Client position of the drawn line at sample `f` (fractional: on the straight line between two samples), or null (off camera, or hidden behind a body with `visibleOnly`). */
function pathPointOnScreen(path: FramePath, f: number, visibleOnly: boolean): ScreenPt {
  const i = Math.floor(f), u = f - i;
  if (u > 0 && path.gaps?.includes(i)) return null;
  for (let k = 0; k < 3; k++) pathP[k] = u > 0 ? path.points[3 * i + k] + u * (path.points[3 * i + 3 + k] - path.points[3 * i + k]) : path.points[3 * i + k];
  if (!scene.project(pathP, 0, camera.position, pathScreen) || (visibleOnly && behindBody(pathP, 0))) return null;
  const rect = canvas.getBoundingClientRect();
  return { x: pathScreen.x + rect.left, y: pathScreen.y + rect.top };
}
const pathP = new Float64Array(3);
const pathScreen = { x: 0, y: 0 };

/**
 * Client position of the drawn trajectory's sample nearest mission time `tMission` (with `between`, the point between two
 * samples that are drawn far apart), or null (off camera, or hidden behind a body with `visibleOnly`).
 */
function trajectoryScreenAt(tMission: number, visibleOnly = false, between = false): { x: number; y: number } | null {
  const path = trajectoryPathCache;
  if (!path || path.times.length === 0) return null;
  const t = store.get().plan.epoch + tMission;
  const i = sampleIndexAt(path.times, t);
  const p = pathPointOnScreen(path, i, visibleOnly);
  const j = t > path.times[i] ? i + 1 : i - 1;
  if (between && p && j >= 0 && j < path.times.length && t !== path.times[i]) {
    const q = pathPointOnScreen(path, j, visibleOnly);
    const u = (t - path.times[i]) / (path.times[j] - path.times[i]);
    if (q && u > 0 && u < 1 && Math.hypot(q.x - p.x, q.y - p.y) > LONG_SEGMENT) return pathPointOnScreen(path, i + u * (j - i), visibleOnly) ?? p;
  }
  return p;
}

/** Fractional index of absolute time t on a path. */
function pathIndexAt(path: FramePath, t: number): number {
  const v = vertexAt(path.times, t), h = path.times[v + 1] - path.times[v];
  return h > 0 ? v + Math.max(0, t - path.times[v]) / h : v;
}
/**
 * Mission time a node drag moves to along `path` (the burn's way: wayPath) from mission time `fromT`, and where that is: seen or behind a
 * body (path-drag.ts slideAlong). Behind the camera it stays where it is.
 */
function dragTrajectory(path: FramePath, x: number, y: number, drag: { t: number; px: number; py: number; slide: Slide }): { t: number; at: ScreenPt } | null {
  const count = path.times.length, { epoch } = store.get().plan;
  if (count === 0) return null;
  const at = (f: number): ScreenPt => pathPointOnScreen(path, f, false);
  const from = pathIndexAt(path, drag.t + epoch);
  if (!at(from)) return null;
  const f = slideAlong(at, count, from, x, y, dragReach(drag.px, drag.py, x, y), drag.slide);
  const k = Math.floor(f);
  const t = f > k ? path.times[k] + (f - k) * (path.times[k + 1] - path.times[k]) : path.times[k];
  return { t: t - epoch, at: at(f) };
}

// The way a burn slides along while its time is dragged: the flight without it (burn-way.ts).
/** The coasts without a burn there are for the latest full flight, by burn: the next one's comes with it, a later one's when that is selected. */
let ways: { plan: MissionPlan; coasts: Map<number, Float64Array> } | null = null;
/** The way of the last burn dragged. */
let way: BurnWay | null = null;
/** The stretch of it on the map around the burn, and the line drawn of that. */
let wayLine: { way: BurnWay; frame: FrameSpec; epoch: number; line: Trajectory; path: SmoothPath; before: boolean; after: boolean; clipped: number | null } | null = null;
let wayDrawn: { path: FramePath; from: number; until: number } | null = null;
/** The end of the way (absolute s) past whose middle the burn was when a full flight was asked for. */
let wayGrown = NaN;
/** The burn whose time is being dragged. */
let sliding: number | null = null;
/** Points added to that line at most (smooth-path.ts). */
const WAY_POINTS = 3000;

/** Have the selected burn's way ready before it is grabbed. */
function wantWay(): void {
  const s = store.get(), i = s.selectedNode;
  if (sliding !== null && way?.coasts) return; // it asks for more as it needs it (slideTo)
  if (i !== null && i >= burnsIgnited(s.plan) && ways?.plan === s.plan && s.plan.burns[i] && !ways.coasts.has(i)) replayClient.requestWay(i);
}
store.subscribe((s, p) => { if (s.selectedNode !== p.selectedNode || s.plan !== p.plan) wantWay(); });
/** A coast without burn k of `plan` has come: the way of the burn being dragged gets longer by it. */
function gotWay(plan: MissionPlan, k: number, coast: Float64Array): void {
  if (ways?.plan === plan) ways.coasts.set(k, coast);
  if (sliding !== k || way?.k !== k || !sameBefore(way.plan, plan, k)) return;
  if (way.extend(coast)) {
    wayLine = null;
    viewDirty = true;
    wake();
  }
}
/** The way of burn i, from the latest full flight; the one there is while its drag lasts, and until there is a coast for the next. */
function wayOf(i: number): BurnWay | null {
  const { plan } = store.get(), full = lastFullReplay;
  const fits = way?.k === i && sameBefore(way.plan, plan, i);
  if (sliding === i && fits) return way;
  const coast = ways && ways.plan === full?.plan ? ways.coasts.get(i) : undefined;
  if (full && sameBefore(full.plan, plan, i) && (coast || !fits)) way = new BurnWay(full.plan, i, full.samples, coast ?? null);
  else if (!fits) way = null;
  return way;
}
/** The burn's way on the map around mission time t; null while the flight up to it is not known. */
function wayPath(i: number, t: number): SmoothPath | null {
  const { frame, plan: { epoch } } = store.get(), w = wayOf(i), at = epoch + t;
  sliding = i;
  if (!w) return null;
  const x = wayLine;
  if (x && x.way === w && x.frame === frame && x.epoch === epoch && !partDue(x.path.times, x.before, x.after, at) && (x.clipped === null || x.clipped === coverageVersion)) return x.path;
  const part = w.part(at);
  const path = smoothPath(ctx, frame, part.line, { seeds: [at], budget: WAY_POINTS });
  wayLine = { way: w, frame, epoch, ...part, path, clipped: path.base.times.length < part.line.n ? coverageVersion : null };
  return path;
}
/** Client position of the burn's way at mission time t; null where it does not reach (the coast is not known yet). */
function wayScreenAt(i: number, t: number, visibleOnly: boolean): ScreenPt {
  const path = wayPath(i, t), at = store.get().plan.epoch + t;
  if (!path || path.times.length === 0 || way!.end < at) return null;
  return pathPointOnScreen(path, pathIndexAt(path, at), visibleOnly);
}
/** The time a drag of burn i's grip gives it, and where on its way that is; null: it stays. */
function slideTo(i: number, x: number, y: number, drag: { t: number; px: number; py: number; slide: Slide }): { t: number; at: ScreenPt } | null {
  const s = store.get(), path = wayPath(i, drag.t);
  const hit = path && way && dragTrajectory(path, x, y, drag);
  if (!hit) return null;
  const end = way!.end - s.plan.epoch;
  // Most of the coast is behind it: more of it is flown from the burn's new time, unless the flight ends there.
  if (hit.t + s.plan.epoch > (way!.ignition + way!.end) / 2 && end < s.plan.duration - 1) {
    replayClient.requestWay(i);
    // (That flies from the last full flight. The previews of a drag make none, so one is asked for here, once for each end of the way.)
    if (wayGrown !== way!.end) {
      wayGrown = way!.end;
      if (errorCount(planErrors(s.plan)) === 0) replayClient.request(s.plan, s.missionId, nowMet(s));
    }
  }
  // Without the coast the way ends at the ignition, before the burn's middle: it can go back, but not on, until that is here.
  if (!way!.coasts && hit.t >= end - 1e-3) return null;
  const t = burnTimeWithin(s.plan, i, hit.t, earliestIgnition(s));
  return t === null ? null : t === hit.t ? hit : { t, at: wayScreenAt(i, t, false) };
}
/** The drag is over. The way is kept: the next grab may come before the flight of the new time does. */
function endSlide(): void {
  if (sliding === null) return;
  sliding = wayDrawn = null;
  scene.setWay([]);
  markersDirty = true;
}
/** The state on the way at absolute time t; false when it is not on it. */
const wayState = (t: number, out: Float64Array): boolean => !!wayLine && stateAt(wayLine.line, t, out);
/** Draw the way from the burn's ignition on, as far as the purple line past a burn is drawn. */
function drawWay(frame: FrameSpec): void {
  const s = store.get(), b = sliding === null ? undefined : s.plan.burns[sliding];
  if (sliding === null || !b) return;
  const t = s.plan.epoch + b.start, path = wayPath(sliding, nodesOf(s.plan)[sliding].node.t);
  if (!path || wayLine!.frame !== frame) return;
  if (wayDrawn && wayDrawn.path === path && t >= wayDrawn.from && t < wayDrawn.until) return;
  const st = new Float64Array(6), end = path.times[path.times.length - 1];
  const period = wayState(t, st) ? periodOf(st, t) : NaN;
  const until = drawnEnd(viewSettings, t, period, end).t;
  // From a revolution before the burn: it may go back too, though not before now nor into the burn before it.
  const prev = s.plan.burns[sliding - 1];
  const from = Math.max(path.times[0], nowT(s), prev ? s.plan.epoch + prev.start + prev.duration : -Infinity, period > 0 ? t - period : -Infinity);
  // Drawn again before the burn gets to its end.
  wayDrawn = { path, from, until: until < end ? (t + until) / 2 : Infinity };
  const a = vertexAt(path.times, from), z = Math.min(path.times.length - 1, vertexAt(path.times, until) + 1);
  scene.setWay(z > a ? anchorSegments(path.points.subarray(3 * a, 3 * z + 3), UNIT) : []);
}
/** When the burn being dragged ignites, and where the ship is then: on the coast without it. */
function slidingText(i: number): string | undefined {
  const { plan } = store.get(), b = plan.burns[i];
  if (sliding !== i || !b) return undefined;
  const p = pointParts(b.start, wayLine?.line);
  return `ignition ${p.time}${p.dist === null ? '' : `\n${p.dist} · ${p.speed} (${p.body})`}`;
}

/** The point's mission time, distance from its reference body, speed relative to it ("12,345 m/s") and that body's name: on the flight, or another `line`. */
function pointParts(tm: number, line: Trajectory | null = readable): { time: string; dist: string | null; speed: string; body: string } {
  const r = bestEstimate(store.get());
  const t = (r?.plan.epoch ?? store.get().plan.epoch) + tm;
  const st = new Float64Array(6);
  const bp = new Float64Array(3 * n);
  const bv = new Float64Array(3 * n);
  if (!line || !stateAt(line, t, st) || !eph.evaluate(t, bp, bv)) return { time: fmtTime(tm, 0), dist: null, speed: '', body: '' };
  const di = line === readable ? bodyIndex(dominantBody(tm)) : holderOf(st, bp);
  const alt = Math.hypot(st[0] - bp[3 * di], st[1] - bp[3 * di + 1], st[2] - bp[3 * di + 2]) - BODIES[di].refRadius;
  const v = Math.hypot(st[3] - bv[3 * di], st[4] - bv[3 * di + 1], st[5] - bv[3 * di + 2]);
  return { time: fmtTime(tm, 0), dist: fromSurface(alt, BODIES[di].id), speed: `${Math.round(v).toLocaleString('en-US')} m/s`, body: BODIES[di].name };
}

/** "T+… · alt … km · … m/s (Earth)": the point's mission time, altitude and speed relative to its reference body. */
function pointReadout(tm: number): string {
  const p = pointParts(tm);
  return p.dist === null ? p.time : `${p.time} · ${p.dist} · ${p.speed} (${p.body})`;
}

// Pointer feedback: over a point a click would pick, a crosshair cursor, a marker on the curve and a readout.
// Same hit test and radius as the click (pickTrajectory, 14 px).
const hoverMark = el('div', { className: 'hover-mark' });
const hoverRead = el('div', { className: 'hover-read' });
hoverMark.hidden = hoverRead.hidden = true;
hudRoot.append(hoverMark, hoverRead);
function hoverHide(): void {
  hoverMark.hidden = hoverRead.hidden = true;
  canvas.classList.remove('add-here');
}
function hoverShowAt(x: number, y: number, text: string | null): void {
  hoverMark.hidden = false;
  hoverMark.style.transform = `translate(${x}px, ${y}px)`;
  hoverRead.hidden = text === null;
  if (text !== null) {
    hoverRead.textContent = text;
    const w = hoverRead.offsetWidth || 240;
    hoverRead.style.transform = `translate(${Math.max(4, Math.min(window.innerWidth - w - 4, x + 14))}px, ${y + 12}px)`;
  }
}
let hoverQueued: { x: number; y: number } | null = null;
let dragging = false;
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') return;
  dragging = true;
  canvas.classList.add('grabbing');
  hoverHide();
});
window.addEventListener('pointerup', () => {
  dragging = false;
  canvas.classList.remove('grabbing');
});
canvas.addEventListener('pointerleave', () => {
  if (!dragging) hoverHide();
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || dragging || e.buttons !== 0) return;
  if (!hoverQueued) {
    requestAnimationFrame(() => {
      const q = hoverQueued;
      hoverQueued = null;
      if (!q || dragging) return;
      const t = pickTrajectory(q.x, q.y, 14);
      if (t === null || t < simulationStartOffset(store.get().plan.start)) {
        hoverHide();
        return;
      }
      canvas.classList.add('add-here');
      hoverShowAt(pickScreen.x, pickScreen.y, `${pointReadout(t)} · click: pick this point`);
    });
  }
  hoverQueued = { x: e.clientX, y: e.clientY };
});

// In-map maneuver gizmo on the selected node (gizmo.ts): axis handles change delta-v, the center grip the burn time.
const gizmo: ManeuverGizmo = new ManeuverGizmo({
  menu: (x, y) => mapMenu(x, y, false),
  node(i) {
    const plan = store.get().plan;
    const info = nodesOf(plan)[i];
    const x = info?.node;
    const over = !!store.get().nodeGround[i];
    return x ? { dv: editor.shownDv(i) ?? x.dv, t: x.t, inertial: !over && x.frame.kind === 'inertial', ground: over, groundSpeed: over ? groundSpeedText(ui.overGroundAfter(i)) : undefined, sliding: slidingText(i), precision: nodePrecision(plan, info).total } : null;
  },
  gesture(open) {
    // One drag, one undo step: seal before (never merge with an earlier edit) and after (nor with a later one).
    editor.sealHistory();
    editor.gesture(open);
    // While dragging, every replay runs to the end and is drawn (none is canceled for a newer edit), so the line follows the drag.
    replayClient.setLive(open);
    if (open) startGrab();
    else {
      endGrab();
      endSlide();
    }
    if (!open && dragPreview.burn !== null) {
      // The last edit's flight is drawn to its end first, so that the line goes over into the full replay's without a jump.
      const { newest, near, rest } = dragPreview;
      if (!dragPreview.used || errorCount(planErrors(store.get().plan)) > 0 || (newest?.done && newest.plan === store.get().plan && !near && !rest.length)) endDragPreview();
      else {
        settling = true;
        handleHeld = false;
        dragPreview.ended = !!newest?.done && newest.plan === store.get().plan;
        dragPreview.letGo = setTimeout(endDragPreview, PREVIEW_END_MS);
      }
    }
    hideTapPop();
  },
  pin(i) {
    // An axis drag changes only delta-v: the node stays at its drag-start place on the line (see rebuildMarkers).
    const g = i === null ? undefined : nodeGeom.get(i);
    pinnedNode = i !== null && g ? { i, pos: g.pos.slice(), axes: g.axes.slice() } : null;
    markersDirty = true;
  },
  setDv: (i, dv) => {
    // Node i flies burn i (nodesOf): its edits are previewed from that burn on.
    previewFrom(i);
    editor.setDv(i, [dv[0], dv[1], dv[2]], 'gizmo');
  },
  timeAt(x, y, drag) {
    const i = store.get().selectedNode;
    if (drag) return i === null ? null : slideTo(i, x, y, drag);
    const t = pickTrajectory(x, y, 80);
    return t === null || t < nowMet(store.get()) ? null : { t, at: null };
  },
  pathAt(t) {
    const i = store.get().selectedNode, p = i === null ? null : wayScreenAt(i, t, false);
    return p && { ...p, hidden: !wayScreenAt(i!, t, true) };
  },
  setTime(i, t) {
    previewFrom(i);
    editor.updateNode(i, { t }, 'gizmo');
    return store.get().selectedNode ?? i;
  },
  // The grip covers the node marker: its taps go to the map, sharing its double-tap tracking.
  tap: (x, y, type, at) => mapInput.tapAt(x, y, type, at),
  distance: () => camera.distance,
  wheel: (e) => mapInput.wheel(e),
});
hudRoot.append(virtual.root, virtual.bar, virtual.value, gizmo.root);

/** Fly on, or pause. Flying first brings the cursor back to now, and at an ignition it fires the burn. A finished flight is only looked through again. */
function togglePlay(): void {
  const s = store.get();
  if (flightOver(s, bestEstimate(s))) return toggleLook();
  fireNext = false;
  if (flying(s)) return store.set({ paused: true });
  if (errorCount(planErrors(s.plan)) > 0) return store.set({ notice: 'Fix the plan\'s errors (see Burns and Launch) before flying on.' });
  if (s.plan.model !== PHYSICS_MODEL || s.plan.data !== fingerprint) return store.set({ notice: versionNotice(s.plan, fingerprint, 'saved') });
  hideTapPop();
  const t = nowT(s);
  fireNext = atIgnition(s);
  store.set({ t, paused: false, clock: 'flight', lookHeld: null, loadingTarget: eph.covers(t) ? null : t });
}

/** Look through the flight, or pause that: the time cursor runs by itself (look-through.ts). Now, if it was running, stays where it is. */
function toggleLook(): void {
  const s = store.get();
  fireNext = false;
  if (lookingThrough(s)) return store.set(pauseLook(s));
  hideTapPop();
  store.set(startLook(s, timeline.flightSpan()));
}

/** Space: pause whichever clock runs, else play the one playKey says. */
function playOrPause(): void {
  const s = store.get(), does = playKey(s);
  if (does === 'look' || lookingThrough(s)) toggleLook();
  else togglePlay();
}

/** The player played on from an ignition: the burn fires as soon as the flight to it is known (flightSettled). */
let fireNext = false;

/** Whether the flight shown is the current plan's, whole: the clock waits for it (it may end early, or have a new error). */
function flightSettled(): boolean {
  const s = store.get();
  const r = bestEstimate(s);
  return !!r && r.plan === s.plan && r.preview === null && s.replayStatus === 'idle';
}

/** Tracking has found out more than the flight shown has in it (tracking.ts), or sees the craft fly on past where that one ends. */
function trackingBehind(): boolean {
  const s = store.get();
  const r = bestEstimate(s);
  if (!r?.tracking || r.plan !== s.plan || r.preview !== null) return false;
  const now = nowMet(s);
  return now > r.result.finalT - r.plan.epoch + 1e-3 || levelsAt(r.tracking, now).some((l, i) => l !== r.tracking!.base[i]);
}

/** The estimate is flown again at most this often (ms), and, up to the second time, not before the last one's band is drawn. */
const TRACK_EVERY_MS = 500;
const TRACK_BAND_MS = 1000;
let trackedAt = -Infinity;
/** Fly the flight shown again once tracking has found out more. The clock does not wait for it. */
function updateTracking(now: number): void {
  if (dragPreview.burn !== null || !replayClient.idle || !trackingBehind()) return;
  const age = now - trackedAt;
  if (age < TRACK_EVERY_MS || (age < TRACK_BAND_MS && !(band?.of === lastFullReplay && band?.done))) return;
  trackedAt = now;
  const s = store.get();
  replayClient.requestUpdate(s.plan, s.missionId, nowMet(s));
}

/** While a burn fires, its purple line is flown again at most this often (ms), and not for less than this share of the burn while playing. */
const CUT_EVERY_MS = 50;
const CUT_SHARE = 1e-3;
/** A burn that passes in less than this (s, at the warp it plays at) is drawn without the band. */
const CUT_BAND_S = 4;
let cutBanded = false;
let cutAt = -Infinity;
/** Keep the coast "if the engine shut down now" (cut.ts) with the clock: one request at a time, the last one drawn before the next. */
function updateCut(now: number): void {
  const s = store.get();
  const k = firingBurn(s);
  const r = bestEstimate(s);
  const runs = flying(s);
  if (k === null || !flightSettled() || !r || cutFailed === s.plan || !cutDrawn()) return;
  const b = s.plan.burns[k];
  const met = nowMet(s);
  let t = met;
  if (s.cut?.plan === s.plan && s.cut.k === k) {
    const off = Math.abs(met - s.cut.t);
    // Now stands still: exactly now, with its band.
    if (!runs ? off < 1e-3 && s.cut.banded : now - cutAt < CUT_EVERY_MS || off < CUT_SHARE * b.duration) return;
  }
  // By the time it is drawn, the clock is further on.
  if (runs) t = Math.min(b.start + b.duration, met + WARP_RATES[s.warpIndex] * (cutLag / 1000));
  const T = s.plan.epoch + met;
  const period = periodAt(T);
  const end = drawnEnd(viewSettings, T, period, s.plan.epoch + s.plan.duration).t;
  // Its band takes several flights more: a burn that is over in a moment does without, for a line that moves smoothly.
  const banded = !runs || b.duration / WARP_RATES[s.warpIndex] > CUT_BAND_S;
  if (!replayClient.requestCut(t, banded ? Math.max(end, T + LEG_REVS * (period || 0)) : null)) return;
  cutBanded = banded;
  cutAt = now;
}
/** Request to drawn, ms (running mean). */
let cutLag = 40;

/** Advance the clock by `dt` s of flight; the cursor goes with it. It stops at every ignition and at the flight's end. */
function advanceClock(dt: number): void {
  const s = store.get();
  if (!flightSettled()) return;
  if (fireNext) {
    fireNext = false;
    if (atIgnition(s)) return editor.ignite();
  }
  const a = advance(s, dt, bestEstimate(s));
  const t = s.plan.epoch + a.now;
  const ready = eph.covers(t);
  store.set({ now: a.now, ...(ready ? { t } : { loadingTarget: t }), ...(a.stop ? { paused: true } : {}) });
  if (a.stop) saveSoon();
}

/** Rewind the clock to mission time t; the cursor goes with it. */
function rewindTo(t: number): void {
  editor.rewind(t);
  saveNow();
}

function addNodeAt(t: number): void {
  editor.addNode(Math.round(t * 10) / 10, frameForNewNode(t));
}

const timeKeys = new TimeKeys(store, () => timeline.flightSpan());
window.addEventListener('keydown', (e) => {
  if (isTypingTarget(e.target)) return;
  if (document.querySelector('dialog[open]')) return; // whatever has the focus, the page is behind a modal
  const s = store.get();
  const i = s.selectedNode;
  const b = matchBinding(e, { node: i !== null, picked: !!tapPick });
  if (!b) return;
  if (e.repeat && b.hold === false) {
    e.preventDefault();
    return;
  }
  const level = stepLevel(e);
  const nudge: Partial<Record<string, [0 | 1 | 2, number]>> = { progradePlus: [0, 1], progradeMinus: [0, -1], normalPlus: [1, 1], normalMinus: [1, -1], radialPlus: [2, 1], radialMinus: [2, -1] };
  const nd = nudge[b.id];
  if (nd && i !== null) {
    e.preventDefault();
    editor.nudgeDv(i, nd[0], nd[1] * DV_LEVELS[level]);
    return;
  }
  switch (b.id) {
    case 'undo': e.preventDefault(); editor.undo(); return;
    case 'redo': e.preventDefault(); editor.redo(); return;
    case 'nodeEarlier': case 'nodeLater':
      e.preventDefault();
      if (i !== null) editor.nudgeTime(i, (b.id === 'nodeEarlier' ? -1 : 1) * T_LEVELS[level]);
      return;
    case 'deleteNode': e.preventDefault(); if (i !== null) editor.removeNode(i); return;
    case 'help': hud.showKeys(); return;
    case 'lockLabel': {
      const row = (e.target as HTMLElement).closest?.<HTMLElement>('[data-marker]')?.dataset.marker;
      const key = row ?? popKey ?? (s.selectedEvent !== null ? `ev:${s.selectedEvent}` : s.selectedCrossing && crossings.includes(s.selectedCrossing) ? `pn:${crossings.indexOf(s.selectedCrossing)}` : null);
      if (key) toggleLock(key);
      return;
    }
    case 'unlockAll': unlockAll(); return;
    case 'fullscreen': if (fullscreenBtn) { e.preventDefault(); void toggleFullscreen(); } return;
    case 'clearSelection':
      // One thing at a time: with nothing selected or popped up on the map, Escape closes the planner.
      if (tapPop.hidden && i === null && s.selectedSeparation === null && s.selectedEvent === null && s.selectedCrossing === null) planner.close();
      hideTapPop();
      store.set({ selectedNode: null, selectedSeparation: null, selectedEvent: null, selectedCrossing: null });
      return;
    case 'togglePlay': e.preventDefault(); playOrPause(); return;
    case 'toggleLook': e.preventDefault(); toggleLook(); return;
    case 'lookAtNow': e.preventDefault(); lookAt(nowT(s)); return;
    case 'warpSlower': hud.stepWarp(-1); return;
    case 'warpFaster': hud.stepWarp(1); return;
    case 'timeBack': e.preventDefault(); timeKeys.press(-1); return;
    case 'timeForward': e.preventDefault(); timeKeys.press(1); return;
    case 'addNode':
      if (tapPick) {
        const p = tapPick;
        hideTapPop();
        addNodeAt(p.t);
      } else nodesPanel.addAtCursor();
      return;
  }
});

// ---------------------------------------------------------------------------
// Paths

/** Body-centered inertial frames put the center body's north pole (at the plan epoch) up on screen. */
const framePole = (b: number, out: Float64Array): boolean => displayPole(b, store.get().plan.epoch, out);
/**
 * The place of one body, remembered for the times last asked for: the line, the crossings and the markers of a flight ask for its center at
 * the same samples, one after the other. (By time, in a table that later times write over.)
 */
const PLACES = 1 << 13;
const places = { t: new Float64Array(PLACES).fill(NaN), body: new Int32Array(PLACES), pv: new Float64Array(6 * PLACES), coverage: -1 };
const timeBits = new Float64Array(1), timeWords = new Uint32Array(timeBits.buffer);
function bodyAt(t: number, which: readonly number[], p: Float64Array, v: Float64Array): boolean {
  if (which.length !== 1) return eph.evaluateBodies(t, which, p, v);
  const x = places, b = which[0];
  if (x.coverage !== coverageVersion) {
    x.t.fill(NaN);
    x.coverage = coverageVersion;
  }
  timeBits[0] = t;
  const i = (Math.imul(timeWords[0] ^ timeWords[1], 0x9e3779b1) >>> 19), o = 6 * i;
  if (x.t[i] !== t || x.body[i] !== b) {
    if (!eph.evaluateBodies(t, which, p, v)) return false;
    x.t[i] = t;
    x.body[i] = b;
    for (let k = 0; k < 3; k++) { x.pv[o + k] = p[k]; x.pv[o + 3 + k] = v[k]; }
    return true;
  }
  for (let k = 0; k < 3; k++) { p[k] = x.pv[o + k]; v[k] = x.pv[o + 3 + k]; }
  return true;
}
const ctx: FrameContext = { count: n, gm: BODY_GM, evaluate: (t, p, v) => eph.evaluate(t, p, v), evaluateSome: bodyAt, orient: bodyOrientation, pole: framePole, sunward: sunwardAxes };

interface PathState {
  center: number; // time the window is centered on
  span: number;
  coverage: number; // coverageVersion when computed
  glow: boolean; // built with the traveling glow's phases
  clipped: boolean;
}
const pathState: (PathState | null)[] = new Array(n).fill(null);
let trajectoryDirty = false;
let trajectoryCoverage = -1;
let trajectoryClipped = false;
let trajectoryPathCache: (FramePath & Partial<SmoothPath>) | null = null;
/** Ephemeris that was missing where the line's bright stretches (drawTrajectory) and the events and markers (rebuildMarkers) needed it. */
let lineGaps = new EphemerisGaps(eph), markerGaps = new EphemerisGaps(eph);
/** What a path was made from: the flight (null: only part of one is left, see cutTrajectory) and its plan, the frame, the plan's epoch (the frames' poles) and the ephemeris there was. */
interface PathSource { trajectory: Trajectory | null; plan: MissionPlan; frame: FrameSpec; epoch: number; coverage: number }
/** What trajectoryPathCache was made from. */
let pathSource: PathSource | null = null;
/**
 * The trajectory's path being made over several frames: a parking orbit flown for years has millions of samples, and
 * all of them in one frame froze the page for seconds. The line before it stays drawn meanwhile.
 */
let pathJob: { job: SlicedJob<SmoothPath>; source: PathSource; t0: number } | null = null;
/**
 * Points added to the line between its samples (smooth-path.ts), at most: some 35 revolutions of a low orbit, around the time cursor
 * and now (more make every frame slower where the map is drawn without a graphics card). While a flight is dragged each one is drawn
 * whole within a frame: then at most SMOOTH_WORK_DRAG samples and points are worked out, besides what is as in the flight before.
 * SMOOTH_POINTS_CUT: of the coast while a burn fires, made again many times a second. And for the purple coast past the next burn.
 */
const SMOOTH_POINTS = 13_500;
const SMOOTH_WORK_DRAG = 1500;
const SMOOTH_POINTS_CUT = 4000;
const SMOOTH_POINTS_COAST = 8000;
/**
 * Points for the whole line besides, so that no revolution shows corners next to the smooth ones, for the flight and for the purple coast
 * (some 9 days of a low orbit). They are added over the frames after a line is first drawn, not while a flight is dragged. A flight that would
 * take more than this has none: a low orbit for more than some 3 months.
 */
const EVEN_POINTS = 40_000;
const EVEN_POINTS_COAST = 30_000;
const smoothDrag = (): boolean => !!grab || dragPreview.burn !== null;
const smoothOptions = () => ({ seeds: smoothSeeds(), budget: SMOOTH_POINTS, ...(smoothDrag() ? { work: SMOOTH_WORK_DRAG } : {}) });
const smoothSeeds = (): number[] => { const s = store.get(); return [...new Set([s.t, nowT(s)])]; };
/** The same line being made smooth elsewhere, as the cursor has moved (smoothAround): over several frames, at most once in SMOOTH_EVERY_MS. */
let smoothJob: { job: SlicedJob<SmoothPath>; path: SmoothPath | null } | null = null;
const SMOOTH_EVERY_MS = 250;
/** What a frame spends on it, ms (sliceMs): less than on a new line (SLICE_MS), as the cursor is on the move. Once made it is drawn in a frame of its own. */
const SMOOTH_SLICE_MS = 5;
let smoothedAt = -Infinity;
const lineSegments = new LineSegments(), coastSegments = new LineSegments();
/** The trajectory's glow by orbital period (craftGlow), as last worked out, and the purple coast past the next burn. */
let craftParts: GlowPart[] | null = null;
let coastDrawn: { bright: AnchoredSegment[]; faint: AnchoredSegment[]; end: number } = { bright: [], faint: [], end: -Infinity };
/**
 * Longest a frame spends on the path, and on the plane crossings after it, ms: the frame a new one is started in (most flights are
 * done in it, at once), and each one after.
 */
const FIRST_SLICE_MS = 40;
const SLICE_MS = 10;
/** The path or the crossings of the flight shown are not all on the map yet. */
/** A burn has been deleted: what the map still shows of a flight through it goes in the next frame, though the new line and nodes may take longer (#134). */
let burnGone = false;
/** Tests: keep the path, or the crossings, from being worked out, as if they took forever. */
let linesHeld: 'path' | 'nodes' | null = null;
/** The path, or the plane crossings on it, are being worked out. Its smooth part may still be (linesPending): that moves no crossing. */
const crossingsPending = (): boolean => trajectoryDirty || pathJob !== null || crossingsDirty || crossingWork !== null;
const linesPending = (): boolean => crossingsPending() || smoothJob !== null || smoothDue(store.get().frame) || coastDue(store.get().frame);
let markersDirty = true;

interface Marker {
  key: string;
  text: string;
  cls: string;
  pos: Float64Array;
  priority: number;
  color: string;
  title?: string;
  /** Absolute time of the marked point. */
  t: number;
}
let markers: Marker[] = [];
/** Ignition / cutoff marker pairs; drawn only when they are far enough apart on screen. */
let burnEnds: { node: string; start: Marker; end: Marker }[] = [];
const projA = { x: 0, y: 0 };
const projB = { x: 0, y: 0 };
let listed: ListedEvent[] = [];
/** The same, not thinned (events-view.ts LIST_MAX). */
let allListed: ListedEvent[] = [];

/** Time span drawn for body i's path in this frame (one orbit, or the period of the frame's own motion). */
const ROT_TMP = new Float64Array(9);
function pathSpan(i: number, frame: FrameSpec): number {
  // Turning with a surface, any longer span winds into a spiral: one rotation shows each body's daily circle.
  if (frame.kind === 'surface') return (2 * Math.PI) / Math.abs(bodyOrientation(frame.center, store.get().t, ROT_TMP));
  if (Number.isFinite(meta[i].period)) return meta[i].period * 1.02;
  const c = frameCenter(frame);
  // (The Sun, turning with it: its year, a moon's the planet's.)
  if (frame.kind === 'sunward') return (2 * Math.PI) / Math.abs(sunRate(frame.center)!);
  if (c !== null && Number.isFinite(meta[c].period)) return meta[c].period;
  return JULIAN_YEAR;
}

/** Orbit-line visibility per body: the View window's overrides over the auto rule (orbit-lines.ts). */
const PARENTS = meta.map((m) => m.parent);
function pathVisibility(frame: FrameSpec): boolean[] {
  const s = store.get();
  const def = missionById(s.missionId)?.def;
  const idx = (id: string) => bodyIndex(id);
  const named = def ? objectiveBodies(def.objectives).map(idx) : [];
  const approached = listed.filter((x) => !x.distant).map((x) => idx(x.ev.body));
  approached.push(idx(s.plan.start.kind === 'state' ? s.plan.start.center : 'earth'));
  const auto = autoPaths({ parents: PARENTS, center: frameCenter(frame), named, approached, focus: s.focus === SPACECRAFT ? null : s.focus, target: viewSettings.target ? idx(viewSettings.target) : null });
  viewOptions.setPathAuto(auto);
  return resolvePaths(BODIES.map((b) => b.id), viewSettings.pathModes, auto);
}

function updatePaths(t: number, frame: FrameSpec, budget: number): void {
  pathsPending = false;
  const c = frameCenter(frame);
  const visible = pathVisibility(frame);
  for (let i = 0; i < n; i++) {
    if (i === c || !visible[i]) {
      if (pathState[i]) {
        scene.setBodyPath(i, null);
        orbitGlow.set(i, null);
        pathState[i] = null;
      }
      continue;
    }
    const span = pathSpan(i, frame);
    const s = pathState[i];
    const stale = !s || s.glow !== glowOn || Math.abs(t - s.center) > span / 24 || (s.clipped && s.coverage !== coverageVersion);
    if (!stale) continue;
    if (budget <= 0) {
      pathsPending = true;
      return;
    }
    budget--;
    // Samples the ephemeris cannot evaluate yet are dropped; redrawn when coverage grows.
    // Centered on its parent, gaps are filled from a Kepler orbit so the ellipse stays closed: the ephemeris
    // covers only part of an outer planet's period, and a partial arc read as a broken orbit.
    const fill = frame.kind === 'inertial' && PARENTS[i] === c;
    const even = bodyPath(ctx, frame, i, t - span / 2, t + span / 2, PATH_SAMPLES, fill);
    // Refined run by run, so a coverage gap stays a gap (no chord across it).
    const p = refineRuns(ctx, frame, i, even, PATH_MAX_SAMPLES);
    const glow = glowOn ? bodyGlow(p, glowPeriod(i, c)) : null;
    orbitGlow.set(i, glow);
    scene.setBodyPath(i, anchorRuns(p, UNIT, glow?.data));
    // A filled or split path is redrawn from real samples as coverage grows, like a clipped one.
    pathState[i] = { center: t, span, glow: glowOn, coverage: coverageVersion, clipped: (even.runs?.length ?? 1) > 1 || even.times.length < PATH_SAMPLES + 1 || (even.filled ?? 0) > 0 };
  }
}

function invalidatePaths(): void {
  // Clear the drawn lines too: a path drawn in the old frame must not outlive a frame change
  // (the new center body is skipped by updatePaths, so its old line would otherwise stay; #4).
  for (let i = 0; i < n; i++) scene.setBodyPath(i, null);
  pathState.fill(null);
  trajectoryDirty = true;
}

// The glow traveling along the orbit lines (orbit-glow.ts): "Animate orbits" in the Settings window.
const orbitGlow = new OrbitGlow(scene.glow);
let glowOn = false;
function applyGlow(): void {
  const on = orbitsAnimated(viewSettings, reducedMotion.matches);
  settingsPanel.setAnimated(on);
  if (on === glowOn) return;
  glowOn = on;
  scene.setGlow(on);
  if (!on) {
    orbitGlow.clear();
    glowShown = false;
  }
  // The lines are rebuilt with or without their phases (updatePaths compares pathState.glow).
  trajectoryDirty = true;
  pathsPending = true;
  viewDirty = true;
  wake();
}
reducedMotion.addEventListener?.('change', applyGlow);

/** The true orbital period that sets the pace of body i's glow, in a frame centered on body c. */
function glowPeriod(i: number, c: number | null): number {
  // A body seen from its own satellite (the Earth from the Moon) circles once per the satellite's orbit.
  if (c !== null && c >= 0 && PARENTS[c] === i) return meta[c].period;
  return Number.isFinite(meta[i].period) ? meta[i].period : JULIAN_YEAR;
}

/** Vertices at which craftGlow looks at the orbit, spread over the drawn line (and the ones beside each burn's two ends). */
const GLOW_ORBIT_SAMPLES = 600;
/**
 * The glow of the trajectory as drawn, from the craft's osculating period about its dominant body along it. `before`: the glow of the line
 * drawn before, whose first `same` and last `rest` vertices these are too: they keep theirs, and only what is between is looked at.
 */
function craftGlow(path: FramePath, before?: { glow: LineGlow; same: number; rest: number } | null): LineGlow | null {
  const r = bestEstimate(store.get());
  const times = path.times;
  const end = drawn.faintRest ? Infinity : drawn.t;
  const rest = before && craftParts ? before.rest : 0, restAt = times.length - rest;
  const last = Math.min(times.length - 1, vertexAt(times, end) + 1, restAt);
  if (!r || last < 1) return null;
  const first = before && craftParts ? Math.max(0, Math.min(before.same, last) - 1) : 0;
  const at = new Set<number>();
  const looks = first > 0 ? GLOW_ORBIT_SAMPLES / 5 : GLOW_ORBIT_SAMPLES;
  for (let k = 0; k <= looks; k++) at.add(first + Math.round((k * (last - first)) / looks));
  r.plan.burns.forEach((b, i) => {
    const t0 = r.plan.epoch + b.start;
    for (const t of [t0, t0 + (r.result.burns[i]?.burnTime ?? b.duration)]) {
      const v = vertexAt(times, t);
      for (const x of [v, v + 1]) if (x >= first && x <= last) at.add(x);
    }
  });
  const ts = [...at].sort((a, b) => a - b).map((v) => times[v]);
  const orbits = ts.map(orbitAt);
  const parts = glowParts({ t: ts, period: orbits.map((x) => x.period), body: orbits.map((x) => x.body) }, end);
  const t = times[first], had = before?.glow.data;
  const head = first > 0 ? partsUntil(craftParts!, t) : [];
  craftParts = [...head, ...parts, ...(rest ? keepParts(craftParts!, times[restAt]) : [])];
  return trajectoryGlow(times, craftParts, first > 0 ? had!.subarray(0, 3 * first) : undefined, rest ? had!.subarray(had!.length - 3 * rest) : undefined);
}
/** Whether the last `rest` vertices can keep the glow they had: they start past a gap, where it may skip, and had it as far as the line is drawn now. */
function keepsGlow(path: FramePath, rest: number): boolean {
  const z = path.times.length - 1, end = drawn.faintRest ? Infinity : drawn.t;
  return !!craftParts?.length && !!path.gaps?.includes(z - rest) && craftParts[craftParts.length - 1].t1 >= Math.min(end, path.times[z]);
}

/** Vertex where the drawn line's blue starts: the ignition of the first burn ahead (the last vertex when none is). */
let burnVertex = 0;

/** The bright stretch [a, b] and the faint rest up to `end` of a path's vertices from a on, as line segments (each may be empty). */
function brightAndFaint(path: FramePath, a: number, b: number, end: number, bright: AnchoredSegment[], faint: AnchoredSegment[], glow?: Float32Array, segs = new LineSegments()): void {
  const cut = (i: number, j: number) => segs.of(path, i, j, UNIT, glow);
  const m = Math.max(a, Math.min(b, end));
  bright.push(...cut(a, m));
  faint.push(...cut(m, end));
}

/** Ignition and cutoff (absolute s) of each burn arc drawn, in order. */
let arcTimes: [number, number][] = [];
/** When each revolution of the flight ends (absolute s). */
let flownRevs: number[] = [];
/** Tests: how the path is split, and how bright its flown part away from the cursor and each burn arc are. */
let pathShown: { split: PathSplit; flown: number; arcs: number[] } | null = null;

/** Take the trajectory off the map. */
function clearTrajectory(): void {
  scene.setTrajectory(null);
  scene.setPlanned([], []);
  scene.setCoast([], []);
  orbitGlow.set(n, null);
  scene.setBurnArcs(null);
  trajectoryPathCache = null;
  smoothJob = null;
  pathSource = null;
  markers = [];
  apsides = [];
  apsisMarkers = [];
  lineGaps = new EphemerisGaps(eph);
  markerGaps = new EphemerisGaps(eph);
}

/** Rebuild the trajectory, burn arcs and markers in the current frame: at once, or (pathJob) over the next frames if that takes past `deadline`. */
function rebuildTrajectory(frame: FrameSpec, deadline: number): void {
  const r = bestEstimate(store.get());
  if (!r || !trajectory || trajectory.n < 2) {
    pathJob = null;
    trajectoryCoverage = coverageVersion;
    bandDirty = true;
    legBright.clear();
    clearTrajectory();
    crossingsDirty = true; // no flight, no nodes
    return;
  }
  smoothJob = null;
  const source: PathSource = { trajectory, plan: r.plan, frame, epoch: store.get().plan.epoch, coverage: coverageVersion };
  const same = (x: PathSource) => x.trajectory === source.trajectory && x.frame === frame && x.epoch === source.epoch;
  // Only how the line is drawn has changed: the path itself is there already, or on its way.
  if (trajectoryPathCache && pathSource && same(pathSource) && (!trajectoryClipped || pathSource.coverage === coverageVersion)) {
    pathJob = null;
    drawTrajectory(frame, trajectoryPathCache);
    rebuildMarkers(frame);
    return;
  }
  if (!pathJob || !same(pathJob.source)) {
    const pole = (b: number, out: Float64Array) => displayPole(b, source.epoch, out);
    pathJob = { job: smoothTrajectoryJob({ ...ctx, pole }, frame, trajectory, { ...smoothOptions(), before: lineBefore(source) }), source, t0: performance.now() };
  }
  if (stepTrajectory(deadline)) {
    rebuildMarkers(frame);
    return;
  }
  // A line drawn in another frame must not stay in this one (as in invalidatePaths), nor what a deleted burn led to.
  if (pathSource && pathSource.frame !== frame) clearShown();
  else if (burnGone) {
    cutTrajectory(frame, r.plan);
    rebuildMarkers(frame);
    return;
  }
  markersDirty = true; // next frame
}
/** Take the line and its band off the map while the new ones are being made. */
function clearShown(): void {
  clearTrajectory();
  scene.setBand(null);
  bandShown = null;
  if (cutShown(store.get())) cutDraw = null; // the purple line went too: drawCut draws it again
}
/** Of the line on the map, keep only the stretch that plan `next` flies too. */
function cutTrajectory(frame: FrameSpec, next: MissionPlan): void {
  const path = trajectoryPathCache;
  const source = pathSource;
  clearShown();
  const part = source && plansPart(source.plan, next);
  if (!path || !source || !part) return;
  const last = vertexAt(path.times, next.epoch + part.t);
  if (last < 1) return;
  pathSource = { ...source, trajectory: null, plan: next };
  drawTrajectory(frame, { points: path.points.subarray(0, 3 * last + 3), times: path.times.subarray(0, last + 1), gaps: path.gaps });
}

/** Work on the path until `deadline`, and draw it once it is done (true). */
function stepTrajectory(deadline: number): boolean {
  if (linesHeld === 'path') return false;
  const work = pathJob!;
  const path = work.job.step(deadline);
  if (!path) return false;
  pathJob = null;
  pathSource = work.source;
  trajectoryCoverage = work.source.coverage;
  trajectoryClipped = path.base.times.length < work.source.trajectory!.n;
  if (work.source.coverage !== coverageVersion) markersDirty = true;
  drawTrajectory(work.source.frame, path);
  return true;
}

/** The line and what it was made from, when it is that of the flight and frame shown, whole. */
function smoothable(frame: FrameSpec): { path: SmoothPath; source: PathSource; trajectory: Trajectory } | null {
  const path = trajectoryPathCache, source = pathSource;
  if (!path?.base || !source?.trajectory || source.trajectory !== trajectory || source.frame !== frame) return null;
  return { path: path as SmoothPath, source, trajectory: source.trajectory };
}
/** The line drawn, when the points of a new one that are at the same samples would be the same: made whole, in the same frame and by the same ephemeris. */
function lineBefore(next: PathSource): SmoothPath | null {
  const path = trajectoryPathCache, x = pathSource;
  return path?.base && x?.trajectory && x.frame === next.frame && x.epoch === next.epoch && x.coverage === next.coverage ? (path as SmoothPath) : null;
}
/** The purple coast past the next burn, as last made: a drag of that burn leaves it as it is. */
interface Coast { of: Float64Array; tr: Trajectory; frame: FrameSpec; epoch: number; tBurn: number; coverage: number; path: SmoothPath }
let coastPath: Coast | null = null;
/** The points for all of it (EVEN_POINTS_COAST) on their way. */
let coastJob: { of: Coast; job: SlicedJob<SmoothPath> } | null = null;
function coastLine(c: Float64Array, frame: FrameSpec, tBurn: number): SmoothPath | null {
  const { epoch } = store.get().plan;
  const x = coastPath, same = x && x.of === c && x.frame === frame && x.epoch === epoch && x.coverage === coverageVersion ? x : null;
  // (Smooth well past the burn still: a drag moves it by seconds.)
  if (same && !smoothStale(same.path, [tBurn], SMOOTH_POINTS_COAST, smoothDrag())) {
    same.tBurn = tBurn;
    return same.path;
  }
  const tr = same?.tr ?? flightLine(c);
  if (tr.n < 2) return null;
  const path = smoothTrajectoryJob(ctx, frame, tr, { seeds: [tBurn], budget: SMOOTH_POINTS_COAST, before: same?.path, ...(smoothDrag() ? { work: SMOOTH_WORK_DRAG } : {}) }, same?.path.base).step(Infinity)!;
  coastPath = { of: c, tr, frame, epoch, tBurn, coverage: coverageVersion, path };
  return path;
}
/** Cut the coast's line into its bright and its faint part. */
function splitCoast(p: SmoothPath, tBurn: number): void {
  const z = p.times.length - 1;
  const bright: AnchoredSegment[] = [], faint: AnchoredSegment[] = [];
  coastDrawn = { bright, faint, end: -Infinity };
  if (!(z > 0)) return;
  const span = drawnEnd(viewSettings, tBurn, periodAt(tBurn), p.times[z]);
  coastDrawn.end = span.t;
  const b = span.t >= p.times[z] ? z : vertexAt(p.times, span.t) + 1;
  // (The same line again, in a drag: all its segments are there.)
  coastSegments.begin(coastShown?.base === p.base, coastShown === p ? Infinity : 0);
  coastShown = p;
  brightAndFaint(p, vertexAt(p.times, tBurn + 1e-6), b, span.faintRest ? z : b, bright, faint, undefined, coastSegments);
}
/** The line coastSegments has the segments of. */
let coastShown: SmoothPath | null = null;
/**
 * Whether the coast on the map is to be made again: it lacks the points for all of it, or it was last drawn in a drag, with few points
 * after the burn (`short`). Nothing else draws it anew once the drag is over: the last flight may come while the grab still lasts.
 */
const coastDue = (frame: FrameSpec): boolean => coastDrawn.end > -Infinity && !!coastPath && coastPath.frame === frame && coastPath.of === store.get().ahead?.coast && !smoothDrag() && (!isEven(coastPath.path, EVEN_POINTS_COAST) || smoothStale(coastPath.path, [coastPath.tBurn], SMOOTH_POINTS_COAST));
/** Make the coast smooth, all of it, once that is due: a bit each frame. */
function evenCoast(frame: FrameSpec): void {
  if (!coastDue(frame) || linesHeld === 'path') {
    coastJob = null;
    return;
  }
  const of = coastPath!;
  if (coastJob?.of !== of) coastJob = { of, job: smoothTrajectoryJob(ctx, frame, of.tr, { seeds: [of.tBurn], budget: SMOOTH_POINTS_COAST, before: of.path, even: EVEN_POINTS_COAST }, of.path.base) };
  const path = coastJob.job.step(performance.now() + sliceMs(SMOOTH_SLICE_MS, metrics.frameIntervalMs));
  viewDirty = true;
  if (!path) return;
  coastJob = null;
  coastPath = { ...of, path };
  splitCoast(path, of.tBurn);
  scene.setCoast(coastDrawn.bright, coastDrawn.faint);
}
/** Whether the time cursor or now has left the stretch where the line is smooth, or the line lacks the points for all of it. */
function smoothDue(frame: FrameSpec): boolean {
  const at = smoothable(frame);
  return !!at && (smoothStale(at.path, smoothSeeds(), SMOOTH_POINTS, smoothDrag()) || (!smoothDrag() && !isEven(at.path, EVEN_POINTS)));
}

/** Once that is due (smoothDue), make the line smooth there: a bit each frame, the line as it is staying up meanwhile. */
function smoothAround(frame: FrameSpec, now: number): void {
  const at = smoothable(frame), r = bestEstimate(store.get());
  if (!r || !at || linesHeld === 'path') return;
  const { path, source } = at;
  if (!smoothJob) {
    if (!smoothDue(frame)) return;
    if (now - smoothedAt < SMOOTH_EVERY_MS) {
      viewDirty = true;
      return;
    }
    const pole = (b: number, out: Float64Array) => displayPole(b, source.epoch, out);
    smoothJob = { job: smoothTrajectoryJob({ ...ctx, pole }, frame, at.trajectory, { ...smoothOptions(), ...(smoothDrag() ? {} : { even: EVEN_POINTS }), before: lineBefore({ ...source, coverage: coverageVersion }) }, path.base), path: null };
  }
  const next = smoothJob.path;
  if (!next) {
    smoothJob.path = smoothJob.job.step(performance.now() + sliceMs(SMOOTH_SLICE_MS, metrics.frameIntervalMs));
    return;
  }
  smoothJob = null;
  smoothedAt = now;
  drawTrajectory(frame, next, true);
}

/** The line last drawn, for the vertices the next one has in common with it. */
let lineShown: { path: SmoothPath; frame: FrameSpec; coverage: number; glow: LineGlow | null } | null = null;
/** Draw the trajectory along its path, with its burn arcs. `again`: the same one, smooth elsewhere (smoothAround). */
function drawTrajectory(frame: FrameSpec, path: FramePath & Partial<SmoothPath>, again = false): void {
  const s = store.get();
  const r = bestEstimate(s);
  if (!r || !trajectory) return;
  if (!again) {
    bandDirty = true;
    legBright.clear();
  }
  const was = lineShown;
  // The vertices that are the last line's too (before a dragged burn, say, and at the end what is not flown anew yet) are left as they are.
  const like = !again && was && was.frame === frame && was.coverage === trajectoryCoverage && path.from ? was.path : null;
  const head = like ? sharedSamples(like.from.tr, path.from!.tr).head : 0;
  let same = head > 0 ? sameVertices(like!, path as SmoothPath, head) : 0;
  let rest = like ? sameEnd(like, path, same) : 0;
  // (The same line again, whole.)
  if (like && same + rest === path.times.length && like.times.length === path.times.length) [same, rest] = [same + rest, 0];
  trajectoryPathCache = path;
  if (!again) updateDrawn();
  if (glowOn !== !!was?.glow) same = rest = 0;
  if (glowOn && !keepsGlow(path, rest)) rest = 0;
  const glow = !glowOn ? null : again && craftParts ? trajectoryGlow(path.times, craftParts) : craftGlow(path, same > 1 || rest ? { glow: was!.glow!, same, rest } : null);
  if (glowOn && !glow) same = rest = 0;
  lineSegments.begin(again, same - 1, rest);
  lineShown = path.from ? { path: path as SmoothPath, frame, coverage: trajectoryCoverage, glow } : null;
  orbitGlow.set(n, glow);
  // Green and purple up to the first burn ahead (split at the cursor each frame); blue from its ignition on.
  // While a burn fires, what is ahead starts with the rest of it: blue from now (setTrajectoryFiring up to its cutoff), and
  // purple is the coast if it shut down now, drawn on its own as the clock runs (drawCut).
  const firing = cutShown(s);
  const k = firing?.k ?? s.ahead?.k ?? Infinity;
  const { burns: flownBurns, finalT } = drawnOf(r);
  const cutoffOf = (i: number) => r.plan.epoch + r.plan.burns[i].start + (flownBurns[i]?.burnTime ?? r.plan.burns[i].duration);
  // How much is bright goes by the orbital period after each burn (from the start without one).
  lineGaps = new EphemerisGaps(eph);
  lineGaps.look(trajectory.data[0]);
  r.plan.burns.forEach((_, i) => lineGaps.look(cutoffOf(i)));
  const tBurn = firing ? cutoffOf(firing.k) : k < r.plan.burns.length ? r.plan.epoch + r.plan.burns[k].start : Infinity;
  burnVertex = splitFlight(path.times, -Infinity, tBurn).burn;
  scene.setTrajectory(lineSegments.of(path, 0, burnVertex, UNIT, glow?.data));
  // Past `fresh` the line is still the flight before the edit: dimmed (what is faint anyway stays so). It starts a vertex on, as it need not meet the new one.
  const from = r.kept?.from ?? Infinity, apart = from < Infinity && from >= tBurn;
  const fresh = apart ? vertexAt(path.times, from) : Infinity;
  const planned: AnchoredSegment[] = [], plannedFaint: AnchoredSegment[] = [], plannedOld: AnchoredSegment[] = [];
  if (!again) coastDrawn = { bright: [], faint: [], end: -Infinity };
  if (Number.isFinite(tBurn)) {
    const legs = legsFrom(r.plan, k, finalT);
    legs.forEach((leg, i) => {
      const lastLeg = i === legs.length - 1;
      const cutoff = cutoffOf(leg.burn);
      const end = viewSettings.brightAll && !lastLeg ? leg.t1 : lastLeg ? Math.min(leg.t1, drawn.t) : brightEnd(leg, cutoff, periodAt(Math.min(cutoff, leg.t1)));
      legBright.set(leg.burn, end);
      const a = vertexAt(path.times, (leg.burn === firing?.k ? cutoff : leg.t0) + 1e-6);
      const z = lastLeg ? path.times.length - 1 : vertexAt(path.times, leg.t1 + 1e-6);
      const b = end >= leg.t1 ? z : vertexAt(path.times, end) + 1;
      const e = lastLeg && !drawn.faintRest ? Math.min(z, b) : z;
      brightAndFaint(path, a, b, Math.min(e, fresh), planned, plannedFaint, glow?.data, lineSegments);
      if (fresh < e) brightAndFaint(path, Math.max(a, fresh + 1), b, e, plannedOld, plannedFaint, glow?.data, lineSegments);
    });
    const c = firing || again ? null : s.ahead?.coast;
    const p = c && trajectory.data[(trajectory.n - 1) * SAMPLE_STRIDE] > tBurn ? coastLine(c, frame, tBurn) : null;
    if (p) splitCoast(p, tBurn);
  }
  // The band around the purple line: as far as that is drawn bright, and at least the next revolutions from now.
  const tNow = nowT(s);
  const reach = Number.isFinite(tBurn) ? Math.max(tBurn, coastDrawn.end) : drawn.t;
  if (again) { /* as it was */ }
  else if (firing) legBright.delete(COAST_LEG); // drawn by drawCut, over its whole stretch
  else legBright.set(COAST_LEG, Math.max(reach, tNow + LEG_REVS * (periodAt(tNow) || 0)));
  scene.setPlanned(planned, plannedFaint, plannedOld);
  scene.setTrajectoryFiring(!!firing);
  if (!again) {
    if (!firing) scene.setCoast(coastDrawn.bright, coastDrawn.faint);
    else cutDraw = null; // in this frame, at once
  }
  // Dimmed while a newer edit is waiting, except during a gizmo drag: there every edit is newer than the line, which keeps up.
  scene.setTrajectoryDim((r.plan !== s.plan && dragPreview.burn === null) || (from < Infinity && !apart));
  // Burn arcs: the drawn path from each burn's ignition to its actual cutoff, and nothing of the coast around it.
  const arcs: (AnchoredSegment & { hex: number; bound: Bound; arc: number })[] = [];
  arcTimes = [];
  // (Those flown by now: a burn that is dragged is ahead.)
  if (!handleHeld || !flownRevs.length) flownRevs = revolutionTimes(r.result.events);
  const burnNodes = nodesOf(r.plan);
  flownBurns.forEach((b, i) => {
    if (!(b.burnTime > 0)) return;
    const ta = r.plan.epoch + r.plan.burns[i].start;
    const parts = pathArcs(path, ta, ta + b.burnTime);
    if (!parts.length) return;
    const hex = burnStyle(r.plan, burnNodes[i]?.stage).hex;
    for (const arc of parts) {
      const bound = boundOf(arc);
      arcs.push(...anchorSegments(arc, UNIT).map((x) => ({ ...x, hex, bound, arc: arcTimes.length })));
    }
    arcTimes.push([ta, ta + b.burnTime]);
  });
  scene.setBurnArcs(arcs);
  if (!again) crossingsDirty = true;
}

/** Longest a frame spends on a band being refined, ms. */
const BAND_FRAME_MS = 4;
/** `coast`: the lines of the band around the purple coast, in its color; `lines`: the planned path's. */
type BandMeshes = { lines: AnchoredSegment[]; coastLines: AnchoredSegment[]; fills: (ConeMesh & { hex: number })[] };
let bandWork: { key: string; legs: readonly BandLeg[]; gaps: EphemerisGaps; steps: Generator<void, BandMeshes> } | null = null;
/** The band's lines and fills in this frame, a path at a time. `gaps`: told of the ephemeris they need. */
function* bandMeshes(legs: readonly BandLeg[], center: Float64Array, frame: FrameSpec, rings = legRings(legs.length, CONE_FILL_RINGS), gaps?: EphemerisGaps): Generator<void, BandMeshes> {
  const lines: AnchoredSegment[] = [], coastLines: AnchoredSegment[] = [];
  const fills: BandMeshes['fills'] = [];
  const pathOf = (x: Float64Array, leg: BandLeg) => {
    const tr = flightLine(cutSamples(x, leg.t0, legBright.get(leg.burn) ?? leg.t1, Infinity, 1));
    if (gaps) for (let i = 0; i < tr.n; i++) gaps.look(tr.data[i * SAMPLE_STRIDE]);
    const p = tr.n >= 2 ? trajectoryPath(ctx, frame, tr) : null;
    return p && p.times.length >= 2 ? p : null;
  };
  for (const leg of legs) {
    const rails: FramePath[] = [];
    for (const x of leg.rails) {
      const p = pathOf(x, leg);
      if (p) rails.push(p);
      yield;
    }
    if (rails.length < 2) continue;
    for (const p of rails) (leg.burn === COAST_LEG ? coastLines : lines).push(...anchorSegments(p.points, UNIT));
    const hex = leg.burn === COAST_LEG ? MAP.coast : MAP.band;
    const mid = pathOf(leg.center ?? center, leg);
    yield;
    fills.push(...coneFill(rails, UNIT, { center: mid, rings, box: leg.box && rails.length === 8 }).map((m) => ({ ...m, hex })));
    yield;
  }
  return { lines, coastLines, fills };
}

/** Draw the error band around the planned path over each leg's bright stretch (rebuildTrajectory), when it or the path changed. */
function updateBand(frame: FrameSpec): void {
  if (!bandDirty) return;
  bandDirty = false;
  const r = bestEstimate(store.get());
  const set = band;
  if (!r || !set || set.plan !== r.plan || r.preview !== null || !set.legs.length || dragPreview.burn !== null) {
    scene.setBand(null);
    bandShown = null;
    return;
  }
  // While a burn fires, the band around where the whole of it leads is the planned path's, up to the next burn (purple has its own, drawCut).
  const firing = cutShown(store.get());
  const next = firing ? r.plan.burns[firing.k + 1]?.start : undefined;
  const legs = firing ? set.legs.map((l) => (l.burn === COAST_LEG ? { ...l, burn: firing.k, t1: Math.min(l.t1, next === undefined ? Infinity : r.plan.epoch + next) } : l)) : set.legs;
  const key = JSON.stringify([frame, legs.map((l) => [l.burn, legBright.get(l.burn) ?? null]), trajectoryClipped ? coverageVersion : 0]);
  if (set.drawn?.key !== key || set.drawn.legs !== set.legs) {
    if (bandWork?.key !== key || bandWork.legs !== set.legs) {
      const gaps = new EphemerisGaps(eph);
      bandWork = { key, legs: set.legs, gaps, steps: bandMeshes(legs, r.samples, frame, undefined, gaps) };
    }
    // A band that tracking refines is worked out over a few frames, the one before staying up meanwhile: at once it
    // would cost a frame or two each time. Any other (a new plan or view) is drawn right away.
    const until = bandShown?.plan === set.plan && bandShown.view === JSON.stringify(frame) && !store.get().paused ? performance.now() + BAND_FRAME_MS : Infinity;
    let step = bandWork.steps.next();
    while (!step.done && performance.now() < until) step = bandWork.steps.next();
    if (!step.done) {
      bandDirty = viewDirty = true;
      return;
    }
    set.drawn = { key, legs: set.legs, gaps: bandWork.gaps, ...step.value };
    bandWork = null;
  }
  scene.setBand(set.drawn.lines, set.drawn.coastLines, set.drawn.fills);
  bandShown = { k: set.k, legs: set.legs, plan: set.plan, view: JSON.stringify(frame) };
}

/**
 * Slices of its band's fill: fewer than the standing band's, as it is made again many times a second, but enough per
 * revolution that coneFill's match (32 slices ahead) can't reach the next loop and fill the orbit's inside.
 */
const cutFillRings = (leg: BandLeg): number => {
  const revs = (leg.t1 - leg.t0) / periodAt(leg.t0);
  return Math.max(60, Math.min(CONE_FILL_RINGS, Number.isFinite(revs) ? Math.ceil(60 * revs) : CONE_FILL_RINGS));
};
type CutMeshes = BandMeshes & { coast: AnchoredSegment[]; faint: AnchoredSegment[] };
/** The purple line while a burn fires, as drawn: the cut it is of and the view it was drawn for. */
let cutDraw: { cut: AppState['cut']; view: string } | null = null;
let cutWork: { cut: AppState['cut']; view: string; steps: Generator<void, CutMeshes> } | null = null;
/** The newest one is on the map (or none is wanted). */
const cutDrawn = (): boolean => { const c = cutShown(store.get()); return !c || cutDraw?.cut === c; };

function* cutMeshes(cut: NonNullable<AppState['cut']>, frame: FrameSpec): Generator<void, CutMeshes> {
  const coast: AnchoredSegment[] = [], faint: AnchoredSegment[] = [];
  const tr = flightLine(cut.coast);
  const p = tr.n >= 2 ? smoothPath(ctx, frame, tr, { seeds: [cut.plan.epoch + cut.t], budget: SMOOTH_POINTS_CUT }) : null;
  yield;
  const z = p ? p.times.length - 1 : 0;
  if (p && z > 0) {
    // The orbit it is on: the best estimate's, then.
    const T = cut.plan.epoch + cut.t;
    const span = drawnEnd(viewSettings, T, periodAt(T), p.times[z]);
    const b = span.t >= p.times[z] ? z : vertexAt(p.times, span.t) + 1;
    brightAndFaint(p, 0, b, span.faintRest ? z : b, coast, faint);
  }
  yield;
  const band = cut.band ? yield* bandMeshes([cut.band], cut.band.center!, frame, cutFillRings(cut.band)) : { lines: [], coastLines: [], fills: [] };
  return { coast, faint, ...band };
}

/**
 * Draw the coast "if the engine shut down now" (cut.ts) and its band, together, when a new one has come: over a few frames while
 * it plays, the one before staying up meanwhile; at once when there is none yet or the view changed.
 */
function drawCut(frame: FrameSpec): void {
  const s = store.get();
  const cut = cutShown(s);
  if (!cut) {
    if (cutDraw) scene.setCutBand([], []);
    cutDraw = cutWork = null;
    return;
  }
  const view = JSON.stringify([frame, viewSettings.span, viewSettings.spanDays]);
  if (cutDraw?.cut === cut && cutDraw.view === view) return;
  if (cutWork?.cut !== cut || cutWork.view !== view) cutWork = { cut, view, steps: cutMeshes(cut, frame) };
  const until = cutDraw?.view === view && !s.paused ? performance.now() + BAND_FRAME_MS : Infinity;
  let step = cutWork.steps.next();
  while (!step.done && performance.now() < until) step = cutWork.steps.next();
  if (!step.done) {
    viewDirty = true;
    return;
  }
  cutWork = null;
  cutDraw = { cut, view };
  scene.setCoast(step.value.coast, step.value.faint);
  scene.setCutBand(step.value.coastLines, step.value.fills);
  if (cut.asked) cutLag += 0.2 * (Math.min(500, performance.now() - cutAt) - cutLag);
}

/** Stage style of the stage that flies a burn (`stage`: its index from nodesOf; the spacecraft if unknown). */
function burnStyle(plan: MissionPlan, stage: number | undefined) {
  const rows = stageRows(plan);
  const k = stage ?? rows.length - 1;
  const row = rows[k];
  return stageStyle(k, !row || row.isSpacecraft, row?.tag);
}

/** Drawn span after the last burn (display only: the replay and its digest are untouched). */
let drawn = { t: Infinity, faintRest: false };
function updateDrawn(): void {
  viewDirty = true;
  const r = bestEstimate(store.get());
  if (!r || !trajectory || trajectory.n < 2) {
    drawn = { t: Infinity, faintRest: false };
    return;
  }
  const t0 = trajectory.data[0];
  const end = trajectory.data[(trajectory.n - 1) * SAMPLE_STRIDE];
  let last = t0;
  r.plan.burns.forEach((b, i) => {
    last = Math.max(last, r.plan.epoch + b.start + (drawnOf(r).burns[i]?.burnTime ?? b.duration));
  });
  const period = periodAt(Math.min(end, last));
  drawn = drawnEnd(viewSettings, last, period, end);
  viewOptions.setOrbitContext(period);
}
/** Orbital period about the dominant body at absolute time t; NaN if unbound. */
function periodAt(t: number): number {
  return orbitAt(t).period;
}
/** The dominant body (index) at t, and the period about it (NaN when unbound or not known): asks for all the bodies once. */
function orbitAt(t: number): { body: number; period: number } {
  const r = bestEstimate(store.get());
  const body = r ? bodyIndex(dominantBody(t - r.plan.epoch)) : -1;
  const bp = new Float64Array(3), bv = new Float64Array(3), st = tmpState;
  if (body < 0 || !trajectory || !stateAt(trajectory, t, st) || !eph.evaluateBodies(t, [body], bp, bv)) return { body, period: NaN };
  const d = Math.hypot(st[0] - bp[0], st[1] - bp[1], st[2] - bp[2]);
  const v2 = (st[3] - bv[0]) ** 2 + (st[4] - bv[1]) ** 2 + (st[5] - bv[2]) ** 2;
  const mu = BODIES[body].gm;
  const inv = 2 / d - v2 / mu;
  return { body, period: inv > 0 ? 2 * Math.PI * Math.sqrt((1 / inv) ** 3 / mu) : NaN };
}

// ---------------------------------------------------------------------------
// Ascending / descending nodes relative to the chosen reference plane

let crossings: PlaneCrossing[] = [];
let crossingPos: (Float64Array | null)[] = [];
let crossingCenter = -1;
let crossingLabel = '';
/** The target whose plane they are against (null: the View window's plane), and the ephemeris missing for a part of the flight. */
let crossingTarget: string | null = null;
let crossingGaps = new EphemerisGaps(eph);
/** Plane normal (ICRF) for the target-plane option at t, or null. */
let crossingsDirty = true;
const ROT_N = new Float64Array(9);
function planeNormalAt(center: number, plane: string, t: number, bp: Float64Array, bv: Float64Array, out: number[]): boolean {
  if (plane === 'ecliptic') {
    out[0] = ECLIPTIC_POLE[0]; out[1] = ECLIPTIC_POLE[1]; out[2] = ECLIPTIC_POLE[2];
    return true;
  }
  if (plane === 'equator') {
    if (!Number.isFinite(bodyOrientation(center, t, ROT_N))) return false;
    out[0] = ROT_N[2]; out[1] = ROT_N[5]; out[2] = ROT_N[8];
    return true;
  }
  const k = bodyIndex(plane);
  if (k < 0 || k === center) return false;
  const rx = bp[3 * k] - bp[3 * center], ry = bp[3 * k + 1] - bp[3 * center + 1], rz = bp[3 * k + 2] - bp[3 * center + 2];
  const vx = bv[3 * k] - bv[3 * center], vy = bv[3 * k + 1] - bv[3 * center + 1], vz = bv[3 * k + 2] - bv[3 * center + 2];
  const hx = ry * vz - rz * vy, hy = rz * vx - rx * vz, hz = rx * vy - ry * vx;
  const h = Math.hypot(hx, hy, hz);
  if (!(h > 0)) return false;
  out[0] = hx / h; out[1] = hy / h; out[2] = hz / h;
  return true;
}
/** The node reference body: the frame's center body, else the flight's home body. */
function nodeCenter(): number {
  const c = frameCenter(store.get().frame);
  return c ?? home;
}
/** The target's orbital plane and the body it goes round; null: no target, or one that orbits nothing. */
function targetPlane(): { target: TrackedTarget; center: number } | null {
  const t = currentTarget(), c = t?.center;
  return t && c ? { target: t, center: bodyIndex(c.id) } : null;
}
/** Unit normal of the target's orbit at t; bp, bv: the bodies' states then. A craft's own way gives its plane. */
function targetNormalAt(aim: { target: TrackedTarget; center: number }, t: number, bp: Float64Array, bv: Float64Array, out: number[]): boolean {
  if (aim.target.body !== null) return planeNormalAt(aim.center, aim.target.id, t, bp, bv, out);
  const x = aim.target.states(t, (tt, which, p, v) => eph.evaluateBodies(tt, which, p, v));
  const n = x?.center && orbitNormal(x.it.map((y, k) => y - x.center![k]));
  if (n) for (let k = 0; k < 3; k++) out[k] = n[k];
  return !!n;
}
/** The crossings being worked out over several frames (as pathJob); the ones before stay up meanwhile. */
let crossingWork: { job: SlicedJob<PlacedCrossings>; done: (x: PlacedCrossings) => void } | null = null;
/** The crossings last worked out whole, and of what: `key` is the plane, the frame's poles and the ephemeris there was. */
let crossingsHad: { tr: Trajectory; frame: FrameSpec; key: string; found: PlacedCrossings; gaps: EphemerisGaps } | null = null;
/** The frame crossingPos is in. */
let crossingFrame: FrameSpec | null = null;
/** The plan whose flight's they are. */
let crossingPlan: MissionPlan | null = null;
function clearCrossings(): void {
  crossings = [];
  crossingPos = [];
  crossingTarget = null;
  crossingGaps = new EphemerisGaps(eph);
  locksDirty = true;
}
/** Of the crossings on the map, keep only those that the plan now shown flies through too (a burn was deleted). */
function cutCrossings(): void {
  const next = bestEstimate(store.get())?.plan;
  const part = next && crossingPlan && plansPart(crossingPlan, next);
  if (!next || !part) return clearCrossings();
  const n = crossings.filter((c) => c.t <= next.epoch + part.t).length;
  crossings = crossings.slice(0, n);
  crossingPos = crossingPos.slice(0, n);
  crossingPlan = next;
  locksDirty = true;
}
/** Work on the crossings until `deadline`; the new ones replace the old once all are there. */
function stepCrossings(deadline: number): void {
  if (linesHeld === 'nodes') return;
  const x = crossingWork!.job.step(deadline);
  if (!x) return;
  const { done } = crossingWork!;
  crossingWork = null;
  done(x);
}
function computeCrossings(deadline: number): void {
  crossingsDirty = false;
  crossingsWait = 0;
  crossingWork = null;
  const r = bestEstimate(store.get());
  // Against the target's plane, about the body it orbits; without a target (or for the Sun, which has no plane) as the View window says.
  const aim = targetPlane();
  const center = aim ? aim.center : nodeCenter();
  crossingCenter = center;
  const plane = aim ? aim.target.id : viewSettings.nodePlane;
  const target = plane === 'equator' || plane === 'ecliptic' ? -1 : bodyIndex(plane);
  const label = plane === 'ecliptic' ? 'the ecliptic' : plane === 'equator' || target === center ? `${BODIES[center].name}'s equator` : `${BODIES[target]?.name ?? (aim ? withThe(aim.target.name) : plane)}'s orbital plane`;
  const usePlane = target === center ? 'equator' : plane;
  if (!r || !trajectory || !(aim || viewSettings.showNodes || locks.some((l) => l.lock.kind === 'asc' || l.lock.kind === 'desc'))) {
    crossingLabel = label;
    clearCrossings();
    return;
  }
  const tr = trajectory;
  const R = soi.get(BODIES[center].id) ?? Infinity;
  const bp = new Float64Array(3 * n);
  const bv = new Float64Array(3 * n);
  // Only the bodies the plane needs, put where evaluate would.
  const need = target >= 0 && target !== center ? [center, target] : [center];
  // The target's plane says something only of an orbit about its center: not within the sphere of another body going round that.
  const others = aim ? BODIES.flatMap((b, i) => { const r = soi.get(b.id); return PARENTS[i] === center && r !== undefined ? [{ i, r }] : []; }) : [];
  for (const x of others) if (!need.includes(x.i)) need.push(x.i);
  const frame = store.get().frame;
  const key = JSON.stringify([center, usePlane, aim && aim.target.key, store.get().plan.epoch, coverageVersion]);
  const had = crossingsHad?.key === key && crossingsHad.frame === frame ? crossingsHad : null;
  const gaps = had ? had.gaps : new EphemerisGaps(eph);
  const np = new Float64Array(3 * need.length), nv = new Float64Array(3 * need.length);
  const d = tr.data;
  const sampleAt = (i: number) => {
    const o = i * SAMPLE_STRIDE;
    const t = d[o];
    if (!bodyAt(t, need, np, nv)) { gaps.look(t); return null; }
    for (let j = 0; j < need.length; j++) for (let k = 0; k < 3; k++) { bp[3 * need[j] + k] = np[3 * j + k]; bv[3 * need[j] + k] = nv[3 * j + k]; }
    const rel = [d[o + 1] - bp[3 * center], d[o + 2] - bp[3 * center + 1], d[o + 3] - bp[3 * center + 2], d[o + 4] - bv[3 * center], d[o + 5] - bv[3 * center + 1], d[o + 6] - bv[3 * center + 2]];
    if (others.some((x) => Math.hypot(d[o + 1] - bp[3 * x.i], d[o + 2] - bp[3 * x.i + 1], d[o + 3] - bp[3 * x.i + 2]) < x.r)) return null;
    const nrm = [0, 0, 0];
    if (Math.hypot(rel[0], rel[1], rel[2]) > R || !(aim ? targetNormalAt(aim, t, bp, bv, nrm) : planeNormalAt(center, usePlane, t, bp, bv, nrm))) return null;
    return { t, s: rel, n: nrm };
  };
  // Positions in the current frame (on the drawn path).
  const scratch = { pos: new Float64Array(3 * n), vel: new Float64Array(3 * n), fs: newFrameState() };
  const st = new Float64Array(6);
  const place = (c: PlaneCrossing) => {
    if (!stateAt(tr, c.t, st)) return null;
    const f = frameAt(ctx, frame, c.t, scratch);
    if (!f) return null;
    const q = new Float64Array(3);
    toFrame(f, st, 0, q, 0);
    return q;
  };
  const done = (x: PlacedCrossings) => {
    crossingsHad = { tr, frame, key, found: x, gaps };
    crossings = x.crossings;
    crossingPos = x.pos;
    crossingFrame = frame;
    crossingPlan = r.plan;
    crossingLabel = label;
    crossingTarget = aim && aim.target.key;
    crossingGaps = gaps;
    locksDirty = true;
    keepCrossing(r, `${BODIES[center].id} ${usePlane}`);
    nodeSummaryCenter = BODIES[center].name;
    listCrossings();
    targetKnown();
  };
  crossingWork = { job: crossingsJob(tr.n, sampleAt, place, had && { found: had.found, same: sharedSamples(had.tr, tr), n: had.tr.n }, (i) => i > 0 && seamBetween(tr.seams, d[(i - 1) * SAMPLE_STRIDE], d[i * SAMPLE_STRIDE])), done };
  stepCrossings(deadline);
  // The ones before are of another plane, or placed in another frame: not to be left up.
  if (crossingWork && (crossingFrame !== frame || crossingLabel !== label)) clearCrossings();
}
/** The crossings the selected one was last found among. */
let crossingsSeen: FlightCrossings | null = null;
/** New crossings have come: find the selected one among them, or let go of it when the flight has it no more (not while a drag or missing ephemeris may bring it back). */
function keepCrossing(r: ReplayView, plane: string): void {
  const now: FlightCrossings = { list: crossings, epoch: r.plan.epoch, burns: burnSpans(r), plane };
  const c = store.get().selectedCrossing;
  const at = c && crossingsSeen ? followCrossing(c, crossingsSeen, now, freshTo(r)) : 'none';
  if (c && typeof at === 'string' && crossingsSeen?.plane === plane && (r.preview !== null || crossingGaps.any)) return;
  crossingsSeen = now;
  if (c) store.set({ selectedCrossing: typeof at === 'string' ? null : at });
}
let nodeSummaryCenter = '';
/** The crossings numbers are read from: none of the flight before an edit. */
const readCrossings = (): PlaneCrossing[] => (bestEstimate(store.get())?.kept ? crossings.filter((c) => !keptAt(c.t)) : crossings);
/** The crossings in the Events tab and the View window. */
function listCrossings(): void {
  if (viewSettings.showNodes) eventsPanel.setCrossings(readCrossings(), store.get().plan.epoch, crossingLabel);
  nodeSummary();
}
/** The node-crossing summary in the View window: its "next" crossing follows the time cursor. */
function nodeSummary(): void {
  const s = store.get(), crossings = readCrossings();
  const nx = crossings.findIndex((c) => c.t >= s.t);
  viewOptions.setNodeSummary(crossings.length ? `${crossings.length} crossings of ${crossingLabel}${nx >= 0 ? `; next ${crossings[nx].ascending ? 'AN' : 'DN'} at ${fmtTime(crossings[nx].t - s.plan.epoch, 0)}, ${crossings[nx].inclinationDeg.toFixed(2)}°` : ''}.` : `No crossings of ${crossingLabel}${nodeSummaryCenter ? ` while near ${nodeSummaryCenter}` : ''}.`);
}
store.subscribe((s, p) => { if (s.t !== p.t && crossings.length) nodeSummary(); });
store.subscribe((s, p) => {
  if (s.frame !== p.frame) crossingsDirty = true;
});
const fmtIn = (dt: number) => {
  const a = Math.abs(dt);
  const h = Math.floor(a / 3600), m = Math.floor((a % 3600) / 60), sec = Math.floor(a % 60);
  return h > 48 ? `${(a / 86400).toFixed(1)} d` : h > 0 ? `${h} h ${String(m).padStart(2, '0')} m` : `${m} m ${String(sec).padStart(2, '0')} s`;
};

/** Per node of the replayed plan: its position and burn axes (rows, unit) in frame coordinates, for the gizmo. */
const nodeGeom = new Map<number, { pos: Float64Array; axes: Float64Array }>();
/**
 * The node whose delta-v the gizmo is dragging, held where it was when the drag began. Its time does not change,
 * and the path up to its burn does not depend on its delta-v, so that is its place on the trajectory; read from
 * each (changing) replay instead, it would move with the burn while the replays lag the drag.
 */
let pinnedNode: { i: number; pos: Float64Array; axes: Float64Array } | null = null;
/** Whether two plans have the same nodes at the same times (a delta-v edit; a node's time is start + duration / 2, so allow rounding; `but`: whatever the time of this one): node markers of one fit the other. */
function sameNodeTimes(a: MissionPlan, b: MissionPlan, but = -1): boolean {
  if (a === b) return true;
  const na = nodesOf(a), nb = nodesOf(b);
  return na.length === nb.length && na.every((x, i) => (i === but || Math.abs(x.node.t - nb[i].node.t) < 1e-3) && x.stage === nb[i].stage);
}
const gzAxes: ScreenAxis[] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
const gzP = new Float64Array(3);
const gzA = { x: 0, y: 0 };
const gzB = { x: 0, y: 0 };
/** The selected node's burn axes as the camera sees them now (screen direction from projecting a short step along each, depth from the view rotation), or null. */
function projectedAxes(i: number): ScreenAxis[] | null {
  const g = nodeGeom.get(i);
  if (!g || !scene.project(g.pos, 0, camera.position, gzA)) return null;
  const c = camera.position;
  const step = 1e-3 * Math.hypot(g.pos[0] - c[0], g.pos[1] - c[1], g.pos[2] - c[2]);
  for (let k = 0; k < 3; k++) {
    const v = gzAxes[k];
    scene.viewDir(g.axes, 3 * k, v);
    for (let j = 0; j < 3; j++) gzP[j] = g.pos[j] + step * g.axes[3 * k + j];
    if (scene.project(gzP, 0, camera.position, gzB)) {
      // Perspective-correct screen direction; its length is irrelevant (layoutHandles normalizes it), but keep the end-on case near zero.
      const dx = gzB.x - gzA.x, dy = gzB.y - gzA.y;
      const l = Math.hypot(dx, dy);
      const flat = Math.hypot(v.x, v.y);
      if (l > 0) {
        v.x = (dx / l) * flat;
        v.y = (dy / l) * flat;
      }
    }
  }
  return gzAxes;
}

// What a gizmo drag changes (drag-change.ts): the heights of the orbit after the burn as they were at the grab, and a faint line of that orbit.
/** How long both stay after the release, ms. */
const GRAB_LINGER_MS = 1000;
interface Grab {
  plan: MissionPlan;
  held: boolean;
  timer: ReturnType<typeof setTimeout> | 0;
  /** The flight it was read from (null: at the next frame), and its line; `span`: the stretch the faint line shows (absolute s). */
  of: ReplayView | null;
  trajectory: Trajectory | null;
  span: [number, number] | null;
  /** The frame the faint line is drawn in; null: not yet. */
  frame: FrameSpec | null;
  /** Of the first apoapsis and periapsis after the burn, by kind, and of the locked ones, by lock. */
  heights: Map<string, ApsisHeight>;
  locks: Map<number, ApsisHeight>;
}
let grab: Grab | null = null;
/** The orbit after the edited burn now goes below the surface, or into the atmosphere: where the flight ends, and how low it was heading. */
let lostPe: { x: ListedEvent; height: ApsisHeight; text: string } | null = null;
function startGrab(): void {
  clearGrab();
  grab = { plan: store.get().plan, held: true, timer: 0, of: null, trajectory: null, span: null, frame: null, heights: new Map(), locks: new Map() };
}
function endGrab(): void {
  if (!grab?.held) return;
  if (grab.plan === store.get().plan) return clearGrab();
  grab.held = false;
  grab.timer = setTimeout(clearGrab, GRAB_LINGER_MS);
}
function clearGrab(): void {
  if (grab?.timer) clearTimeout(grab.timer);
  grab = lostPe = null;
  choice = null;
  scene.setGhost([]);
  locksDirty = viewDirty = true;
}
store.subscribe((s, p) => { if (grab && !grab.held && (s.plan !== p.plan || s.selectedNode !== p.selectedNode)) clearGrab(); });
/** Whether to read the values at the grab from flight r: the one shown then, and again once the grabbed plan's own is there (an edit just before the grab). */
const takesGrab = (r: ReplayView): boolean => !!grab && r !== grab.of && (!grab.of || r.plan === grab.plan);
/** From the selected burn's ignition: one revolution of the orbit after it, or all there is up to the next burn. */
function burnOrbit(r: ReplayView): [number, number] | null {
  const i = store.get().selectedNode, b = i === null ? undefined : r.plan.burns[i];
  if (i === null || !b) return null;
  const cutoff = r.plan.epoch + b.start + (r.result.burns[i]?.burnTime || b.duration), next = r.plan.burns[i + 1];
  const period = periodAt(cutoff);
  return [r.plan.epoch + b.start, Math.min(next ? r.plan.epoch + next.start : Infinity, cutoff + (period > 0 ? period : Infinity))];
}
/** The flight as planned: its line, and its passes' marks. */
function plannedMarks(c: FrameContext, frame: FrameSpec, s: AppState): LabelItem[] {
  const pairs = pairsShown();
  profileMap.update(c, frame, viewSettings.showProfile ? s.planned : null, pairs, coverageVersion, bodyIndex);
  const ship = plannedShip(s);
  const now = nowT(s), shown = passShown(s);
  /** The pass whose ring the planned ship is on: one mark for the two, and the ring says it. */
  let ringed = -1;
  const rings: LabelItem[] = profileMap.marks.flatMap(({ i, at, now: on }) => {
    const p = pairs[i];
    // Once flown a pass is only a comparison: shown while it is the one picked.
    if (!p || (p.planned.t <= now && s.selectedPass !== i)) return [];
    const seen = scene.project(at, 0, camera.position, proj), x = proj.x, y = proj.y;
    // Seen from far off the two passes are one point: the expected one's mark says how far off it is.
    const apart = on && scene.project(on, 0, camera.position, projA) ? Math.hypot(projA.x - x, projA.y - y) : Infinity;
    if (apart < 9) return [];
    // Named: the next pass or the one picked, and those of the body looked at. (A tour of moons has some fifty.)
    const near = i === shown || s.focus === bodyIndex(p.planned.body);
    const here = !!ship?.off && ship.pass === i && ship.on && atPass(p, s.t) && Math.hypot(ship.x - x, ship.y - y) < 9;
    if (here) ringed = i;
    return [{ key: `pp:${i}`, text: here ? shipAtPassLabel(p.planned, ship.offNamed!) : near ? plannedLabel(p.planned) : '', color: PROFILE_CSS, priority: here ? SHIP_PRIORITY : i === shown ? 640 : 25, x, y, marker: true, offset: 0, onScreen: seen, className: `marker planned-pass${here ? ' here' : ''}`, title: `${explainPass(p)} Click for the numbers.`, occluded: seen && behindBody(at, 0), t: p.planned.t, alone: here }];
  });
  if (ship && ringed < 0) rings.push({ key: 'pship', text: shipLabel(ship.off), color: PROFILE_CSS, priority: SHIP_PRIORITY, x: ship.x, y: ship.y, marker: true, offset: 0, onScreen: ship.on, className: `marker planned-ship${shipShown.kept ? ' old' : ''}`, title: EXPLAIN_SHIP, occluded: ship.on && behindBody(profileMap.ship.at, 0), alone: true });
  return rings;
}
/** Of the planned ship's name: before the events', after the body looked at. */
const SHIP_PRIORITY = 950;
/** Whether the planned ship is there at the cursor, and the ship to hold it against; set before every render (placePlannedShip). */
const shipShown = { planned: false, craft: false, kept: false };
function placePlannedShip(s: AppState, craft: boolean, kept: boolean): void {
  shipShown.planned = viewSettings.showProfile && profileMap.shipAt(s.planned, s.t, fs);
  shipShown.craft = craft;
  shipShown.kept = kept;
  profileMap.lineTo(shipShown.planned && craft ? scFrame : null);
}
/** The planned ship on the screen, and how far the ship is from it, in words; null when it is not to be shown: none, or on the ship itself. */
function plannedShip(s: AppState): { x: number; y: number; on: boolean; pass: number | null; off: string | null; offNamed: string | null } | null {
  if (!shipShown.planned) return null;
  const q = profileMap.ship, on = scene.project(q.at, 0, camera.position, proj), x = proj.x, y = proj.y;
  if (!shipShown.craft) return { x, y, on, pass: null, off: null, offNamed: null };
  if (scene.project(scFrame, 0, camera.position, projA) && Math.hypot(projA.x - x, projA.y - y) < 9) return null;
  // (The ship of the flight before an edit, until the new one is flown this far, with that one's passes.)
  const pairs = shipShown.kept ? passPairs(s) : livePairs(s), pass = passAround(pairs, s.t), pair = pass === null ? null : pairs[pass];
  const b = pair ? 3 * bodyIndex(pair.planned.body) : -1;
  const to = [0, 1, 2].map((k) => q.state[k] - scState[k]), v = [0, 1, 2].map((k) => scState[3 + k] - (pair ? vel[b + k] : 0));
  return { x, y, on, pass, off: shipOff(to, v, pair), offNamed: shipOff(to, v, pair, true) };
}
const shadows = new BodyShadows();
let expected: { r: ReplayView; passes: Pass[] } | null = null;
/** The passes of the flight shown; of the one before an edit until the new one is flown. */
function passesNow(r: ReplayView): Pass[] {
  if (!expected || (expected.r !== r && !r.kept)) expected = { r, passes: passesOf(r.result.events) };
  return expected.passes;
}
/** The passes whose body gets its shadows: the next or the one picked, the one the cursor is at, and those of the body looked at. */
function shadowPasses(s: AppState): ShadowPass[] {
  const r = bestEstimate(s), now = nowT(s);
  if (!r) return [];
  if (viewSettings.showProfile && s.planned) {
    const pairs = r.kept ? passPairs(s) : livePairs(s), shown = passShown(s), around = passAround(pairs, s.t);
    return uncrowded(pairs.flatMap((p, i) => {
      const body = bodyIndex(p.planned.body), named = i === shown || i === around;
      if ((!named && s.focus !== body) || (p.planned.t <= now && s.selectedPass !== i)) return [];
      return [{ pair: i, body, now: p.now?.t ?? null, planned: p.planned.t, late: passLate(p), named }];
    }));
  }
  const passes = passesNow(r), next = passes.findIndex((p) => p.t > now), picked = s.selectedEvent === null ? undefined : r.result.events[s.selectedEvent]?.t;
  return uncrowded(passes.flatMap((p, i) => {
    const body = bodyIndex(p.body), named = i === next || p.t === picked;
    return (!named && s.focus !== body) || (p.t <= now && p.t !== picked) ? [] : [{ pair: null, body, now: p.t, planned: null, late: null, named }];
  }));
}
/** Where the passed bodies are at the passes, on the map of what they go around. `rings`: the planned passes' marks, which name the planned place already. */
function shadowMarks(c: FrameContext, frame: FrameSpec, s: AppState, rings: readonly LabelItem[]): LabelItem[] {
  const out: LabelItem[] = [];
  shadows.update(c, frame, shadowPasses(s), PARENTS, coverageVersion).forEach((q, k) => {
    const name = BODIES[q.body].name;
    const outline = (at: Float64Array | null): (Outline & { on: boolean; at: Float64Array }) | null => {
      if (!at) return null;
      const on = scene.project(at, 0, camera.position, proj);
      return { x: proj.x, y: proj.y, on, at, d: Math.max(LEAST_PX, 2 * scene.pixelRadius(BODIES[q.body].radius, Math.hypot(at[0] - camera.position[0], at[1] - camera.position[1], at[2] - camera.position[2]))) };
    };
    const a = outline(q.nowAt), b = outline(q.plannedAt), one = !!a && !!b && a.on && b.on && oneMark(a, b);
    const put = (o: NonNullable<typeof a>, kind: 'now' | 'planned' | 'both') => {
      const said = kind === 'planned' && rings.some((x) => x.text && Math.hypot(x.x - o.x, x.y - o.y) < 20);
      out.push({ key: `bs:${kind}:${k}`, text: said ? '' : shadowName(kind === 'planned' ? kind : 'now', name, q.late), color: kind === 'planned' ? PROFILE_CSS : meta[q.body].color, priority: q.named ? (kind === 'planned' ? 630 : 900) : 24, x: o.x, y: o.y, marker: true, offset: o.d / 2, size: o.d, alone: true, onScreen: o.on, className: `marker body-shadow ${kind === 'now' ? 'expected' : kind}`, title: explainShadow(kind, name, q.late), occluded: o.on && behindBody(o.at, 0, q.body) });
    };
    if (a) put(a, one ? 'both' : 'now');
    if (b && !one) put(b, 'planned');
  });
  return out;
}
/** Draw the faint line, once per grab and frame of reference. */
function drawGhost(frame: FrameSpec): void {
  if (!grab?.trajectory || !grab.span || grab.frame === frame) return;
  grab.frame = frame;
  const path = grab.trajectory === trajectory && trajectoryPathCache ? trajectoryPathCache : trajectoryPath(ctx, frame, grab.trajectory);
  const a = vertexAt(path.times, grab.span[0] + 1e-6), z = Math.min(path.times.length - 1, vertexAt(path.times, grab.span[1]) + 1);
  scene.setGhost(z > a ? anchorSegments(path.points.subarray(3 * a, 3 * z + 3), UNIT) : []);
}
/** The end of the flight on the orbit after the selected burn (before the next one), when that is an impact or an atmosphere entry. */
function lostAfterBurn(r: ReplayView): typeof lostPe {
  const i = store.get().selectedNode, b = i === null ? undefined : r.plan.burns[i];
  if (i === null || !b) return null;
  const from = b.start + b.duration, to = r.plan.burns[i + 1]?.start ?? Infinity;
  const x = allListed.find((e) => e.failure && e.ev.t - r.plan.epoch >= from && e.ev.t - r.plan.epoch < to);
  if (!x) return null;
  const at = BODIES[bodyIndex(x.ev.body)];
  return { x, height: { body: x.ev.body, altitude: periapsisRadius(x.ev.rel, at.gm) - at.refRadius }, text: '' };
}

// Locked labels (locks.ts, lock-labels.ts).
/** `text` is `bare`, what a drag has changed, and `which`. `height`: an apsis's; `lost`: it stands for the periapsis the flight no longer gets to. */
interface LockRun { id: number; lock: Lock; bare: string; which: string; height: ApsisHeight | null; lost: boolean; text: string; title: string; color: string; pos: Float64Array | null; key: string | null; none: boolean; old: boolean }
interface MapPoint extends LockPoint { key: string; text: string; altitude?: number; title: string; color: string }
let lockIds = 0;
const lockRun = (lock: Lock): LockRun => ({ id: ++lockIds, lock, bare: '', which: '', height: null, lost: false, text: '', title: '', color: MAP.event, pos: null, key: null, none: false, old: false });
let locks: LockRun[] = loadLocks(store.get().missionId).map(lockRun);
let locksDirty = true;
/** The points and burns they were last found among; null: not yet for this plan (a mission was opened, or the page). */
let lockSeen: { points: readonly MapPoint[]; burns: readonly Span[] } | null = null;
/** The marker the popup is about. */
let popKey: string | null = null;
const lockLabels = new LockLabels(overlay, canvas, {
  pick: (id) => {
    const l = locks.find((x) => x.id === id);
    if (!l || !l.key) return;
    const t = store.get().plan.epoch + l.lock.t;
    store.set({ t, paused: true, loadingTarget: t, ...pickOf(l.key) });
    showTapPop(null, l.lock.x + 40, l.lock.y, l.title, lockButtons(l.key));
  },
  unlock: (id) => setLocks(locks.filter((x) => x.id !== id)),
  moved: (id, x, y) => {
    const l = locks.find((q) => q.id === id);
    if (!l) return;
    const a = lockArea();
    // (Not beyond the edge, or it would have to be dragged back by as much before it moves again.)
    l.lock = { ...l.lock, x: Math.max(a.x, Math.min(a.x + a.w - 20, x)), y: Math.max(a.y, Math.min(a.y + a.h - 10, y)) };
    setLocks(locks);
  },
});
let lockAreaNow: Rect | null = null;
layout.onChange(() => { lockAreaNow = null; viewDirty = true; });
layout.onCover(() => { viewDirty = true; });
window.addEventListener('resize', () => { lockAreaNow = null; viewDirty = true; });
/** The part of the map between the bars. */
function lockArea(): Rect {
  if (!lockAreaNow) {
    const f = layout.freeRect();
    lockAreaNow = { x: f.left + 6, y: f.top + 6, w: window.innerWidth - f.left - f.right - 12, h: window.innerHeight - f.top - f.bottom - 12 };
  }
  return lockAreaNow;
}
function setLocks(next: LockRun[]): void {
  const nodes = (l: LockRun[]) => l.some((x) => x.lock.kind === 'asc' || x.lock.kind === 'desc');
  if (!viewSettings.showNodes && nodes(next) !== nodes(locks)) crossingsDirty = true;
  locks = next;
  locksDirty = viewDirty = true;
  saveLocks(store.get().missionId, locks.map((x) => x.lock));
}
const unlockAll = () => { hideTapPop(); setLocks([]); };
store.subscribe((s, p) => {
  if (s.missionId === p.missionId) return;
  locks = loadLocks(s.missionId).map(lockRun);
  lockSeen = null;
  locksDirty = viewDirty = true;
});

/** Every point a label can be locked to on the flight shown, by time, and the flight's burns. */
function lockPoints(r: NonNullable<AppState['replay']>): { points: MapPoint[]; burns: Span[] } {
  const e = r.plan.epoch;
  const spread = store.get().spread;
  const points: MapPoint[] = allListed.map((x) => ({
    kind: x.role === 'closest' ? 'closest' : x.ev.kind, body: x.ev.body, t: x.ev.t - e, key: `ev:${x.index}`, altitude: isApsis(x) ? x.ev.altitude : undefined,
    text: `${eventMarker(x, bodyName)}${r.preview === null && !(grab && isApsis(x)) && (x.role === 'closest' || x.ev.kind === 'periapsis') ? spreadText(spreadOf(spread, x.ev), x.ev.altitude) : ''}`,
    title: eventExplain(x, bodyName), color: x.failure ? MAP.failure : x.role === 'closest' ? MAP.closest : MAP.event,
  }));
  crossings.forEach((c, k) => points.push({
    kind: c.ascending ? 'asc' : 'desc', body: '', t: c.t - e, key: `pn:${k}`, text: `${c.ascending ? 'AN' : 'DN'} ${c.inclinationDeg.toFixed(2)}°`,
    title: `${c.ascending ? 'Ascending' : 'Descending'} node: crosses ${crossingLabel} at ${c.inclinationDeg.toFixed(2)}° relative inclination.`, color: MAP.planeNode,
  }));
  return { points: points.sort((a, b) => a.t - b.t), burns: burnSpans(r) };
}
const NO_POINT: Record<Lock['kind'], string> = { periapsis: 'Periapsis', apoapsis: 'Apoapsis', closest: 'Closest approach', asc: 'AN', desc: 'DN', impact: 'Impact', 'atmosphere-entry': 'Atmosphere entry', 'atmosphere-exit': 'Atmosphere exit', enter: 'Enters SOI', exit: 'Leaves SOI' };

/** Put a locked label's text together: during a drag an apsis after the edited burn says what has changed. */
function lockChange(l: LockRun, r: ReplayView): void {
  const on = grab && l.height && l.lock.leg > (store.get().selectedNode ?? Infinity);
  if (on && takesGrab(r)) grab!.locks.set(l.id, l.height!);
  l.text = `${on ? withChange(l.bare, l.height!, grab!.locks.get(l.id)) : l.bare}${l.which}`;
}

/** Up to where the flight shown is the edited one, mission time: a preview that has flown the whole flight is current to its end. */
const freshTo = (r: ReplayView): number => (r.preview === null || dragPreview.reached === Infinity ? Infinity : r.preview);
const burnSpans = (r: ReplayView): Span[] => r.plan.burns.map((b) => ({ start: b.start, end: b.start + b.duration }));

/** Find each lock's point on the flight now shown. */
function resolveLocks(frame: FrameSpec): void {
  const s = store.get();
  const r = bestEstimate(s);
  if (!r || !trajectory) return;
  // A lock on a node waits for the new flight's nodes.
  if (crossingsPending() && locks.some((l) => l.lock.kind === 'asc' || l.lock.kind === 'desc')) return;
  if (!lockSeen && r.plan !== s.plan) return; // still the flight of the mission before
  locksDirty = false;
  if (!locks.length) {
    lockSeen = null;
    return;
  }
  const now = lockPoints(r);
  const seen = lockSeen;
  if (seen && seen.burns.length !== now.burns.length) for (const l of locks) l.lock = afterEdit(l.lock, seen.points, seen.burns, now.burns);
  lockSeen = now;
  const fresh = freshTo(r);
  const place = placer(frame);
  for (const l of locks) {
    const f = follow(l.lock, now.points, now.burns, fresh);
    l.old = f === 'pending';
    if (f === 'pending' && l.text) {
      // Not flown that far yet: where it last was, on the line still drawn there.
      l.pos = place(r.plan.epoch + l.lock.t) ?? l.pos;
      lockChange(l, r);
      continue;
    }
    const which = whichOne(l.lock, now.points, now.burns, (i) => burnLabel(s.nodeNames, i));
    l.none = typeof f === 'string';
    l.height = null;
    l.which = which && ` · ${which}`;
    // A drag has put the periapsis below the surface: the flight ends before it, but the label goes on saying how low it is.
    const gone = l.none && grab && l.lock.kind === 'periapsis' && l.lock.order === 0 && l.lock.leg === (s.selectedNode ?? NaN) + 1 ? lostAfterBurn(r) : null;
    l.lost = !!gone && gone.x.ev.body === l.lock.body;
    if (gone && l.lost) {
      l.none = false;
      l.bare = lostPeriapsis(gone.height);
      l.height = gone.height;
      l.title = eventExplain(gone.x, bodyName);
      l.color = MAP.failure;
      l.key = null;
      l.pos = place(gone.x.ev.t);
      lockChange(l, r);
      continue;
    }
    if (typeof f === 'string') {
      l.text = `${NO_POINT[l.lock.kind]}${l.lock.body ? ` ${bodyName(l.lock.body)}` : ''}${which ? ` ${which}` : ''}: none on this path`;
      l.title = 'The orbit has no such point now. The label comes back to it when it has one again.';
      l.pos = l.key = null;
      continue;
    }
    l.bare = f.at.text;
    if (f.at.altitude !== undefined) l.height = { body: f.at.body, altitude: f.at.altitude };
    lockChange(l, r);
    l.title = f.at.title;
    l.color = f.at.color;
    l.key = f.at.key;
    l.lock = { ...l.lock, t: f.at.t };
    l.pos = place(r.plan.epoch + f.at.t);
  }
  if (r.preview === null) saveLocks(s.missionId, locks.map((x) => x.lock));
}

const lockP = { x: 0, y: 0 };
const lockDir = { x: 0, y: 0, z: 0 };
/** Draw the locked labels, every rendered frame. */
function drawLocks(frame: FrameSpec): void {
  if (locksDirty) resolveLocks(frame);
  const c = camera.position;
  lockLabels.update(locks.filter((l) => l.text).map((l) => {
    const v = { id: l.id, text: l.text, title: l.title, color: l.color, x: l.lock.x, y: l.lock.y, none: l.none || !l.pos, old: l.old, hidden: false, point: null as { x: number; y: number } | null };
    if (!l.pos) return v;
    if (scene.project(l.pos, 0, c, lockP)) return { ...v, point: { ...lockP }, hidden: behindBody(l.pos, 0) };
    scene.viewDir([l.pos[0] - c[0], l.pos[1] - c[1], l.pos[2] - c[2]], 0, lockDir);
    return { ...v, dir: { x: lockDir.x, y: lockDir.y }, hidden: behindBody(l.pos, 0) };
  }), lockArea(), coveredBoxes());
}

/** What a marker is, for a lock; null for the kinds that have none (burns, sites, bodies). */
function lockable(key: string): Pick<Lock, 'kind' | 'body' | 'leg' | 'order' | 't'> | null {
  const r = bestEstimate(store.get());
  if (!r || !/^(ev|pn):/.test(key)) return null;
  const now = lockPoints(r);
  const p = now.points.find((x) => x.key === key);
  return p ? identify(now.points, now.burns, p) : null;
}
/** The gizmo's boxes on the map (canvas px). */
function gizmoBoxes(): Rect[] {
  const bs = gizmo.boxes();
  if (!bs.length) return bs;
  const rc = canvas.getBoundingClientRect();
  return bs.map((b) => ({ ...b, x: b.x - rc.left, y: b.y - rc.top }));
}
/** What the windows and bars cover, in the canvas's coordinates. */
function coveredBoxes(): Rect[] {
  const rc = canvas.getBoundingClientRect();
  return layout.covered().map((b) => ({ ...b, x: b.x - rc.left, y: b.y - rc.top }));
}
const lockedAs = (key: string) => locks.find((l) => l.key === key && !l.none);
/** Right click on a marker: lock its label, or unlock it. On a cluster led by something else: fan it out, as a click does. On a body: make it the target, or clear it. */
function menuAt(key: string): void {
  if (/^(ev|pn):/.test(key)) toggleLock(key);
  else if (key === VIRTUAL) virtualMenu();
  else if (kindOfLabel(key) === 'body') bodyMenu(Number(key));
  else if ((lastLayout.find((p) => p.key === key)?.clusterSize ?? 0) > 0) {
    labels.expanded = key;
  }
}
/** A body's popup: set it as the target, or clear it. */
function bodyMenu(i: number): void {
  const d = bodyDisc(i);
  if (!d) return;
  const { id, name } = BODIES[i], on = viewSettings.target === id;
  const b = button(on ? 'Clear target' : 'Set as target', () => {
    hideTapPop();
    setTarget(on ? '' : id);
  }, 'tp-target', { title: on ? '' : `Compare your orbit with ${name}'s: the Target window has the numbers` });
  popKey = null;
  showTapPop(null, d.x, d.y - (d.r < 200 ? d.r : 0), undefined, [b], name); // (above its disc, unless that fills the map)
}
/** The virtual craft's popup: shape its orbit, or let go of it as the target. */
function virtualMenu(): void {
  const c = virtual.craft();
  if (!c) return;
  const rc = canvas.getBoundingClientRect();
  const act = (text: string, f: () => void) => button(text, () => { hideTapPop(); f(); }, 'tp-target');
  popKey = null;
  showTapPop(null, c.x + rc.left, c.y + rc.top, undefined, [act(c.kind === 'carrier' ? 'Shape the ships\' orbit' : 'Shape its orbit', () => virtual.edit(true)), act('Clear target', () => setTarget(''))], c.kind === 'carrier' ? 'Phasing orbit' : c.slot ? `Slot ${c.slot}` : 'Virtual craft');
}
function toggleLock(key: string): void {
  hideTapPop();
  const on = lockedAs(key);
  if (on) return setLocks(locks.filter((l) => l !== on));
  const what = lockable(key);
  if (!what || locks.some((l) => sameLock(l.lock, what))) return;
  // Where its name is now, or beside its marker; clear of the other locked ones.
  const rc = canvas.getBoundingClientRect();
  const t = overlay.querySelector(`.label[data-key="${CSS.escape(key)}"] .text`)?.getBoundingClientRect();
  const it = lastItems.find((x) => x.key === key);
  const at = t && t.width > 0 ? { x: t.left - 20, y: t.top - 3 } : it ? { x: it.x + rc.left + 14, y: it.y + rc.top - 28 } : { x: lockArea().x + 20, y: lockArea().y + 20 };
  // (Room for the text it will have; not over its own marker, so the arrow shows.)
  const own: Rect[] = it ? [{ x: it.x + rc.left - 12, y: it.y + rc.top - 12, w: 24, h: 24 }] : [];
  // Nor under the gizmo's handles, which stay on top.
  const handles = [...gizmo.root.querySelectorAll('.gz-handle, .gz-grip')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => ({ x: b.left + 6, y: b.top + 6, w: b.width - 12, h: b.height - 12 }));
  const box = clearOf({ ...at, w: Math.max(230, (t?.width ?? 0) + 120), h: 24 }, [...lockLabels.boxes(), ...own, ...handles], lockArea());
  setLocks([...locks, lockRun({ ...what, x: box.x, y: box.y })]);
}
/** The popup's lock buttons for a marker. */
function lockButtons(key: string): HTMLElement[] {
  popKey = key;
  const b = button(lockedAs(key) ? 'Unlock label' : 'Lock label', () => toggleLock(key), 'tp-lock', { title: 'A locked label stays where it is on the screen and points at the spot (right-click a marker, or L)' });
  const all = button('Unlock all', unlockAll, 'tp-unlock-all');
  return [el('div', { className: 'tp-locks' }, b, ...(locks.length ? [all] : []))];
}

/** Where the path as drawn in a frame is at a time (each point in the frame at its own time). */
function placer(frame: FrameSpec): (t: number) => Float64Array | null {
  const scratch = { pos: new Float64Array(3 * n), vel: new Float64Array(3 * n), fs: newFrameState() };
  const st = new Float64Array(6);
  return (t) => {
    if (!trajectory || !stateAt(trajectory, t, st)) return null;
    const f = frameAt(ctx, frame, t, scratch);
    if (!f) return null;
    const q = new Float64Array(3);
    toFrame(f, st, 0, q, 0);
    return q;
  };
}

/** During a drag the line beyond the preview's end is an edit old, and so is what lies on it. */
function old(t: number): boolean {
  const r = store.get().replay;
  return !!r && r.preview !== null && t > drawnOf(r).from;
}
/** The same after an edit made any other way: from here on the map has the flight before it (store.ts Kept). */
function keptAt(t: number): boolean {
  return !!bestEstimate(store.get())?.kept && old(t);
}
/** The marker of an event of the flight drawn, in a frame. */
function eventPlacer(frame: FrameSpec): (x: ListedEvent) => Marker | null {
  const place = placer(frame);
  return (x) => {
    const s = store.get();
    const pos = place(x.ev.t);
    if (!pos) return null;
    const sel = s.selectedEvent === x.index;
    const range = bestEstimate(s)?.preview === null && (x.role === 'closest' || x.ev.kind === 'periapsis') ? spreadText(spreadOf(s.spread, x.ev), x.ev.altitude) : '';
    const plan = pairOf(pairsShown(), x.ev);
    return {
      key: `ev:${x.index}`,
      text: plan && !x.failure ? nowLabel(plan, range) : `${eventMarker(x, bodyName)}${range}`,
      cls: `marker ev ${x.failure ? 'failure' : ''} ${x.role} ${sel ? 'selected' : ''}${old(x.ev.t) ? ' old' : ''}`,
      pos,
      priority: x.failure ? 900 : sel ? 800 : x.role === 'closest' ? 20 : 12,
      color: x.failure ? MAP.failure : x.role === 'closest' ? MAP.closest : MAP.event,
      title: eventExplain(x, bodyName),
      t: x.ev.t,
    };
  };
}

// Periapses and apoapses: which are marked follows the time cursor (apsides.ts). Each marker is made once per flight drawn, so moving the
// cursor past one makes at most a new one or two.
let eventAt: (x: ListedEvent) => Marker | null = () => null;
let apsides: ListedEvent[] = [];
const apsisMade = new Map<number, Marker>();
let apsisMarkers: (Marker & { why: ApsisWhy; body: number })[] = [];
let choice: ApsisChoice | null = null;
let choiceKey = '';
const APSIS_PRIORITY: Record<ApsisWhy, number> = { edited: 620, next: 620, after: 310, pinned: 310, rest: 12 };
function updateApsides(t: number): void {
  const s = store.get();
  const r = bestEstimate(s);
  if (!r || (!apsides.length && !grab)) return;
  const e = r.plan.epoch, now = nowT(s);
  const burns = r.plan.burns.map((b, i) => {
    const start = e + b.start, end = start + (r.result.burns[i]?.burnTime || b.duration);
    return { start, end, planned: end > now };
  });
  const pinned = [s.selectedEvent, ...locks.map((l) => (l.key?.startsWith('ev:') ? Number(l.key.slice(3)) : null))].filter((i) => i !== null);
  const key = `${pinned}|${burns.filter((b) => b.planned).length}`;
  if (choice && key === choiceKey && t >= choice.from && t < choice.to) return;
  choiceKey = key;
  const by = new Map(apsides.map((x) => [x.index, x]));
  choice = chooseApsides({
    apsides: apsides.map((x) => ({ index: x.index, t: x.ev.t, kind: x.ev.kind as 'periapsis' | 'apoapsis' })), burns, cursor: t, selected: s.selectedNode, count: allListed.length, pinned,
    main: (a) => by.get(a.index)!.ev.body === dominantBody(a.t - e),
  });
  apsisMarkers = [];
  const edited = grab ? [...choice.why].filter(([, why]) => why === 'edited').map(([i]) => by.get(i)!) : [];
  lostPe = grab && !edited.some((x) => x.ev.kind === 'periapsis') ? lostAfterBurn(r) : null;
  if (grab && takesGrab(r)) {
    grab.heights.clear();
    for (const x of edited) grab.heights.set(x.ev.kind, { body: x.ev.body, altitude: x.ev.altitude });
    if (lostPe) grab.heights.set('periapsis', lostPe.height);
    grab.of = r;
    grab.trajectory = trajectory;
    grab.span = burnOrbit(r);
    grab.frame = null;
  }
  if (lostPe) lostPe.text = `${lostPe.x.ev.kind === 'impact' ? 'IMPACT' : 'ENTRY'} ${bodyName(lostPe.x.ev.body)} · ${withChange(lostPeriapsis(lostPe.height), lostPe.height, grab?.heights.get('periapsis'))}`;
  for (const [i, why] of choice.why) {
    const x = by.get(i)!;
    const m = apsisMade.get(i) ?? eventAt(x);
    if (!m) continue;
    apsisMade.set(i, m);
    const text = grab && why === 'edited' ? withChange(eventMarker(x, bodyName), x.ev, grab.heights.get(x.ev.kind)) : m.text;
    apsisMarkers.push({ ...m, text, cls: grab && why === 'edited' ? `${m.cls} changing` : m.cls, priority: Math.max(m.priority, APSIS_PRIORITY[why]), why, body: bodyIndex(x.ev.body) });
  }
}
const lister = new EventLister();
function rebuildMarkers(frame: FrameSpec): void {
  markersDirty = false;
  locksDirty = true;
  markers = [];
  apsisMarkers = [];
  apsisMade.clear();
  apsides = [];
  choice = null;
  if (markerGaps.any) lister.clear(); // (what it could not say then, it may now)
  markerGaps = new EphemerisGaps(eph);
  const s = store.get();
  const r = bestEstimate(s);
  if (!r || !trajectory) return;
  const { events } = drawnOf(r);
  for (const ev of events) markerGaps.look(ev.t);
  for (const t of [...r.plan.burns.map((b) => b.start), ...separationsOf(r.plan).map((x) => x.time)]) markerGaps.look(r.plan.epoch + t);
  allListed = lister.list(events, soi, { failureKinds: failureKinds(), targets: eventTargets(), max: Infinity, dominant: dominantAt });
  listed = thinEvents(allListed);
  pathsPending = true; // the approached bodies feed the orbit-line auto rule
  apsides = allListed.filter(isApsis);
  eventAt = eventPlacer(frame);
  const scratch = { pos: new Float64Array(3 * n), vel: new Float64Array(3 * n), fs: newFrameState() };
  const st = new Float64Array(6), onWay = new Float64Array(6);
  const place = (t: number): Float64Array | null => {
    if (!stateAt(trajectory!, t, st)) return null;
    const f = frameAt(ctx, frame, t, scratch);
    if (!f) return null;
    const q = new Float64Array(3);
    toFrame(f, st, 0, q, 0);
    return q;
  };
  for (const x of listed) {
    if (isApsis(x) || (x.distant && s.selectedEvent !== x.index)) continue; // apsides: updateApsides; no encounter: listed (collapsed), never drawn
    const m = eventAt(x);
    if (m) markers.push(m);
  }
  // Nodes of the replayed plan, at the node (burn center), and each burn's flown ignition and cutoff.
  burnEnds = [];
  nodeGeom.clear();
  // Also while a delta-v drag's replays lag the plan (same nodes, same times): the node and its gizmo stay on the line.
  // A burn whose time is dragged: its marks are a frame behind with the line, rather than gone until the preview of the new time is there.
  if (sameNodeTimes(r.plan, s.plan) || (dragPreview.burn !== null && sameNodeTimes(r.plan, s.plan, dragPreview.burn))) {
    const tourBurns = stopOfBurn(s.tour), tourMark = markOf(s.tour);
    nodesOf(r.plan).forEach((x, i) => {
      const pin = pinnedNode?.i === i ? pinnedNode : null;
      const pos = pin ? pin.pos.slice() : place(r.plan.epoch + x.node.t);
      if (!pos) return;
      // While its time is dragged it is on the way without it, as its grip is.
      if (sliding === i && wayState(r.plan.epoch + x.node.t, onWay)) toFrame(scratch.fs, onWay, 0, pos, 0);
      if (pin) nodeGeom.set(i, { pos, axes: pin.axes });
      else
      // The burn's axes at the node (place() left the spacecraft state, the bodies and the frame at its time in st and scratch), in frame coordinates.
      {
        const fr = x.node.frame;
        const over = s.nodeGround[i];
        const bi = fr.kind === 'orbital' ? bodyIndex(fr.body) : -1;
        const body = bi >= 0 ? [scratch.pos[3 * bi], scratch.pos[3 * bi + 1], scratch.pos[3 * bi + 2], scratch.vel[3 * bi], scratch.vel[3 * bi + 1], scratch.vel[3 * bi + 2]] : undefined;
        // Relative to the ground: where the craft would be here without this burn (ground.ts), not inside it.
        const ax = over ? editor.axesOf(i) : burnAxes(fr.kind === 'inertial', st, body);
        if (ax) {
          const a = scratch.fs.axes;
          const out = new Float64Array(9);
          for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) out[3 * k + j] = a[3 * j] * ax[k][0] + a[3 * j + 1] * ax[k][1] + a[3 * j + 2] * ax[k][2];
          nodeGeom.set(i, { pos, axes: out });
        }
      }
      const sel = s.selectedNode === i;
      // A tour of moons under its one line in the Burns window: one mark for it, at the capture.
      const folded = !sel && nodesPanel.tourFolded && tourBurns.has(i);
      if (folded && i !== tourMark) return;
      const ss = burnStyle(r.plan, x.stage);
      const staged = (r.plan.lowerStages?.length ?? 0) > 0;
      const tag = staged ? ` · ${ss.tag}` : '';
      markers.push({ key: `node:${i}`, text: folded ? tourLine(s.tour!, tourBurns.size) : `${burnLabel(s.nodeNames, i)}${tag}`, cls: `marker node ${sel ? 'selected' : ''}${keptAt(r.plan.epoch + x.node.t) ? ' old' : ''}`, pos, priority: sel ? 950 : 700, color: ss.color, title: `Maneuver node ${i + 1}${staged ? `, flown by ${ss.tag}` : ''}: the center of a ${i < burnsIgnited(r.plan) ? 'flown burn. Tap to see it' : 'planned burn. Tap to edit it'}, double-tap to focus it.`, t: r.plan.epoch + x.node.t });
      const flown = drawnOf(r).burns[i];
      if (!flown || !(flown.burnTime > 0)) return;
      const t0 = r.plan.epoch + r.plan.burns[i].start;
      const t1 = t0 + flown.burnTime;
      const short = flown.burnTime < r.plan.burns[i].duration * 0.999;
      const a = place(t0);
      const b = place(t1);
      if (!a || !b) return;
      const dur = flown.burnTime >= 120 ? `${(flown.burnTime / 60).toFixed(1)} min` : `${flown.burnTime.toFixed(0)} s`;
      const start: Marker = { key: `burn:${i}:s`, text: `▶ B${i + 1}${tag} start${sel ? ` ${fmtTime(r.plan.burns[i].start, 0)}` : ''}`, cls: `marker burn-end start ${sel ? 'selected' : ''}${keptAt(t0) ? ' old' : ''}`, pos: a, priority: sel ? 940 : 690, color: ss.color, t: t0 };
      const end: Marker = { key: `burn:${i}:e`, text: short ? `■ B${i + 1}${tag} cut short · ${dur} · out of propellant` : `■ B${i + 1}${tag} end · ${dur}`, cls: `marker burn-end end ${short ? 'short' : ''} ${sel ? 'selected' : ''}${keptAt(t1) ? ' old' : ''}`, pos: b, priority: short ? 945 : sel ? 940 : 690, color: short ? MAP.failure : ss.color, t: t1 };
      burnEnds.push({ node: `node:${i}`, start, end });
    });
    // Separations: where a stage is dropped (distinct from burns and events: teal, scissors).
    const rows = stageRows(r.plan);
    for (const sp of separationsOf(r.plan)) {
      const pos = place(r.plan.epoch + sp.time);
      if (!pos) continue;
      const sel = s.selectedSeparation === sp.index && s.selectedNode === null;
      markers.push({ key: `sep:${sp.index}`, text: `✂ ${separationTag(r.plan, sp)}`, cls: `marker sep ${sel ? 'selected' : ''}${keptAt(r.plan.epoch + sp.time) ? ' old' : ''}`, pos, priority: sel ? 930 : 680, color: MAP.separation, title: `Separation: ${rows[sp.dropped]?.name ?? 'the stage'} is dropped here${sp.empty ? ' (empty)' : ` with ${Math.round(sp.propellantLeft).toLocaleString('en-US')} kg of propellant`}; ${rows[sp.next]?.name ?? 'the next stage'} fires from now on. Tap to edit it.`, t: r.plan.epoch + sp.time });
    }
  }
}

store.subscribe((s, p) => {
  if (s.frame !== p.frame) {
    invalidatePaths();
    camera.reset();
  } else if (s.plan.epoch !== p.plan.epoch && s.frame.kind === 'inertial') invalidatePaths(); // the display pole is taken at the plan epoch
  if (s.focus !== p.focus) {
    camera.refocus();
    const r = s.focus === SPACECRAFT ? 2e6 : BODIES[s.focus].radius * 12;
    camera.setDistance(Math.max(r, Math.min(camera.targetDistance, r * 50)));
  }
});

// ---------------------------------------------------------------------------
// Frame loop

const ROT_S = new Float64Array(9);
/** "Cape Canaveral SFS SLC-40, Florida, USA" -> "Cape Canaveral". */
const ROT_F = new Float64Array(9);
const sitePos = new Float64Array(3);
const lagrangeIcrf = new Float64Array(15);
const lagrangeFrame = new Float64Array(3);

/**
 * Whether a frame-coordinate point is hidden behind a body as seen from the
 * camera (the segment camera -> point passes inside a body's sphere). A point
 * on the near surface is not occluded (the closest approach is the point itself).
 */
function behindBody(p: ArrayLike<number>, po: number, skip = -1): boolean {
  const c = camera.position;
  const dx = p[po] - c[0], dy = p[po + 1] - c[1], dz = p[po + 2] - c[2];
  const L2 = dx * dx + dy * dy + dz * dz;
  if (!(L2 > 0)) return false;
  for (let i = 0; i < n; i++) {
    if (i === skip) continue;
    const R = BODIES[i].radius * 0.998;
    const wx = framePos[3 * i] - c[0], wy = framePos[3 * i + 1] - c[1], wz = framePos[3 * i + 2] - c[2];
    const u = (wx * dx + wy * dy + wz * dz) / L2;
    if (u <= 0) continue;
    const k = Math.min(1, u);
    const ex = wx - k * dx, ey = wy - k * dy, ez = wz - k * dz;
    if (ex * ex + ey * ey + ez * ez < R * R) return true;
  }
  return false;
}

/** Axis and plane-disc overlays for this frame (scene) and their N / S labels. */
const OV_M = new Float64Array(9);
const OV_F = new Float64Array(9);
const axisEnd = new Float64Array(3);
function overlays(t: number, focus: number): LabelItem[] {
  const out: LabelItem[] = [];
  const st = viewSettings;
  let b = st.overlayBody ? bodyIndex(st.overlayBody) : focus === SPACECRAFT ? nodeCenter() : focus;
  if (b < 0) b = home;
  const hasRot = (st.showAxis || st.showEquator) && Number.isFinite(bodyOrientation(b, t, OV_M));
  let eq = null;
  let ax = null;
  const R = BODIES[b].radius;
  const radii = st.discRadius > 1 ? st.discRadius : defaultDiscRadius(BODIES[b].id);
  viewOptions.showRadius(radii, (radii * R) / 1000);
  const pos = framePos.subarray(3 * b, 3 * b + 3);
  if (hasRot) {
    mul3(fs.axes, OV_M, OV_F);
    const rot = Float64Array.from(OV_F);
    if (st.showEquator) eq = { pos, rot, size: radii * R, opacity: st.discOpacity };
    if (st.showAxis) {
      ax = { pos, rot, size: 1.8 * R };
      for (const [sign, key, text] of [[1, 'axN', 'N'], [-1, 'axS', 'S']] as const) {
        for (let k = 0; k < 3; k++) axisEnd[k] = pos[k] + sign * 1.8 * R * OV_F[3 * k + 2];
        const on = scene.project(axisEnd, 0, camera.position, proj);
        siteAndAxisTitles.set(key, `${text === 'N' ? 'North' : 'South'} end of ${BODIES[b].name}'s rotation axis (IAU pole; the same pole the texture and the surface frame use).`);
        items0.push({ key, text, color: sign > 0 ? '#ff6b6b' : '#6bb6ff', priority: 30, x: proj.x, y: proj.y, marker: false, offset: 4, onScreen: on, className: 'axis-end', title: siteAndAxisTitles.get(key), occluded: on && behindBody(axisEnd, 0) });
      }
      out.push(...items0.splice(0));
    }
  }
  let tg = null;
  const discOf = targetPlane(), discPlane = discOf?.target.id ?? st.nodePlane; // (the plane the node markers are against)
  if (st.showTargetPlane && discPlane !== 'equator' && crossingCenter >= 0 && bodyIndex(discPlane) !== crossingCenter && eph.evaluate(t, ovP, ovV)) {
    const nrm = [0, 0, 0];
    if (discOf ? targetNormalAt(discOf, t, ovP, ovV, nrm) : planeNormalAt(crossingCenter, discPlane, t, ovP, ovV, nrm)) {
      // Frame-space basis with the normal as third column.
      const a = fs.axes;
      const z = [a[0] * nrm[0] + a[1] * nrm[1] + a[2] * nrm[2], a[3] * nrm[0] + a[4] * nrm[1] + a[5] * nrm[2], a[6] * nrm[0] + a[7] * nrm[1] + a[8] * nrm[2]];
      const h = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const x = [h[1] * z[2] - h[2] * z[1], h[2] * z[0] - h[0] * z[2], h[0] * z[1] - h[1] * z[0]];
      const xl = Math.hypot(x[0], x[1], x[2]);
      for (let k = 0; k < 3; k++) x[k] /= xl;
      const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
      const Rc = BODIES[crossingCenter].radius;
      const rc = st.discRadius > 1 ? st.discRadius : defaultDiscRadius(BODIES[crossingCenter].id);
      tg = { pos: framePos.subarray(3 * crossingCenter, 3 * crossingCenter + 3), rot: [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]], size: rc * Rc, opacity: st.discOpacity };
    }
  }
  scene.setOverlays(eq, tg, ax);
  return out;
}
const items0: LabelItem[] = [];
const ovP = new Float64Array(3 * n);
const ovV = new Float64Array(3 * n);

const pos = new Float64Array(3 * n);
const vel = new Float64Array(3 * n);
const framePos = new Float64Array(3 * n);
const fs = newFrameState();
const scState = new Float64Array(6);
const scFrame = new Float64Array(3);
const nowFrame = new Float64Array(3);
const nowScratch = { pos: new Float64Array(3 * n), vel: new Float64Array(3 * n), fs: newFrameState() };
const focusPos = new Float64Array(3);
const proj = { x: 0, y: 0 };
const targetMark = new TargetMark(overlay);
scene.setTargetPath(bodyIndex(viewSettings.target));
let last = performance.now();
let lastCoverageForWant = -1;

function readout(title: string, p: ArrayLike<number>, po: number, v: ArrayLike<number>, vo: number, frame: FrameSpec, extra?: string): Readout {
  const c = frameCenter(frame);
  const ox = c === null ? fs.origin : pos.subarray(3 * c, 3 * c + 3);
  const ov = c === null ? fs.originVel : vel.subarray(3 * c, 3 * c + 3);
  return {
    title,
    relativeTo: c === null ? 'barycenter' : BODIES[c].name,
    relativeId: c === null ? null : BODIES[c].id,
    distance: Math.hypot(p[po] - ox[0], p[po + 1] - ox[1], p[po + 2] - ox[2]),
    speed: Math.hypot(v[vo] - ov[0], v[vo + 1] - ov[1], v[vo + 2] - ov[2]),
    extra,
  };
}

function phaseAt(t: number): string {
  const r = bestEstimate(store.get());
  if (!r) return '';
  const tm = t - r.plan.epoch;
  for (let i = 0; i < r.plan.burns.length; i++) {
    const b = r.plan.burns[i];
    const flown = r.result.burns[i]?.burnTime ?? 0;
    if (tm >= b.start && tm <= b.start + flown) return r.plan === store.get().plan ? burnLabel(store.get().nodeNames, i) : `Burn ${i + 1}`;
  }
  return 'Coast';
}

/**
 * Vertex window drawn bright around the time cursor: when the craft is on a
 * bound orbit whose period is short against the drawn path (a parking orbit
 * wrapped dozens of times), the revolution last flown (or before the cursor,
 * when it is in the past) and one revolution after it; the rest is drawn faint. "Show all revolutions" in
 * the View window turns this off.
 */
function revolutionWindow(t: number, times: Float64Array | number[], scVisible: boolean): [number, number] {
  const all: [number, number] = [0, times.length - 1];
  if (viewSettings.brightAll || !scVisible || times.length < 2) return all;
  const r = bestEstimate(store.get());
  if (!r) return all;
  const di = bodyIndex(dominantBody(t - r.plan.epoch));
  if (di < 0) return all;
  const dx = scState[0] - pos[3 * di], dy = scState[1] - pos[3 * di + 1], dz = scState[2] - pos[3 * di + 2];
  const vx = scState[3] - vel[3 * di], vy = scState[4] - vel[3 * di + 1], vz = scState[5] - vel[3 * di + 2];
  const mu = BODIES[di].gm;
  const inv = 2 / Math.hypot(dx, dy, dz) - (vx * vx + vy * vy + vz * vz) / mu;
  if (!(inv > 0)) return all;
  const P = 2 * Math.PI * Math.sqrt((1 / inv) ** 3 / mu);
  if (!(P * 4 < times[times.length - 1] - times[0])) return all;
  const idx = (tt: number) => {
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] <= tt) lo = m + 1;
      else hi = m;
    }
    return Math.max(0, lo - 1);
  };
  return [idx(Math.min(t, nowT(store.get())) - P), idx(t + 1.05 * P) + 1];
}
let lastRender = 0;
/** Whether the last animation frame drew (a full frame, at lastRender). */
let drewLast = false;
/** Frames that only moved the glow (not counted in renderCount), when the last one was drawn, and whether it showed any. */
let glowFrames = 0;
let lastGlowDraw = 0;
let glowShown = false;
/** Tests: time (s) the glow is held at, or null for the animations' clock (map-loop.ts). */
let glowHold: number | null = null;
let heldDrawn: number | null = null;
/** The glow as it is now, held or not: the quickest pace showing (orbit-glow.ts), 0 if nothing is lit. */
function moveGlow(t: number): number {
  const level = glowHold === null ? loop.rest.level : 1;
  scene.glowLevel.value = level;
  const fastest = orbitGlow.update(glowHold ?? loop.rest.seconds, t);
  return level > 0 ? fastest : 0;
}
/** Between full frames: redraw only when a glow has moved, at about 60 fps for quick sweeps and 30 for slow ones. */
function glowTick(now: number, t: number): void {
  if (glowHold !== null && glowHold === heldDrawn) return;
  const fastest = moveGlow(t);
  // Every line in its pause, or the map at rest: nothing changes (after one last frame without the glow).
  if (!fastest && !glowShown) return;
  if (glowHold === null && now - lastGlowDraw < (fastest && fastest < GLOW_QUICK ? 1000 / 60 : 1000 / 30) - 4) return;
  heldDrawn = glowHold;
  glowShown = fastest > 0;
  lastGlowDraw = now;
  glowFrames++;
  scene.redraw();
}
/** Its own light marks the Sun where it is too small to see: no dot over it (style.css). */
const sunBody = BODIES.findIndex((b) => b.id === 'sun');
/** Between full frames, while a resolved Sun is on screen: redraw what moves on it, slowly (each frame drawn anyway shows it too). */
const SUN_FRAME_MS = 1000 / 15;
let sunFrames = 0;
let lastSunDraw = 0;
function sunTick(now: number): void {
  if (!scene.sunFx.animating || loop.rest.level === 0 || now - Math.max(lastSunDraw, lastGlowDraw, lastRender) < SUN_FRAME_MS - 4) return;
  lastSunDraw = now;
  sunFrames++;
  scene.redraw();
}
let renderCount = 0;
const busyLabel = () => (store.get().paused && camera.settled() ? 'idle when still · ' : '');
let renderedCoverage = -1;
/** Chunks often come several at a time: what lacked them is worked out again at most this often, ms (an idle map then draws itself once more). */
const REFILL_MS = 1000;
let refilled = -Infinity;
const refillDue = (now: number): boolean => now - refilled >= REFILL_MS && ((!crossingWork && crossingGaps.filled()) || markerGaps.filled() || lineGaps.filled() || !!band?.drawn?.gaps.filled());
/** Work out again what had to do without ephemeris that has come since, also while it was being worked out (#128). */
function refill(now: number): void {
  if (!refillDue(now)) return;
  const nodes = !crossingWork && crossingGaps.filled(), events = markerGaps.filled(), line = lineGaps.filled(), rails = !!band?.drawn?.gaps.filled();
  refilled = now;
  if (nodes) crossingsDirty = true;
  if (events) {
    markersDirty = true;
    store.set({ fmt: (store.get().fmt ?? 0) + 1 }); // the Events list too
  }
  if (line) trajectoryDirty = true;
  if (rails) {
    band!.drawn = null;
    bandDirty = true;
  }
}
let pathsPending = true;
/** One turn of the loop (map-loop.ts Tick). */
function tick(now: number, steady: boolean): boolean {
  const dtReal = steady ? Math.min(0.25, Math.max(0, (now - last) / 1000)) : 0;
  last = now;
  scene.clock = loop.rest.seconds;
  if (drewLast && steady) metrics.frameIntervalMs = averageInterval(metrics.frameIntervalMs, now - lastRender);
  drewLast = false;
  const cpu0 = performance.now();
  // On another screen now: as many pixels as that one has (this need not change the window's size).
  if (scene.renderer.getPixelRatio() !== pixelRatio()) resize();
  updateTracking(now);
  updateCut(now);
  flushPreview(now);
  let s = store.get();

  // Time.
  if (s.loadingTarget !== null) {
    if (eph.covers(s.loadingTarget)) store.set({ t: s.loadingTarget, loadingTarget: null, loadingChunks: 0 });
  } else if (s.paused || asking()) { /* held */ }
  else if (s.clock === 'flight') {
    if (flightOver(s, bestEstimate(s))) store.set({ paused: true }); // nothing left to fly
    else advanceClock(dtReal * WARP_RATES[s.warpIndex]);
  } else {
    // The cursor alone moves, up to the flight's end as it is known.
    const { t: tn, stop } = stepLook(s.t, dtReal * WARP_RATES[s.warpIndex], timeline.flightSpan());
    store.set({ ...(eph.covers(tn) ? { t: tn } : { loadingTarget: tn }), ...(stop ? { paused: true, lookHeld: tn } : {}) });
  }
  s = store.get();
  const tFocus = s.loadingTarget ?? s.t;
  const k = eph.chunkIndex(tFocus);
  const rate = s.paused ? 0 : WARP_RATES[s.warpIndex];
  const pl = s.plan;
  pool.want({
    view: k,
    direction: rate > 0 ? 1 : 0,
    // Two seconds of warp ahead (at least the next chunk), capped.
    ahead: rate > 0 ? Math.min(12, Math.ceil((2 * rate) / eph.chunkSpan) + 1) : 0,
    flight: Number.isFinite(pl.epoch) && pl.duration > 0 ? { lo: eph.chunkIndex(pl.epoch), hi: eph.chunkIndex(pl.epoch + pl.duration) } : { lo: 0, hi: -1 },
  });
  if (s.loadingTarget !== null && coverageVersion !== lastCoverageForWant) {
    lastCoverageForWant = coverageVersion;
    store.set({ loadingChunks: pool.missing({ lo: k, hi: k }) });
  }

  const t = s.t;
  // Render only when something can have changed: time running, the view or store touched,
  // camera moving, new ephemeris coverage, paths or trajectory pending. That also keeps the map awake (map-loop.ts);
  // the bodies' maps, as they come, fade in or are no longer wanted, do not. A heartbeat picks up anything else, a very
  // slow one at rest. requestAnimationFrame already stops in hidden tabs.
  const busy = !s.paused || s.loadingTarget !== null || viewDirty || !camera.settled() || coverageVersion !== renderedCoverage || trajectoryDirty || markersDirty || pathsPending || pathJob !== null || smoothJob !== null || coastJob !== null || crossingWork !== null || profileMap.pending;
  if (busy) loop.rest.stir(now);
  if (!busy && !mapsCame && !scene.visuals.fading && !scene.visuals.due && !refillDue(now) && now - lastRender < (loop.rest.atRest(now) ? REST_DRAW_MS : AWAKE_DRAW_MS)) {
    if (glowOn) glowTick(now, t);
    sunTick(now);
    return unfinished();
  }
  mapsCame = false;
  viewDirty = false;
  if (coverageVersion !== renderedCoverage) targetKnown();
  refill(now);
  renderedCoverage = coverageVersion;
  lastRender = now;
  drewLast = true;
  renderCount++;
  if (eph.evaluate(t, pos, vel)) {
    const frame = s.frame;
    computeFrame(frame, { count: n, pos, vel, gm: BODY_GM, t, orient: bodyOrientation, pole: framePole, sunward: sunwardAxes }, fs);
    for (let i = 0; i < n; i++) toFrame(fs, pos, 3 * i, framePos, 3 * i);
    updatePaths(t, frame, 2);

    // Spacecraft. A map drag's line follows it: each flight of it is drawn whole, at once.
    const started = trajectoryDirty || (!pathJob && trajectoryClipped && trajectoryCoverage !== coverageVersion);
    const sliceEnd = (ms: number) => (grab?.held || dragPreview.burn !== null ? Infinity : performance.now() + (settling ? Math.min(ms, SLICE_MS) : ms));
    if (started) {
      trajectoryDirty = false;
      rebuildTrajectory(frame, sliceEnd(FIRST_SLICE_MS));
      const r = bestEstimate(store.get());
      if (r && !pathJob) metrics.redrawLatencyMs = r.latencyMs + (performance.now() - cpu0);
    } else if (markersDirty) rebuildMarkers(frame);
    else if (pathJob) {
      const { t0 } = pathJob;
      const r = bestEstimate(store.get());
      if (stepTrajectory(sliceEnd(sliceMs(SLICE_MS, metrics.frameIntervalMs))) && r) metrics.redrawLatencyMs = r.latencyMs + (performance.now() - t0);
    }
    if (!started && !pathJob) {
      smoothAround(frame, now);
      if (!smoothJob) evenCoast(frame);
    }
    if (burnToShow !== null) showPlannedBurn();
    if (!pathJob) updateBand(frame); // around the line drawn, not the one on its way
    drawCut(frame);
    let scVisible = false;
    if (trajectory) {
      scVisible = stateAt(trajectory, t, scState);
      if (scVisible) toFrame(fs, scState, 0, scFrame, 0);
      if (trajectoryPathCache) {
        const times = trajectoryPathCache.times;
        // Green up to now, purple on to the first burn ahead (the rest is drawn on its own, see rebuildTrajectory); no drawn-span limit before it.
        const some = burnVertex < times.length - 1;
        // While the next burn's time is dragged, of all the revolutions up to it only those on its way are bright (drawWay): it is seen among them.
        const at = Math.min(burnVertex, vertexAt(times, nowT(s))), win = revolutionWindow(t, times, scVisible);
        const split = splitPath(at, burnVertex + 1, sliding !== null && sliding === s.ahead?.k ? [Math.min(win[0], at), at] : win, some ? burnVertex : vertexAt(times, drawn.t) + 1, !some && drawn.faintRest);
        const flown = flownOpacity(flownRevs.filter((x) => x <= nowT(s)).length);
        scene.setTrajectorySplit(split, flown);
        // A burn's arc is as bright as the path it lies on: one flown away from the cursor's stretch recedes with it.
        const from = times[split.flown[0]], to = times[split.flown[1]];
        const arcs = arcTimes.map((a) => (a[0] < nowT(s) && (a[1] < from || a[0] > to) ? flown : keptAt(a[0]) ? 0.35 : 1));
        scene.setBurnArcOpacity((i) => arcs[i]);
        pathShown = { split, flown, arcs };
      }
    }

    // Camera.
    let minDist = 10;
    if (s.focus === SPACECRAFT) {
      if (scVisible) focusPos.set(scFrame);
      else if (trajectoryPathCache && trajectoryPathCache.times.length > 0) {
        const p = trajectoryPathCache.points;
        const { times } = trajectoryPathCache, end = 3 * vertexAt(times, t);
        focusPos.set(p.subarray(end, end + 3)); // (its first or last place; between two flights the one before)
      } else focusPos.set(framePos.subarray(3 * home, 3 * home + 3));
    } else {
      focusPos.set(framePos.subarray(3 * s.focus, 3 * s.focus + 3));
      minDist = BODIES[s.focus].radius * 1.02 * (moonShape(BODIES[s.focus].id)?.most ?? 1);
    }
    camera.update(dtReal, focusPos, minDist);
    scene.visuals.setTime(t, fs.axes);
    if (glowOn) {
      glowShown = moveGlow(t) > 0;
      heldDrawn = glowHold;
      lastGlowDraw = now;
    }
    virtual.frame({ t, camera: camera.position, look: camera.target, axes: fs.axes, bodies: framePos, lens: scene.lens(), canvas: canvas.getBoundingClientRect(), spec: frame, coverage: coverageVersion, tracer: (body) => tracer(ctx, frame, body, (tt, which, p, v) => eph.evaluateBodies(tt, which, p, v)) }, viewSettings.target === VIRTUAL);
    // All but standing still over the ground, seen from there: where the craft is, and how fast it drifts.
    craftStand.hide();
    let over: ReturnType<typeof groundOf> = null;
    const scKept = keptAt(t);
    if (scVisible && !scKept && frame.kind === 'surface' && bodyIndex(dominantBody(t - s.plan.epoch)) === frame.center) {
      const c = 3 * frame.center, g = groundOf(frame.center, [0, 1, 2, 3, 4, 5].map((k) => scState[k] - (k < 3 ? pos[c + k] : vel[c + k - 3])), t);
      if (g && nearSlot(g)) {
        over = g;
        craftStand.set(scFrame, framePos.subarray(c, c + 3), BODIES[frame.center].radius);
      }
    }
    placePlannedShip(s, scVisible, scKept);
    scene.render(camera.position, camera.target, framePos, fs.axes);
    camera.markRendered();

    // Labels and markers.
    const items: LabelItem[] = [];
    const discs: { x: number; y: number; r: number }[] = [];
    const aimed = viewSettings.target ? bodyIndex(viewSettings.target) : -1;
    targetMark.update(null);
    const away = (i: number): number => Math.hypot(framePos[3 * i] - camera.position[0], framePos[3 * i + 1] - camera.position[1], framePos[3 * i + 2] - camera.position[2]);
    leftOut = farMoons({ parents: PARENTS, orbitPx: (i) => scene.pixelRadius(meta[i].orbit, away(PARENTS[i])), keep: [s.focus, aimed, frameCenter(frame)] });
    for (let i = 0; i < n; i++) {
      if (leftOut[i]) continue;
      const on = scene.project(framePos, 3 * i, camera.position, proj);
      const d = away(i);
      const px = scene.pixelRadius(BODIES[i].radius, d);
      if (on && px > 4) discs.push({ x: proj.x, y: proj.y, r: px });
      if (on && i === aimed) targetMark.update({ x: proj.x, y: proj.y, r: px, behind: behindBody(framePos, 3 * i, i) });
      items.push({ key: String(i), text: BODIES[i].name, color: meta[i].color, title: i === aimed ? 'The target. Click to focus, right-click to clear it.' : 'Click to focus, right-click to set it as the target.', priority: (i === s.focus ? 1000 : i === aimed ? 900 : 0) + Math.log10(BODIES[i].gm), x: proj.x, y: proj.y, marker: px < 3, offset: px < 3 ? (i === aimed ? 7 : 0) : px, onScreen: on, ...(i === sunBody && scene.sunFx.state.flare > 0.3 ? { className: 'star' } : {}) });
    }
    // A ship at the drop-off says so itself: the two marks would be one, and the ship the one hidden.
    const marks = virtual.marks(), drop = marks.find((q) => q.kind === 'drop'), atDrop = drop && marks.find((q) => q.kind === 'slot' && Math.hypot(q.x - drop.x, q.y - drop.y) < 8);
    for (const q of marks) {
      if (q === drop && atDrop) continue;
      if (q.aimed) targetMark.update({ x: q.x, y: q.y, r: 5, behind: q.behind });
      const over = q.over === null ? '' : `ver ${lonText(q.over)}`;
      const text = q.kind === 'carrier' ? 'Phasing orbit' : q.kind === 'drop' ? `Drop-off, ${fmtSpeed(virtual.phasing!.dv)} a ship` : !q.slot ? (over ? `O${over}` : 'Virtual craft') : `Slot ${q.slot}${over && ` o${over}`}${q === atDrop ? `, at the drop-off (${fmtSpeed(virtual.phasing!.dv)} a ship)` : ''}`;
      const title = q.kind === 'drop' ? 'Where the phasing orbit touches the ships\' orbit'
        : !q.aimed ? 'Click to make it the target' : q.kind === 'carrier' ? 'The target: the ship that drops the others off, on the phasing orbit'
        : over ? `The target: its orbit stays over this place. Drag ${q.slot ? 'the ships' : 'it'} along the equator, or click to shape it.` : 'The target, on the virtual orbit. Click to shape it.';
      items.push({ key: q.aimed ? VIRTUAL : q.kind === 'slot' ? `vslot:${q.slot}` : `v${q.kind}`, text, title, color: MAP.virtual, priority: q.aimed ? 900 : q.kind === 'slot' ? 12 : 13, x: q.x, y: q.y, marker: true, offset: q.aimed ? 7 : 4, onScreen: true, className: `marker ${q.aimed ? 'vcraft' : `vship v${q.kind}`}`, occluded: q.behind });
    }
    if (scVisible) {
      const on = scene.project(scFrame, 0, camera.position, proj);
      items.push({ key: 'sc', text: over ? `Spacecraft over ${lonText(over.lonDeg)}, drifting ${driftText(over.dayDeg)}` : 'Spacecraft', color: over ? COAST_CSS : '#ffffff', prominent: !!over, className: over ? 'over-ground' : scKept ? 'craft old' : '', priority: s.focus === SPACECRAFT ? 1000 : 13.5, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, occluded: on && behindBody(scFrame, 0) });
    }
    // Where the flight is now, while the cursor looks elsewhere.
    if (trajectory && Math.abs(t - nowT(s)) > 1 && stateAt(trajectory, nowT(s), tmpState)) {
      const f = frameAt(ctx, frame, nowT(s), nowScratch);
      if (f) {
        toFrame(f, tmpState, 0, nowFrame, 0);
        const on = scene.project(nowFrame, 0, camera.position, proj);
        items.push({ key: 'now', text: 'Now', color: '#7dff9a', priority: 960, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: 'marker now', title: 'Where the flight is now: everything before it has been flown. Tap to bring the time cursor back here.', occluded: on && behindBody(nowFrame, 0), t: nowT(s) });
      }
    }
if (burnGone) cutCrossings();
    if (pathJob) {
      // The new flight's nodes come after its line; until then the old ones stay, unless they were placed in another frame.
      if (crossings.length && crossingFrame !== frame) clearCrossings();
    } else if (crossingsDirty && started && handleHeld && now - (crossingsWait ||= now) < (t < s.plan.epoch + (s.plan.burns[dragPreview.burn ?? 0]?.start ?? 0) ? 5 : 1) * CROSSINGS_WAIT_MS) viewDirty = true;
    else if (crossingsDirty) computeCrossings(sliceEnd(started ? FIRST_SLICE_MS : SLICE_MS));
    else if (crossingWork) stepCrossings(sliceEnd(SLICE_MS));
    if (burnGone && (pathJob || crossingWork)) listCrossings();
    burnGone = false;
    // The timeline drew itself when the flight arrived, before its events and crossings were worked out (#134: it kept a deleted burn's).
    if ((timelineMarks[0] !== listed || timelineMarks[1] !== crossings) && dragPreview.burn === null) {
      timelineMarks = [listed, crossings];
      timeline.refresh();
    }
    if (locksDirty) resolveLocks(frame); // which points are locked
    updateApsides(t);
    drawGhost(frame);
    drawWay(frame);
    const rings = plannedMarks(ctx, frame, s);
    items.push(...rings, ...shadowMarks(ctx, frame, s, rings));
    for (const m of apsisMarkers) {
      const on = scene.project(m.pos, 0, camera.position, proj);
      // The orbit the burn being edited leads to: named first, unless it is all but a point on the screen.
      const prominent = m.why === 'edited' && on && scene.project(framePos, 3 * m.body, camera.position, projA) && Math.hypot(projA.x - proj.x, projA.y - proj.y) > 20;
      items.push({ key: m.key, text: m.text, color: m.color, priority: m.priority, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: m.cls, title: m.title, occluded: on && behindBody(m.pos, 0), t: m.t, prominent });
    }
    // Markers are drawn in the frame at their own time; in a moving frame they sit on the drawn path, as the path does.
    // A periapsis below the surface: the mark where the flight ends says how low (unless its locked label does).
    const lostKey = lostPe && !locks.some((l) => l.lost) ? `ev:${lostPe.x.index}` : null;
    for (const m of markers) {
      const on = scene.project(m.pos, 0, camera.position, proj);
      items.push({ key: m.key, text: m.key === lostKey ? lostPe!.text : m.text, color: m.color, priority: m.priority, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: m.key === lostKey ? `${m.cls} changing` : m.cls, title: m.title, occluded: on && behindBody(m.pos, 0), t: m.t });
    }
    // Ascending / descending nodes: the ones around the cursor (all of them when few).
    if (viewSettings.showNodes && crossings.length) {
      const near = crossingsNear(crossings, t), sel = store.get().selectedCrossing, picked = sel ? crossings.indexOf(sel) : -1;
      if (picked >= 0 && !near.includes(picked)) near.push(picked);
      let nextA = -1, nextD = -1;
      for (let k = 0; k < crossings.length; k++) {
        if (crossings[k].t < t) continue;
        if (crossings[k].ascending && nextA < 0) nextA = k;
        if (!crossings[k].ascending && nextD < 0) nextD = k;
        if (nextA >= 0 && nextD >= 0) break;
      }
      for (const k of near) {
        const c = crossings[k];
        const p = crossingPos[k];
        if (!p) continue;
        const on = scene.project(p, 0, camera.position, proj);
        const next = k === nextA || k === nextD;
        const text = `${c.ascending ? 'AN' : 'DN'} ${c.inclinationDeg.toFixed(2)}°${next ? ` · in ${fmtIn(c.t - t)}` : ''}`;
        items.push({ key: `pn:${k}`, text, color: MAP.planeNode, priority: k === picked ? 800 : next ? 600 : 300, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: `marker pnode ${c.ascending ? 'asc' : 'desc'}${k === picked ? ' selected' : ''}${old(c.t) ? ' old' : ''}`, title: `${c.ascending ? 'Ascending' : 'Descending'} node: crosses ${crossingLabel} at ${c.inclinationDeg.toFixed(2)}° relative inclination. Tap to move the time cursor here.`, occluded: on && behindBody(p, 0), t: c.t });
      }
    }
    // Launch sites on Earth: in Earth's surface frame, or when Earth is large on screen.
    siteAndAxisTitles.clear();
    if (earth >= 0) {
      const de = Math.hypot(framePos[3 * earth] - camera.position[0], framePos[3 * earth + 1] - camera.position[1], framePos[3 * earth + 2] - camera.position[2]);
      // Sites only when Earth is a real disc on screen; their names only when it is large (the selected site always named).
      const pxE = scene.pixelRadius(BODIES[earth].radius, de);
      siteFrame.clear();
      if (pxE > 40) {
        const selSite = launchOf(s.plan)?.site;
        if (Number.isFinite(bodyOrientation(earth, t, ROT_S))) {
          mul3(fs.axes, ROT_S, ROT_F);
          for (const site of LAUNCH_SITES) {
            const lat = (geocentricLatitudeDeg(site) * Math.PI) / 180;
            const lon = (site.lonDeg * Math.PI) / 180;
            const R = BODIES[earth].radius + site.heightM;
            const b = [R * Math.cos(lat) * Math.cos(lon), R * Math.cos(lat) * Math.sin(lon), R * Math.sin(lat)];
            for (let k = 0; k < 3; k++) sitePos[k] = framePos[3 * earth + k] + ROT_F[3 * k] * b[0] + ROT_F[3 * k + 1] * b[1] + ROT_F[3 * k + 2] * b[2];
            const on = scene.project(sitePos, 0, camera.position, proj);
            const sel = site.id === selSite;
            const key = `site:${site.id}`;
            siteFrame.set(key, Float64Array.from(sitePos));
            const title = `Launch site ${site.name} (${site.latDeg.toFixed(2)}°, ${site.lonDeg.toFixed(2)}°)${sel ? ', the selected site' : ''}.`;
            siteAndAxisTitles.set(key, title);
            items.push({ key, text: sel || pxE > 320 ? siteShort(site.name) : '', color: MAP.site, priority: sel ? 500 : 40, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: `marker site${sel ? ' selected' : ''}`, title, occluded: on && behindBody(sitePos, 0) });
          }
        }
      }
    }
    // Lagrange points of the rotating frame's pair (or the focused body's): fixed in that frame.
    const lp = lagrangePair(viewSettings.lagrange, frame, s.focus === SPACECRAFT ? null : s.focus, PARENTS);
    if (lp && lagrangePoints(lp[0], lp[1], pos, vel, BODY_GM, lagrangeIcrf)) {
      const [pa, pb] = [BODIES[lp[0]].name, BODIES[lp[1]].name];
      for (let k = 0; k < 5; k++) {
        toFrame(fs, lagrangeIcrf, 3 * k, lagrangeFrame, 0);
        const on = scene.project(lagrangeFrame, 0, camera.position, proj);
        const key = `lp:${lp[0]}:${lp[1]}:${k}`;
        const title = lagrangeDescription(k, pa, pb);
        siteAndAxisTitles.set(key, title);
        items.push({ key, text: LAGRANGE_NAMES[k], color: MAP.lagrange, priority: 450, x: proj.x, y: proj.y, marker: true, offset: 0, onScreen: on, className: 'marker lagrange', title, occluded: on && behindBody(lagrangeFrame, 0) });
      }
    }
    // Reference geometry overlays.
    items.push(...overlays(t, s.focus));
    // Burn ends: expanded once ignition and cutoff are 28 px apart on screen, else the single "Burn N" marker stands for both.
    const beOcc = (p: Float64Array) => behindBody(p, 0);
    for (const be of burnEnds) {
      const onA = scene.project(be.start.pos, 0, camera.position, projA);
      const onB = scene.project(be.end.pos, 0, camera.position, projB);
      if (!onA || !onB || Math.hypot(projA.x - projB.x, projA.y - projB.y) < 28) continue;
      items.push({ key: be.start.key, text: be.start.text, color: be.start.color, priority: be.start.priority, x: projA.x, y: projA.y, marker: true, offset: 0, onScreen: true, className: be.start.cls, title: `Burn ${be.node.slice(5)} ignition: the engine starts here.`, occluded: beOcc(be.start.pos), t: be.start.t });
      items.push({ key: be.end.key, text: be.end.text, color: be.end.color, priority: be.end.priority, x: projB.x, y: projB.y, marker: true, offset: 0, onScreen: true, className: be.end.cls, title: `Burn ${be.node.slice(5)} cutoff: the engine stops here.`, occluded: beOcc(be.end.pos), t: be.end.t });
    }
    drawLocks(frame);
    // A locked label stands for its marker's name: the marker keeps its dot.
    if (locks.length) for (const it of items) if (lockedAs(it.key)) { it.text = ''; it.priority = -1e6; it.prominent = false; }
    // The maneuver gizmo sits on the selected node's marker (before the labels, which keep clear of it; kept in place while a replay of an edit is in flight).
    {
      const sel = s.selectedNode;
      const it = sel === null || sel < burnsIgnited(s.plan) ? undefined : items.find((x) => x.key === `node:${sel}` && x.onScreen && !x.occluded);
      const rc = canvas.getBoundingClientRect();
      gizmo.update(sel, it ? { x: it.x + rc.left, y: it.y + rc.top } : null, bestEstimate(s)?.plan !== s.plan, sel === null || !it || sel < burnsIgnited(s.plan) ? null : projectedAxes(sel));
    }
    // No names under the windows and bars: they would show through the text there.
    const under = coveredBoxes();
    for (const it of items) if (under.some((r) => within(r, it.x, it.y))) it.onScreen = false;
    lastLayout = labels.update(items, { blocked: [...lockLabels.boxes(), ...under], avoid: gizmoBoxes(), cursor: t, fadeScale: Math.max(1800, s.plan.duration * 0.08), discs, touch: document.documentElement.classList.contains('touch') });
    lastFramePos.set(framePos);
    lastItems = items;
    // A picked trajectory point: the popover follows the spacecraft (which is at that point); it closes when time moves on.
    if (tapPick && !tapPop.hidden) {
      const tp = s.plan.epoch + tapPick.t;
      if (Math.abs((s.loadingTarget ?? s.t) - tp) > 0.5) hideTapPop();
      else if (scVisible && Math.abs(t - tp) <= 0.5 && scene.project(scFrame, 0, camera.position, proj)) {
        const rc = canvas.getBoundingClientRect();
        placeTapPop(proj.x + rc.left, proj.y + rc.top);
      }
    }

    // Readouts.
    const ro: Readout[] = [];
    // The focused body: its distance from the frame's center (none when it is the center: an "altitude" of minus its radius says nothing).
    if (s.focus !== SPACECRAFT) ro.push(frameCenter(frame) === s.focus ? { title: BODIES[s.focus].name, relativeTo: '—', distance: NaN, speed: NaN, extra: 'Center of the current frame.' } : readout(BODIES[s.focus].name, pos, 3 * s.focus, vel, 3 * s.focus, frame));
    const r = bestEstimate(s);
    if (r && trajectory) {
      if (scKept) ro.push({ title: 'Spacecraft', relativeTo: '—', distance: NaN, speed: NaN, extra: 'Replaying: the flight is not known this far yet.' });
      else if (scVisible) {
        const dom = dominantBody(t - r.plan.epoch);
        const di = bodyIndex(dom);
        const alt = Math.hypot(scState[0] - pos[3 * di], scState[1] - pos[3 * di + 1], scState[2] - pos[3 * di + 2]) - BODIES[di].refRadius;
        const vr = Math.hypot(scState[3] - vel[3 * di], scState[4] - vel[3 * di + 1], scState[5] - vel[3 * di + 2]);
        ro.push(readout('Spacecraft', scState, 0, scState, 3, frame, `${phaseAt(t)} · ${BODIES[di].name} ${fromSurface(alt, BODIES[di].id)}, ${vr.toFixed(0)} m/s`));
      } else {
        ro.push({ title: 'Spacecraft', relativeTo: '—', distance: NaN, speed: NaN, extra: `Not flying at this time (${fmtTime(0, 0)} to ${Number.isFinite(r.result.finalT) ? fmtTime(r.result.finalT - r.plan.epoch, 0) : '—'}).` });
      }
    }
    const avgChunk = metrics.chunkMs.length ? metrics.chunkMs.reduce((a, b) => a + b, 0) / metrics.chunkMs.length : 0;
    metrics.frameCpuMs = metrics.frameCpuMs * 0.95 + (performance.now() - cpu0) * 0.05;
    const st = replayClient.stats;
    hud.frame(
      ro,
      `${busyLabel()}${(1000 / metrics.frameIntervalMs).toFixed(0)} fps · frame CPU ${metrics.frameCpuMs.toFixed(2)} ms · ${eph.chunks().length} ephemeris chunks (${avgChunk.toFixed(0)} ms each)` +
        (st.runs ? ` · replay ${st.lastReplayMs.toFixed(0)} ms, edit→redraw ${metrics.redrawLatencyMs.toFixed(0)} ms` : '') +
        (metrics.errors.length ? ` · WORKER ERROR: ${metrics.errors[0]}` : ''),
    );
  }
  return unfinished();
}
/** Whether what moves by itself has more frames to draw, also at rest: the glow's last, or a map's fading in. */
const unfinished = (): boolean => glowShown || glowHold !== null || scene.visuals.fading;
applyGlow();
layout.start();
// A notice stands in the Mission window: it must not go unseen because that is closed.
const showNotice = () => { if (store.get().notice && !layout.isOpen('mission')) layout.openWindow('mission', false); };
store.subscribe((s, p) => { if (s.notice !== p.notice) showNotice(); });
showNotice();
loop.start(tick);

// For automated checks and debugging from the console.
Object.assign(window, {
  sendit: {
    store,
    timeline,
    scene,
    earthPole(t: number): number[] {
      const m = new Float64Array(9);
      bodyOrientation(earth, t, m);
      return [m[2], m[5], m[8]];
    },
    viewSettings,
    /** What the readouts say about the target (target.ts TargetNow); null: none is set. */
    target: () => readoutSource().target,
    /** The virtual orbit (virtual-map.ts), and the work done looking for the target's passes. */
    virtual,
    passStats: passFinder.stats,
    crossings: () => crossings,
    /** The locked labels: what each follows, its text, and where its point is on the screen. */
    locks: () => locks.map((l) => ({ ...l.lock, text: l.text, none: l.none, old: l.old, key: l.key, at: l.pos && scene.project(l.pos, 0, camera.position, lockP) ? { ...lockP } : null })),
    /** What the map draws (ahead.ts): the burns flown, the ignition where blue starts (absolute s), the coast's points, the flight. */
    ahead: () => {
      const s = store.get();
      const r = bestEstimate(s);
      return { k: s.ahead?.k ?? r?.plan.burns.length ?? null, tBurn: s.ahead ? s.ahead.plan.epoch + s.ahead.plan.burns[s.ahead.k].start : null, coast: s.ahead?.coast ? s.ahead.coast.length / REPLAY_SAMPLE_STRIDE : 0, flight: r };
    },
    band: () => bandShown,
    /** While a burn fires, the coast drawn if it shut down now (cut.ts): the burn, when (mission time), its samples and whether it has a band. */
    cut: () => { const c = cutShown(store.get()); return c && cutDraw ? { k: c.k, t: cutDraw.cut!.t, coast: cutDraw.cut!.coast, band: cutDraw.cut!.band } : null; },
    /** Paused: the coast drawn while a burn fires is exactly now's. */
    cutSettled: () => { const s = store.get(), c = cutShown(s); return firingBurn(s) === null || (!!c?.banded && cutDrawn() && Math.abs(c.t - nowMet(s)) < 1e-3); },
    pathShown: () => pathShown,
    /** The flight's line on the map (absolute s, points in the frame, burn arcs), and whether it or the nodes are still being worked out; `hold` keeps them so. */
    /** The flight as planned on the map (profile-map.ts): its marks and what drawing it costs. */
    profileMap,
    plannedShip: () => plannedShip(store.get()),
    /** The passed bodies' shadows (body-shadows.ts). */
    shadows: () => shadows.shown,
    pairs: () => passPairs(store.get()),
    lines: {
      hold: (what: 'path' | 'nodes' | null): void => { linesHeld = what; viewDirty = true; },
      pending: () => linesPending(),
      path: () => trajectoryPathCache,
      /** The way the burn being dragged slides along (burn-way.ts), and how many points of the coast without burn i there are (null: none). */
      way: () => (sliding === null ? null : wayLine?.path ?? null),
      coastOf: (i: number): number | null => { const c = ways?.plan === store.get().plan && ways.coasts.get(i); return c ? c.length / REPLAY_SAMPLE_STRIDE : null; },
      /** Where the spacecraft is drawn, in the frame, m. */
      craft: () => Array.from(scFrame),
      arcs: () => (trajectoryPathCache ? arcTimes : []),
      /** Vertices of the line sent to the graphics card so far. */
      sent: () => lineSegments.sent,
    },
    /** Whether the flight drawn is the current plan's (after a burn fires or a rewind, it is flown again), its line and nodes all there. */
    aheadSettled: () => flightSettled() && replayClient.idle && !trackingBehind() && !linesPending(),
    /** Whether the band of the flight drawn is there too, whole. */
    bandSettled: () => band?.of === lastFullReplay && !!band?.done && !bandDirty,
    /** How far from the estimate the craft can be at mission time `met`, m (null: known), and how far off the encounters can be (ahead.ts Spread). */
    positionSpread: (met: number) => positionSpread(store.get().spread, store.get().plan.epoch + met),
    encounters: () => store.get().spread?.encounters ?? null,
    /** The game clock, mission time (s). */
    now: (): number => nowMet(store.get()),
    togglePlay,
    toggleLook,
    /** Tests only: use these seeds (16 hex digits each) for the next burns that fire, then random ones again. */
    setSeeds(seeds: readonly string[]): void {
      const left = [...seeds];
      editor.seeds = () => left.shift() ?? randomSeed();
    },
    /**
     * Tests only: advance the clock to mission time `to` at once, firing the burns on the way exactly as playing
     * does, without waiting for the flight in between (so it does not see an early end). Every burn before `to` fires.
     */
    flyTo(to: number): void {
      for (let b = nextIgnition(store.get().plan); b !== null && b < to; b = nextIgnition(store.get().plan)) editor.ignite();
      const met = Math.max(nowMet(store.get()), Math.min(to, store.get().plan.duration));
      store.set({ now: met });
      lookAt(store.get().plan.epoch + met);
      saveSoon();
    },
    rewindTo,
    crossingLabel: () => crossingLabel,
    drawn: () => drawn,
    editor,
    camera,
    /** Rows of the current plotting frame's axes in ICRF (row-major 3x3); frame z is screen up. */
    frameAxes: (): number[] => Array.from(fs.axes),
    /** Client px of a body's center and of the end of its north pole axis (1.8 radii out, ICRF pole at the time cursor), or null. */
    poleOnScreen(body: string): { cx: number; cy: number; nx: number; ny: number } | null {
      const b = bodyIndex(body);
      const t = store.get().t;
      const m = new Float64Array(9);
      if (b < 0 || !Number.isFinite(bodyOrientation(b, t, m))) return null;
      const c = framePos.subarray(3 * b, 3 * b + 3);
      const R = 1.8 * BODIES[b].radius;
      const end = [0, 0, 0];
      // Pole tip in frame coordinates: center + R * (axes * pole).
      const a = fs.axes;
      const pz = [m[2], m[5], m[8]];
      for (let k = 0; k < 3; k++) end[k] = c[k] + R * (a[3 * k] * pz[0] + a[3 * k + 1] * pz[1] + a[3 * k + 2] * pz[2]);
      const rc = canvas.getBoundingClientRect();
      const p0 = { x: 0, y: 0 }, p1 = { x: 0, y: 0 };
      if (!scene.project(c, 0, camera.position, p0) || !scene.project(Float64Array.from(end), 0, camera.position, p1)) return null;
      return { cx: p0.x + rc.left, cy: p0.y + rc.top, nx: p1.x + rc.left, ny: p1.y + rc.top };
    },
    metrics,
    eph,
    pool,
    planner,
    replayStats: replayClient.stats,
    /** Rust core in the replay worker: runs, errors, the last error. */
    coreStats: replayClient.core,
    /** Core errors reported to the server (core-report.ts; sent from production builds only). */
    coreReports,
    /** The planner worker on the Rust core: propagations, errors. */
    coreFailure,
    plannerCoreStats: planner.coreStats,
    nodesOf: () => nodesOf(store.get().plan),
    /**
     * Tests only: replay without burn execution errors (#165), also for flown burns, from now on, and replay the current plan again. For
     * browser specs about something other than the errors (e.g. the planner's targeting); the leaderboard's verifier
     * always flies with the errors.
     */
    setExact(on: boolean): void {
      replayClient.setExact(on);
      planner.setExact(on);
      band = null;
      const s = store.get();
      if (errorCount(planErrors(s.plan)) === 0) replayClient.request(s.plan, s.missionId, nowMet(s));
    },
    /** The current plan's problems as messages (empty: replayable). A plan with errors is never replayed, so tests waiting for a settled replay check this first. */
    planErrors: (): string[] => { const e = planErrors(store.get().plan); return [...e.plan, ...[...e.burns].flatMap(([i, m]) => m.map((x) => `burns[${i}]: ${x}`)), ...[...e.separations].flatMap(([j, m]) => m.map((x) => `separations[${j}]: ${x}`))]; },
    ascentMetrics,
    orbit: () => orbitPanel.last,
    fmtTime: (t: number, d = 0) => fmtTime(t, d),
    setTimeMode,
    setDistanceMode,
    /** The current plan with these burns and separations, as nodes (tests re-enter a reference solution through the UI). */
    nodesOfBurns: (burns: MissionPlan['burns'], separations?: MissionPlan['separations']) => nodesOf({ ...store.get().plan, burns, ...(separations ? { separations } : {}) }).map((x) => ({ t: x.node.t, dv: x.node.dv, stage: x.stage })),
    shareUrl,
    layout,
    leaderboard,
    /** Frames actually rendered so far (render-on-demand check). */
    renders: () => renderCount,
    /** The orbit lines' glow: frames that only moved it, and a fixed wall time (s) to hold it at (null: run). */
    glow: { on: () => glowOn, frames: () => glowFrames, hold: (s: number | null): void => { glowHold = s; wake(); } },
    /** Whether the map rests (map-loop.ts): nothing moves and no animation frames are asked for. */
    atRest: () => loop.rest.atRest(performance.now()) && !unfinished(),
    /** Frames that only moved the Sun's prominences. */
    sunFrames: () => sunFrames,
    /** Map pick at a client point: the candidates (kinds, keys) and the winner by the precedence in pick.ts. */
    pickAt(x: number, y: number, touch = false, withBodies = true): { candidates: PickCandidate[]; winner: PickCandidate | null } {
      const candidates = candidatesAt(x, y, touch, withBodies);
      return { candidates, winner: pickTarget(candidates) };
    },
    /** Last double-click / double-tap focus pick (kind and key), for tests. */
    lastFocusPick: () => lastFocusPick,
    /** Screen position (client px) of a map label's anchor, or null if it is not drawn. */
    labelAt(key: string): { x: number; y: number; occluded: boolean } | null {
      const it = lastItems.find((i) => i.key === key);
      if (!it || !it.onScreen) return null;
      const rc = canvas.getBoundingClientRect();
      return { x: it.x + rc.left, y: it.y + rc.top, occluded: !!it.occluded };
    },
    /** Whether the trajectory point at mission time t is hidden behind a body. */
    occludedAt(tMission: number): boolean | null {
      const path = trajectoryPathCache;
      if (!path) return null;
      const t = store.get().plan.epoch + tMission;
      let best = 0;
      for (let i = 0; i < path.times.length; i++) if (Math.abs(path.times[i] - t) < Math.abs(path.times[best] - t)) best = i;
      return behindBody(path.points, 3 * best);
    },
    listedEvents: () => listed,
    /** The apsides marked on the map and why (apsides.ts). */
    apsides: () => apsisMarkers.map((m) => ({ key: m.key, t: m.t, why: m.why, text: m.text })),
    /** Segments of the faint line of the orbit as it was when the gizmo was grabbed (0: not drawn). */
    ghost: () => scene.ghostSegments,
    /** Sim seconds per real second at the current warp (the rate playback and J / K use), for tests. */
    warpRate: () => WARP_RATES[store.get().warpIndex],
    /** What a tap on a map label or marker does (labelPick), for tests. */
    pickLabel: (key: string) => labelPick(key),
    /** The maneuver gizmo's handle offsets from the node (px), in handle order, for tests. */
    gizmoSpots: () => gizmo.handleSpots.map((q) => ({ ...q })),
    /** The label layout's cluster radius in the last frame (px; 22 in touch mode, 7 with a mouse), and its clusters. */
    labelState: () => ({ clusterRadius: labels.clusterRadius, expanded: labels.expanded, clusters: lastLayout.filter((p) => p.clusterSize > 0).map((p) => ({ key: p.key, x: p.x, y: p.y, size: p.clusterSize })) }),
    /** Screen disc (client px) of a body this frame, or null. */
    bodyDisc: (id: string) => bodyDisc(BODIES.findIndex((b) => b.id === id)),
    bodies: BODIES.map((b) => b.id),
    frameKey: () => frameKey(store.get().frame, (i) => BODIES[i].id),
    /** Screen position of the drawn trajectory at mission time t (for tests clicking on it). */
    screenAt: (t: number, visibleOnly = false, between = false) => trajectoryScreenAt(t, visibleOnly, between),
    /** The same on the way of the burn being dragged. */
    wayAt: (t: number, visibleOnly = false) => (sliding === null ? null : wayScreenAt(sliding, t, visibleOnly)),
  },
});
