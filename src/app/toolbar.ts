/**
 * The toolbar: one button per window, in groups. A press opens the window; a
 * press while it is open closes it, unless another window covers it: then it
 * comes to front first. The last button puts the windows back in order.
 */
import { el } from './dom';
import { onTap } from './tap';

export interface Tool {
  /** The window's key. */
  id: string;
  label: string;
  /** What is in it (tooltip). */
  title: string;
  /** SVG path in a 24 px box. */
  icon: string;
  /** Tools of one group stand together. */
  group: string;
  /** Opens it (default: the window's own open). */
  open?(): void;
}

export interface ToolbarHooks {
  isOpen(id: string): boolean;
  isBuried(id: string): boolean;
  open(id: string): void;
  close(id: string): void;
  tidy(): void;
}

const svg = (d: string) => {
  const t = el('span', { className: 'tool-icon' });
  t.setAttribute('aria-hidden', 'true');
  t.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  return t;
};

export class Toolbar {
  readonly root = el('nav', { className: 'toolbar', ariaLabel: 'Windows' });
  private readonly tools: { tool: Tool; button: HTMLButtonElement }[] = [];
  private readonly tidyBtn: HTMLButtonElement;

  constructor(private readonly hooks: ToolbarHooks) {
    this.tidyBtn = this.button('Tidy up', 'Close the extra windows and put the rest back where they start', 'M4 5h7v6H4zM15 5h5M15 9h5M4 15h16M4 19h10', () => hooks.tidy());
    this.tidyBtn.classList.add('tool-tidy', 'apart');
    this.root.append(this.tidyBtn);
    // Up and down move along it; Tab gets in and out as anywhere else.
    this.root.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); // the button's, not the map's shortcut
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      const all = [...this.root.querySelectorAll('button')];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      if (!step || i < 0) return;
      e.preventDefault();
      all[(i + step + all.length) % all.length].focus();
    });
  }

  private button(label: string, title: string, icon: string, act: () => void): HTMLButtonElement {
    const b = el('button', { className: 'tool', type: 'button', title }, svg(icon), el('span', { className: 'tool-label', textContent: label }));
    b.setAttribute('aria-label', label);
    onTap(b, (e) => {
      act();
      // After a press with the pointer the keyboard goes on being the map's (Space plays).
      if ((e as MouseEvent).detail > 0 && document.activeElement === b) b.blur();
    });
    return b;
  }

  add(tool: Tool): void {
    const { hooks } = this;
    const button = this.button(tool.label, tool.title, tool.icon, () => {
      if (hooks.isOpen(tool.id) && !hooks.isBuried(tool.id)) hooks.close(tool.id);
      else hooks.open(tool.id);
    });
    button.dataset.window = tool.id;
    const last = this.tools.at(-1)?.tool;
    if (last && last.group !== tool.group) button.classList.add('apart');
    this.tools.push({ tool, button });
    this.tidyBtn.before(button);
    this.sync();
  }

  opener(id: string): (() => void) | undefined {
    return this.tools.find((t) => t.tool.id === id)?.tool.open;
  }

  /** Show which windows are open. */
  sync(): void {
    for (const { tool, button } of this.tools) button.setAttribute('aria-pressed', String(this.hooks.isOpen(tool.id)));
  }
}
