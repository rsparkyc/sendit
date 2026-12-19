/**
 * Reordering the Flyby chain tab's stop cards by their grips: drag with the
 * pointer, or arrow keys while a grip has focus. The stop takes the place of
 * the card it is dropped on; chain-editor.ts does the reordering.
 */

/** A press that moves less than this (CSS px) is a click, not a drag. */
const SLOP = 4;
/** Farther than this from every card (CSS px) there is nowhere to drop. */
const REACH = 60;

interface Box { left: number; top: number; right: number; bottom: number }

/** The card a stop dragged to (x, y) lands on: the nearest one, or -1 when all are out of reach. */
export function dropTarget(cards: readonly Box[], x: number, y: number): number {
  let at = -1;
  let dist = REACH;
  cards.forEach((r, i) => {
    const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    if (d <= dist && (at < 0 || d < dist)) {
      at = i;
      dist = d;
    }
  });
  return at;
}

/** Let `grip` move card `from` of `list` (its children are the cards, in order). `move` is called once, with the new place. */
export function stopDrag(list: HTMLElement, grip: HTMLElement, from: number, move: (to: number) => void): void {
  let drag: { id: number; x: number; y: number; left: number; top: number; moving: boolean; to: number } | null = null;
  const cards = () => [...list.children] as HTMLElement[];
  const unmark = () => {
    for (const c of cards()) delete c.dataset.drop;
  };

  const track = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < SLOP) return;
    const all = cards();
    const card = all[from];
    if (!drag.moving) {
      drag.moving = true;
      card.classList.add('dragging');
    }
    // The page may scroll during the drag: the card stays under the pointer.
    const at = list.getBoundingClientRect();
    card.style.translate = `${e.clientX - drag.x - (at.left - drag.left)}px ${e.clientY - drag.y - (at.top - drag.top)}px`;
    // Where the cards sit in the layout; the dragged one's shift does not count.
    const boxes = all.map((c) => {
      const left = at.left + list.clientLeft + c.offsetLeft;
      const top = at.top + list.clientTop + c.offsetTop;
      return { left, top, right: left + c.offsetWidth, bottom: top + c.offsetHeight };
    });
    drag.to = dropTarget(boxes, e.clientX, e.clientY);
    unmark();
    if (drag.to < 0 || drag.to === from) return;
    const column = boxes.every((b) => b.left === boxes[0].left);
    all[drag.to].dataset.drop = drag.to > from ? (column ? 'below' : 'after') : column ? 'above' : 'before';
  };

  const stop = (drop: boolean) => {
    if (!drag) return;
    const { id, moving, to } = drag;
    drag = null;
    window.removeEventListener('keydown', key, true);
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    unmark();
    const card = cards()[from];
    card?.classList.remove('dragging');
    card?.style.removeProperty('translate');
    if (drop && moving && to >= 0 && to !== from) move(to);
  };

  // Ahead of the planner's own Escape (which closes it); no other key acts on the chain in mid-drag.
  const key = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') stop(false);
  };

  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    const at = list.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: at.left, top: at.top, moving: false, to: -1 };
    grip.setPointerCapture(e.pointerId);
    window.addEventListener('keydown', key, true);
  });
  grip.addEventListener('pointermove', track);
  grip.addEventListener('pointerup', (e) => {
    track(e);
    stop(true);
  });
  grip.addEventListener('pointercancel', () => stop(false));
  grip.addEventListener('lostpointercapture', () => stop(false));
  grip.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const to = { ArrowLeft: from - 1, ArrowUp: from - 1, ArrowRight: from + 1, ArrowDown: from + 1, Home: 0, End: list.children.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (to >= 0 && to < list.children.length && to !== from) move(to);
  });
}
