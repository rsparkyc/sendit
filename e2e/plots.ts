/** The planner's porkchop plots (src/app/porkchop-plot.ts) as the specs see them: 'transfer', 'leg-1', 'leg-2', ... */
import type { Locator, Page } from './test';

export const canvasOf = (page: Page, name: string): Locator => page.locator(`.pl-plot[data-plot="${name}"] .pl-canvas`);

/** A plot's axes (first and last value), its plotting area and its dot on the page, and what a px is worth. */
export const plotState = (page: Page, name: string) => page.evaluate((name) => {
  const { chart, chainUi } = (window as any).sendit.planner;
  const p = [chart, ...chainUi.plots].find((q: any) => q.root.dataset.plot === name);
  const r = p.canvas.getBoundingClientRect();
  const { w, h } = p.geom();
  const dot = p.canvas.dataset.dot?.split(',').map(Number);
  const flat = (v: any): number[] => [...v.x, ...v.y];
  return {
    view: flat(p.view), goal: flat(p.goal), resting: !p.gliding as boolean,
    area: { x: r.left + p.pad.l, y: r.top + p.pad.t, w, h } as { x: number; y: number; w: number; h: number },
    dot: dot ? { x: r.left + dot[0], y: r.top + dot[1] } as { x: number; y: number } : null,
    px: [(p.view.x[1] - p.view.x[0]) / w, (p.view.y[1] - p.view.y[0]) / h],
  };
}, name);
export type PlotState = Awaited<ReturnType<typeof plotState>>;

/** Whole CSS px (a wheel event says no more) at a fraction of the plotting area, from its top left. */
export const spot = ({ area: a }: PlotState, u: number, v: number) => ({ x: Math.round(a.x + u * a.w), y: Math.round(a.y + v * a.h) });
/** The axes' values at a place on the page. */
export const valueAt = (s: PlotState, at: { x: number; y: number }) => ({
  x: s.view[0] + (at.x - s.area.x) * s.px[0],
  y: s.view[2] + (s.area.y + s.area.h - at.y) * s.px[1],
});
/** The key that goes with the wheel and a drag on this platform. */
export const plotKey = (page: Page): Promise<'Meta' | 'Control'> => page.evaluate(() => (/Mac/.test(navigator.platform) ? 'Meta' : 'Control'));
