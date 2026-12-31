/**
 * Controls, their look and charts are made in one place each. What stands apart from that today is in
 * shared-controls.json, which may only shrink: more than it says fails here, and a higher number fails CI
 * (scripts/shared-controls-growth.mjs) until the owner allows it. README, "Shared controls".
 *
 *   pnpm vitest run test/shared-controls.test.ts                          check
 *   SHARED_CONTROLS=lower pnpm vitest run test/shared-controls.test.ts    after a cleanup: bring the numbers down
 */
import { describe, expect, it } from 'vitest';
import { compare, controlsIn, explain, format, LOOK, lowered, missingOnPage, PAGE, readSources, RECORDS, scan, scanCss, scanHtml, scanTs, WHAT_TO_DO, type Kind, type Records } from './helpers/shared-controls';

const FS = 'node:fs', GROWTH = '../scripts/shared-controls-growth.mjs'; // not literals: the app's tsconfig has no Node types
const fs = (await import(/* @vite-ignore */ FS)) as { readFileSync(f: string, e: string): string; writeFileSync(f: string, t: string): void };
const { growth } = (await import(/* @vite-ignore */ GROWTH)) as { growth(base: Partial<Records>, head: Partial<Records>, was?: Record<string, string>): string[] };
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

const LOWER = 'SHARED_CONTROLS=lower pnpm vitest run test/shared-controls.test.ts';
const sources = await readSources();
const read = () => JSON.parse(fs.readFileSync(RECORDS, 'utf8')) as Records;

describe('the app', () => {
  const found = scan(sources, read());
  if (env.SHARED_CONTROLS === 'lower') fs.writeFileSync(RECORDS, format(lowered(found, read())));
  const records = read();
  const { above, below } = compare(found, records);

  it('makes no control, look or chart of its own beside the shared ones', () => {
    if (above.length) expect.fail(`Made beside the shared controls:\n\n${above.join('\n\n')}\n\n${WHAT_TO_DO}`);
  });

  it('has the numbers brought down after a cleanup', () => {
    if (!below.length) return;
    const text = `${RECORDS} allows more than there is:\n  ${below.join('\n  ')}\nBring it down, so that nothing new takes the place:\n  ${LOWER}\n(Not your file? Two merged PRs can each have taken one away. Bring it down all the same.)`;
    // Two such PRs, each green, merge without a conflict: that must not turn main red and hold up its deploy.
    if (env.GITHUB_EVENT_NAME === 'push') console.warn(`::warning::${text.replace(/\n\s*/g, ' ')}`);
    else expect.fail(text);
  });

  it('shows every shared control on /controls.html', () => {
    const missing = missingOnPage(sources, records);
    const not = missing.filter((m) => !(m.name in records.notOnPage)).map((m) => m.text);
    if (not.length) expect.fail(`${not.join('\n')}\nShow it in ${PAGE}, live, with when to use it: that page is where the next one looks before making another. (Not a control? Then do not export it from a shared module.)`);
    expect(Object.keys(records.notOnPage).filter((n) => !missing.some((m) => m.name === n)), `on the page now, or gone: take it out of "notOnPage" in ${RECORDS}`).toEqual([]);
  });

  it('has every listed file', () => {
    const listed = [...Object.keys(records.sharedModules), ...Object.keys(records.chartModules), ...Object.keys(records.exceptions)];
    expect(listed.filter((f) => !(f in sources)), `gone or renamed: say so in ${RECORDS}`).toEqual([]);
    expect(listed).toContain('src/app/dom.ts');
    expect(sources[LOOK]).toContain('.ui-btn');
  });
});

describe('the check itself', () => {
  const ts = (code: string): Kind[] => scanTs('src/app/x.ts', code).found.map((f) => f.kind);

  it('sees a control made by hand', () => {
    const cases: [string, Kind][] = [
      ["el('button', { className: 'ui-btn' })", 'button'],
      ["document.createElement('button')", 'button'],
      ["import { el as make } from './dom'; make('button')", 'button'],
      ["el(open ? 'button' : 'div', {})", 'button'],
      ['document.createElement(tag)', 'button'],
      ["el('input', { type: 'submit' })", 'button'],
      ['x.innerHTML = `<b>${n}</b><button type="button">Go</button>`', 'button'],
      ["el('input', { type: 'checkbox', className: 'ui-check' })", 'checkbox'],
      ["el('input', { type: 'range' })", 'slider'],
      ["el('input', { type: 'number', className: 'ui-input' })", 'number'],
      ["el('input', { type: 'text', className: 'ui-input', inputMode: 'decimal' })", 'number'],
      ["el('input', { type: 'datetime-local', className: 'ui-input' })", 'date'],
      ["el('input')", 'text'],
      ["el('textarea', { className: 'ui-input' })", 'text'],
      ["el('select', { className: 'my-select' })", 'select'],
      ["'<select><option>a</option></select>'", 'select'],
      ["el('details', { className: 'ui-fold' })", 'fold'],
      ["el('dialog')", 'dialog'],
      ["el('div', { role: 'button', tabIndex: 0 })", 'role'],
      ["e.setAttribute('role', 'switch')", 'role'],
      ["'<span role=\"slider\"></span>'", 'role'],
    ];
    for (const [code, kind] of cases) expect(ts(code), code).toEqual([kind]);
  });

  it('sees a chart, and a plot zoomed, elsewhere', () => {
    for (const code of ["el('canvas')", "c.getContext('2d')", 'new OffscreenCanvas(1, 1)', "document.createElementNS(NS, 'svg')", '`<svg viewBox="0 0 ${w} ${h}">${body}</svg>`', '\'<svg viewBox="0 0 400 200"></svg>\'', '`<path d="${d}"/>`', "'<path d=\"' + d + '\"/>'"]) expect(ts(code), code).toEqual(['drawing']);
    for (const code of ["e.addEventListener('wheel', f)", "for (const t of ['pointerdown', 'wheel']) e.addEventListener(t, f)", 'e.onwheel = f', "import { wheelFactor } from './plot-zoom'"]) expect(ts(code), code).toEqual(['wheel']);
  });

  it('leaves alone what is right, or is none', () => {
    for (const code of [
      "button('Go', go, 'primary')", 'checkbox({ checked: true })',
      "el('select', { className: 'ui-input', title: 'Body' })", "el('select', { className: `ui-input ${wide ? 'wide' : ''}` })",
      "el('input', { type: 'text', className: 'ui-input' })", "el('input', { type: 'search', className: 'ui-input find' })",
      "// el('button')\n/* <button> */", "type T = 'button' | 'wheel'; let e: HTMLButtonElement", "e.closest('button, select')", "root.querySelector('button')",
      "const s = 'button, [role=\"button\"], summary'", "el('div', { role: 'status' })", "e.setAttribute('role', 'group')",
      '\'<svg viewBox="0 0 16 16" width="16"><path d="M2 6V2h4"/></svg>\'', '`<svg viewBox="0 0 24 24"><path d="${d}"/></svg>`', "['<circle cx=\"12\" cy=\"12\" r=\"5\"/>']",
      "e.removeEventListener('wheel', f)", "history.leave(v, 'wheel')", "el('b', { textContent: 'button' })", 'el(0, 1)',
    ]) expect(ts(code), code).toEqual([]);
  });

  it('sees a stylesheet say how a control looks, and lets it place one', () => {
    const own = new Set(['my-go']);
    for (const css of ['.x button { color: red; }', '.x > .ui-btn:hover { background: #333; }', '.x > .ui-entry { padding: 9px; }', '.ui-clock { color: red }', 'select { border: 0 }', ':is(.a, .ui-input) { width: 3em; padding: 1px; }', '.x > summary::before { content: "+"; }', '@media (max-width: 9px) { .btn { font-size: 9px; } }', '.my-go { border-radius: 9px; }', '[role="tab"] { color: red }', 'input[type="range"] { accent-color: red }']) expect(scanCss('src/app/x.css', css, own).length, css).toBe(1);
    for (const css of ['.x .ui-btn { margin-left: auto; width: 100%; flex: 1; }', '.x button + span { color: red; }', '.x:has(button) { color: red; }', '.x:not(.ui-btn) { color: red; }', '/* button { color: red } */', '.button-row { color: red }', '.x { user-select: none; color: red }', 'button b { color: red }']) expect(scanCss('src/app/x.css', css, own), css).toEqual([]);
    expect(scanTs('src/app/x.ts', "button('Go', go, 'small my-go')").classes).toContain('my-go');
    for (const make of ["entryButton([], go, 'my-go')", "clockButton('', go, 'my-go')"]) expect(scanTs('src/app/x.ts', make).classes, make).toEqual(['my-go']);
  });

  it('reads pages too, and says where', () => {
    expect(scanHtml('x.html', '<style>\n.a { color: red }\nbutton { color: red }\n</style>\n<!-- <button> -->\n<button>Go</button>').map((f) => `${f.line} ${f.kind}`)).toEqual(['3 look', '6 button']);
    const [f] = scanTs('src/app/x.ts', "// ⠿ ▸ 🚀\nconst a = '✕';\nel('button');").found;
    expect(explain(f)).toBe("src/app/x.ts:3: el('button')\n    Use instead: button(text, onClick, cls) in src/app/dom.ts (buttonHtml in a string); entryButton() for an entry of a list, clockButton() for a clock; a few choices side by side: a .ui-seg, as StepChoice in src/app/tuner.ts.");
  });

  const some = (n: number): Records => ({ sharedModules: { 'src/app/dom.ts': '' }, chartModules: { 'src/app/plot.ts': { draws: 'a plot', drawing: 1 } }, notOnPage: {}, exceptions: { 'src/app/a.ts': { button: { n, why: 'to clean up' } } } });

  it('holds each file to its number, from above and below', () => {
    const app = { 'src/app/dom.ts': "el('button')", 'src/app/a.ts': "el('button'); el('button');", 'src/app/plot.ts': "el('canvas')", [PAGE]: "el('button')" };
    const against = (r: Records) => { const { above, below } = compare(scan(app, r), r); return [above.length, below.length]; };
    expect(against(some(2))).toEqual([0, 0]);
    expect(against(some(1))).toEqual([1, 0]);
    expect(against(some(3))).toEqual([0, 1]);
    expect(against({ ...some(2), chartModules: {} })).toEqual([1, 0]);
    expect(compare(scan(app, some(1)), some(1)).above[0]).toContain('src/app/a.ts:1: ');
    // Brought down, never up.
    expect(lowered(scan(app, some(3)), some(3))).toEqual(some(2));
    expect(lowered(scan(app, some(1)), some(1))).toEqual(some(1));
    expect(lowered([], some(1)).exceptions).toEqual({});
    expect(JSON.parse(format(some(2)))).toEqual(some(2));
  });

  it('asks for a shared control that is not on the page', () => {
    const dom = "export function el() {}\nexport function knob(): HTMLElement { return el('i'); }\nexport class Dial {}\nexport abstract class Base {}\nexport const esc = (s: string) => s;\nconst inner = () => el('i');\nexport function show() { inner(); }";
    expect(controlsIn('d.ts', dom).map((c) => c.name)).toEqual(['knob', 'Dial', 'show']);
    const missing = (page: string, css = '') => missingOnPage({ 'd.ts': dom, [PAGE]: page, [LOOK]: css }, { sharedModules: { 'd.ts': '' } }).map((m) => m.name);
    expect(missing("import { knob, Dial, show } from 'd'; knob(); show();")).toEqual(['Dial']);
    expect(missing("knob(); show(); new Dial(); el('i', { className: 'ui-a' })", '.ui-a, .ui-b { color: red }')).toEqual(['ui-b']);
  });

  it('counts as growth whatever allows more than before', () => {
    expect(growth(some(2), some(2))).toEqual([]);
    expect(growth(some(2), some(1))).toEqual([]);
    expect(growth(some(2), some(3))).toEqual(['src/app/a.ts: 3 of kind "button", 2 before']);
    expect(growth({}, some(1))).toHaveLength(4);
    expect(growth(some(2), { ...some(2), chartModules: { 'src/app/plot.ts': { draws: 'two plots', drawing: 2 } } })).toHaveLength(1);
    expect(growth(some(2), { ...some(2), sharedModules: { 'src/app/dom.ts': '', 'src/app/mine.ts': '' } })).toHaveLength(1);
    expect(growth(some(2), { ...some(2), notOnPage: { knob: '' } })).toHaveLength(1);
    const moved = { ...some(2), exceptions: { 'src/app/b.ts': some(2).exceptions['src/app/a.ts'] } };
    expect(growth(some(2), moved)).toHaveLength(1);
    expect(growth(some(2), moved, { 'src/app/b.ts': 'src/app/a.ts' })).toEqual([]);
  });
});
