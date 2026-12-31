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
    this.over.addEventListener('scroll', () => {
      if (!this.big || !this.over.clientHeight) return;
      this.at = this.over.scrollTop;
      this.hold(this.at);
    }, { passive: true });
    new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      // (0: another tab is shown.)
      if (width === 0) return;
      this.wide = width >= least.w && height > least.h;
      if (this.big) this.keep(() => this.arrange());
      else this.arrange();
    }).observe(root);
    new ResizeObserver(() => this.bar()).observe(this.over);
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
    this.pin(false);
    this.body.style.minHeight = '';
    this.at = this.over.scrollTop = 0;
    this.bar();
    if (!on) [this.body.scrollTop, found.scrollTop] = [this.under, this.aside];
  }

  /** What scrolls the part under the map: itself, or the map with it (enlarged, or in a very low window). */
  get scroller(): HTMLElement {
    return getComputedStyle(this.body).overflowY === 'visible' ? this.over : this.body;
  }

  /** Draws anew what is under the map, with what scrolls it staying where it is, whatever comes and goes above and below. */
  keep(redraw: () => void): void {
    const { scroller } = this;
    const top = scroller.scrollTop;
    redraw();
    if (this.big) {
      this.pin(true);
      this.hold(top);
    }
    if (scroller.scrollTop !== top) scroller.scrollTop = top;
  }

  /**
   * Scrolled to `top`, the part under the enlarged map goes down to the end of what is in view at the least. What is worked out again is
   * gone for a while (a tour's list of passes, a chain's plots), and with less there a browser would scroll up to the end there is, and
   * not back when the rest has come. (The room this can leave under it goes when it is scrolled up.)
   */
  private hold(top: number): void {
    const { over, body } = this;
    const from = body.getBoundingClientRect().top - over.getBoundingClientRect().top + over.scrollTop;
    // (Rounded up: a pixel less each time would let it creep.)
    body.style.minHeight = `${Math.max(0, Math.ceil(top + over.clientHeight - from))}px`;
  }

  /**
   * The enlarged map is no lower than it is now. (Where its words need more than its least height, Safari lays it out at that height
   * first, with less to scroll for that moment, and scrolls up by the difference.)
   */
  private pin(on: boolean): void {
    const { strip } = this.parts;
    strip.style.minHeight = '';
    if (on) strip.style.minHeight = `max(${getComputedStyle(strip).minHeight}, ${strip.getBoundingClientRect().height}px)`;
  }

  /**
   * While the map is enlarged a progress bar lies over the end of what is in view, right above the footer (planner.css). Over the tab, as
   * else, it would make it lower: the map, the plots, and so the place scrolled to, would change as it comes and again as it goes.
   */
  private bar(): void {
    const planner = this.parts.root.closest<HTMLElement>('.pl-root');
    if (!planner || !this.big || !this.over.clientHeight) return;
    planner.style.setProperty('--bar-bottom', `${planner.getBoundingClientRect().bottom - this.over.getBoundingClientRect().bottom}px`);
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
