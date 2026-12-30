/**
 * The player-facing notice when the physics engine (the Rust core, WebAssembly)
 * does not load or fails. There is no other engine, so flights, chunks and the
 * planner stop; this banner says so plainly and offers a reload. Shown once per
 * page (the first message wins), at the top of the screen, wrapping on narrow
 * phones, with a full-size tap target. The caller also logs and reports it
 * (core-report.ts).
 */
let shown: HTMLElement | null = null;

/** The message shown, or null (for tests and window.sendit). */
export function coreFailure(): string | null {
  return shown?.dataset.message ?? null;
}

export function coreFailed(message: string): void {
  if (shown || typeof document === 'undefined') return;
  const el = document.createElement('div');
  el.className = 'core-failure';
  el.setAttribute('role', 'alert');
  el.dataset.message = message;
  const text = document.createElement('p');
  text.textContent = 'The physics engine could not run in this browser, so flights cannot be computed. Reloading the page usually fixes it; if not, try an up-to-date browser.';
  const detail = document.createElement('p');
  detail.className = 'core-failure-detail';
  detail.textContent = message;
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'ui-btn';
  reload.textContent = 'Reload';
  reload.addEventListener('click', () => location.reload());
  el.append(text, detail, reload);
  document.body.append(el);
  shown = el;
}
