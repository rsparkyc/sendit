/**
 * The app's own confirm and prompt: small modals in place of the browser's boxes, which the app never shows
 * (native-dialogs.test.ts). Escape, a click on the backdrop and Cancel all mean no; focus goes back to what
 * opened it. One at a time: a second question while one is open is answered no.
 *
 * Unlike the browser's boxes these do not stop the page, so the flight's clock is held while one is open
 * (asking(), main.ts): a flight must not run into a burn behind a question about its plan.
 */
import { el, modalBehavior } from './dom';

let current: HTMLDialogElement | null = null;
/** Is a question open? */
export const asking = (): boolean => current !== null;

const button = (text: string, primary = false) => el('button', { className: `ui-btn${primary ? ' primary' : ''}`, type: 'button', textContent: text });

/** Show a modal on top of whatever is open; resolves with what it was closed with ('' unless a button said otherwise). */
function openModal(title: string, content: Node[], actions: HTMLElement[], focus: HTMLElement, opener: HTMLElement | null): { root: HTMLDialogElement; closed: Promise<string> } {
  // Focusable itself, so that a click on its text does not send the next key to the page behind.
  const root = el('dialog', { className: 'ask', tabIndex: -1 }, el('h2', { id: 'ask-title', textContent: title }), ...content, el('div', { className: 'ask-actions' }, ...actions));
  root.setAttribute('aria-labelledby', 'ask-title');
  modalBehavior(root);
  root.addEventListener('keydown', (e) => {
    // Escape is taken here and not left to the browser: Chrome may close a modal underneath along with this one.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); root.close(); }
    // An Enter still held from opening it is no answer.
    else if (e.key === 'Enter' && e.repeat) e.preventDefault();
  });
  const back = opener ?? (document.activeElement as HTMLElement | null);
  const closed = new Promise<string>((done) => root.addEventListener('close', () => {
    root.remove();
    current = null;
    if (back?.isConnected) back.focus();
    done(root.returnValue);
  }));
  current = root;
  document.body.append(root);
  root.showModal();
  focus.focus();
  return { root, closed };
}

export interface Question {
  title: string;
  text: string;
  /** What the button that says yes does: "Discard plan", never "OK". */
  action: string;
  /** Gets the focus back; by default what has it now. */
  opener?: HTMLElement;
}

/** Ask before something is lost. The page runs on meanwhile: read what may have changed after the await. */
export async function ask(q: Question): Promise<boolean> {
  if (current) return false;
  const no = button('Cancel'), yes = button(q.action, true);
  const text = el('p', { id: 'ask-text', textContent: q.text });
  const { root, closed } = openModal(q.title, [text], [no, yes], yes, q.opener ?? null);
  root.setAttribute('role', 'alertdialog');
  root.setAttribute('aria-describedby', 'ask-text');
  no.onclick = () => root.close();
  yes.onclick = () => root.close('yes');
  return (await closed) === 'yes';
}

/** The share link to copy by hand, for when the browser refused the clipboard. */
export async function showShareLink(url: string, opener?: HTMLElement): Promise<void> {
  if (current) return;
  const field = el('input', { className: 'ui-input', type: 'text', readOnly: true, value: url, ariaLabel: 'Share link', spellcheck: false });
  const note = el('p', { className: 'ask-note', role: 'status', textContent: 'The browser did not let the app copy it.' });
  const close = button('Close'), copy = button('Copy', true);
  const { root, closed } = openModal('Share link', [field, note], [close, copy], field, opener ?? null);
  field.select();
  close.onclick = () => root.close();
  copy.onclick = async () => {
    field.focus();
    field.select();
    let ok = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      ok = document.execCommand('copy'); // works where the clipboard API is refused
    }
    note.textContent = ok ? 'Copied.' : 'Select the link and copy it.';
  };
  await closed;
}
