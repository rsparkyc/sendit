/**
 * The leaderboard's identity key, for the Settings window: show, copy, or go on
 * with one from another browser. The key itself is the client's
 * (src/leaderboard/client.ts), which is loaded, and makes one if there is none,
 * only when a button here is pressed.
 */
import { ask } from './ask-dialog';
import { button, el, note } from './dom';
import { loadClient } from './leaderboard-layer';

export class IdentityKey {
  readonly rows: readonly HTMLElement[];
  private readonly out = el('input', { type: 'text', readOnly: true, className: 'ui-input lb-secret', ariaLabel: 'Your identity key', placeholder: 'Hidden', spellcheck: false });
  private readonly inp = el('input', { type: 'text', placeholder: 'Paste a key from another browser', className: 'ui-input lb-import', ariaLabel: 'Identity key to import', spellcheck: false, autocomplete: 'off' });
  private readonly msg = note('hint', '', '', { role: 'status' });

  constructor() {
    const { out, inp, msg } = this;
    const show = button('Show key', async () => {
      const k = (await loadClient()).exportSecret();
      if (this.reveal(k)) out.select();
    });
    const copy = button('Copy', async () => {
      const k = (await loadClient()).exportSecret();
      const shown = this.reveal(k);
      try {
        await navigator.clipboard.writeText(k);
        if (shown) msg.textContent = 'Copied.';
      } catch {
        if (!shown) return;
        out.select();
        msg.textContent = 'Select the key and copy it.';
      }
    });
    const use = button('Use this key', async () => {
      const key = inp.value;
      if (!key.trim()) return;
      if (!(await ask({ title: 'Switch to this key?', text: 'Entries made with your current key stay theirs; export it first if you want to keep them.', action: 'Switch key', opener: use }))) return;
      const ok = (await loadClient()).importSecret(key);
      msg.textContent = ok ? '✓ Key imported: you are now that player.' : '⚠ That is not a valid key.';
      // (What was shown is not the key in use any more.)
      if (ok) inp.value = out.value = '';
    });
    this.rows = [
      note('hint', ['Your entries belong to a secret key kept in this browser. ', el('b', { textContent: 'Losing it means losing ownership of your entries' }), ': they stay on the board, but you can no longer improve them. Copy it to keep it safe or to use another device, and treat it like a password.']),
      el('div', { className: 'row identity' }, out, show, copy),
      el('div', { className: 'row identity' }, inp, use),
      msg,
    ];
  }

  /** Show the key, unless the window has been closed meanwhile. */
  private reveal(key: string): boolean {
    if (!this.out.isConnected) return false;
    this.out.value = key;
    return true;
  }

  /** The window has been closed: nothing of a key is left in it. */
  hide(): void {
    this.out.value = this.inp.value = this.msg.textContent = '';
  }
}
