/**
 * The room of a map of orbits (pass-map.ts) in a tab of the planner, the same for the Flyby chain and a tour of moons: the map in a
 * strip over the part that scrolls (`.pl-scroll`), with what was found beside it in a wide window and at its place in that part in a
 * narrow one. Enlarged, the map is as large as the tab but for the start of what follows it, and scrolls away with all the rest, what
 * was found included: one thing scrolls. The sizes are in planner.css ("Enlarged").
 */
export interface MapRoomParts {
  /** The tab: has the class `beside` while what was found is there. */
  root: HTMLElement;
  /** Holds the map, right before the part that scrolls. */
  strip: HTMLElement;
  /** What was found: where it goes beside the map, and what it stands before else. */
  found: HTMLElement;
  beside: HTMLElement;
  before: Element;
  /** The least size of the tab with room for it beside the map, px. */
  least: { w: number; h: number };
}

export class MapRoom {
  private wide = false;
  /** Where the part under the map, and what is beside it, were scrolled to when it was enlarged. */
  private under = 0;
  private aside = 0;
  /** Where the map enlarged and all under it was last scrolled to. */
  private at = 0;

  constructor(private readonly parts: MapRoomParts) {
    const { root, least } = parts;
    this.over.addEventListener('scroll', () => { if (this.big && this.over.clientHeight) this.at = this.over.scrollTop; }, { passive: true });
    new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      // (0: another tab is shown.)
      if (width === 0) return;
      this.wide = width >= least.w && height > least.h;
      this.arrange();
    }).observe(root);
  }

  get big(): boolean {
    return this.parts.strip.classList.contains('big');
  }

  /** Large, from its top; small again, the rest is where it was scrolled to. */
  enlarge(on: boolean): void {
    if (on === this.big) return;
    const { strip, found } = this.parts;
    if (on) [this.under, this.aside] = [this.body.scrollTop, found.scrollTop];
    strip.classList.toggle('big', on);
    this.arrange();
    this.at = this.over.scrollTop = 0;
    if (!on) [this.body.scrollTop, found.scrollTop] = [this.under, this.aside];
  }

  /** What scrolls the part under the map: itself, or the map with it (enlarged, or in a very low window). */
  get scroller(): HTMLElement {
    return getComputedStyle(this.body).overflowY === 'visible' ? this.over : this.body;
  }

  /** The tab is shown again. (Chromium comes back up to some lines off, with what is above laid out anew, and an element that was taken out of the page at its top.) */
  back(): void {
    if (this.big) this.over.scrollTop = this.at;
  }

  private get over(): HTMLElement {
    return this.parts.strip.parentElement!;
  }

  private get body(): HTMLElement {
    return this.over.querySelector<HTMLElement>(':scope > .pl-scroll')!;
  }

  /** One element, moved, with its scroll position and focus. */
  private arrange(): void {
    const { root, found, beside, before } = this.parts;
    const on = this.wide && !this.big;
    if (on === (found.parentElement === beside)) return;
    const focus = found.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const top = found.scrollTop;
    root.classList.toggle('beside', on);
    if (on) beside.append(found);
    else before.before(found);
    found.scrollTop = top;
    focus?.focus({ preventScroll: true });
  }
}
