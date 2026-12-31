/**
 * The shared-controls rule: what test/shared-controls.test.ts looks for in the sources, so that a control, its look
 * or a chart is made in one place. What stands today is recorded in test/shared-controls.json, and may only shrink.
 *
 * TypeScript is read with Vite's own parser (typescript 7 has none to call), so a comment or a type is no finding.
 */
import { parseSync } from 'vite';

export type Kind = 'button' | 'checkbox' | 'slider' | 'number' | 'date' | 'text' | 'select' | 'fold' | 'dialog' | 'role' | 'look' | 'drawing' | 'wheel';

export interface Finding { kind: Kind; file: string; line: number; what: string }

interface Count { n: number; why: string }
/** test/shared-controls.json. */
export interface Records {
  /** The modules controls are made in. Every control they export is shown on /controls.html, but for `notOnPage`. */
  sharedModules: Record<string, string>;
  /** The modules charts are drawn in, with how many drawings (and handlers of the wheel) each has. */
  chartModules: Record<string, { draws: string; drawing?: number; wheel?: number }>;
  notOnPage: Record<string, string>;
  exceptions: Record<string, Partial<Record<Kind, Count>>>;
}

export const RECORDS = 'test/shared-controls.json';
/** The one stylesheet that says how a control looks, and the page that shows them all. */
export const LOOK = 'src/app/window.css';
export const PAGE = 'src/controls/page.ts';

const EXTEND = 'If none fits, extend the shared one, and show what is new in src/controls/page.ts.';
/** What to use instead, and where it is. */
export const INSTEAD: Record<Kind, string> = {
  button: 'button(text, onClick, cls) in src/app/dom.ts (buttonHtml in a string); entryButton() for an entry of a list, clockButton() for a clock; a few choices side by side: a .ui-seg, as StepChoice in src/app/tuner.ts',
  checkbox: 'checkbox({ … }) and checkRow(box, text) in src/app/dom.ts',
  slider: 'slider() in src/app/dom.ts, with sliderRow() where its value stands beside it; NumberField in src/app/number-field.ts where the exact number matters',
  number: 'new NumberField({ … }) in src/app/number-field.ts (compact: true for its box alone)',
  date: 'new TimeField({ … }) in src/app/time-field.ts for a point in time, new DurationField({ … }) in src/app/duration-field.ts for a length of time',
  text: "for words, el('input', { type: 'text', className: 'ui-input' }) (or type 'search'); for a number NumberField (src/app/number-field.ts), for a time TimeField or DurationField",
  select: "el('select', { className: 'ui-input' }): the class gives it the shared look, and src/app/select-list.ts its list",
  fold: 'keptFold() or panelFold() in src/app/folds.ts, or fold() in src/app/dom.ts',
  dialog: 'ask() in src/app/ask-dialog.ts for a question, showPopover() in src/app/popover.ts, or layout.addWindow() in src/app/layout.ts for a window',
  role: 'a real control, not an element with the role of one: button() or checkbox() in src/app/dom.ts, NumberField in src/app/number-field.ts',
  look: `the ui- classes and variables of ${LOOK}, the one place that says how a control looks. Another stylesheet may only place it (width, margin, flex, grid, position)`,
  drawing: `the chart modules listed in ${RECORDS} ("chartModules"): the porkchop is src/app/porkchop-plot.ts, the pass map (Tisserand) src/app/pass-map-view.ts, the chain's map and a flyby src/app/flyby-view.ts`,
  wheel: "PorkchopPlot in src/app/porkchop-plot.ts, which zooms by src/app/plot-zoom.ts; the map's wheel is src/app/map-input.ts",
};

export function explain(f: Finding): string {
  return `${f.file}:${f.line}: ${f.what}\n    Use instead: ${INSTEAD[f.kind]}.`;
}

export const WHAT_TO_DO = `/controls.html (pnpm dev) shows every shared control, live, with when to use it. ${EXTEND}
If that cannot work either, ask the owner for an exception: a higher number in ${RECORDS} fails CI until the owner puts the label "ui-exception" on the PR. Agents never add that label.`;

// ---- TypeScript -------------------------------------------------------------------------------------------------

interface Node { type: string; start: number; end: number; [key: string]: unknown }
const isNode = (x: unknown): x is Node => typeof x === 'object' && x !== null && typeof (x as Node).type === 'string';

function walk(n: Node, see: (n: Node) => void): void {
  see(n);
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) { for (const x of v) if (isNode(x)) walk(x, see); } else if (isNode(v)) walk(v, see);
  }
}

function parse(file: string, code: string): Node {
  const { program, errors } = parseSync(file, code);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  return program as unknown as Node;
}

const nameOf = (n: unknown): string => (!isNode(n) ? '' : n.type === 'Identifier' ? String(n.name) : n.type === 'Literal' ? String(n.value) : '');
/** What is called: `el`, or `createElement` of anything. */
const calleeOf = (n: Node): string => { const c = n.callee as Node; return c.type === 'MemberExpression' ? nameOf(c.property) : nameOf(c); };

/** The texts an expression can be: 'a', x ? 'a' : 'b', `a ${x}`. */
function texts(n: unknown): string[] {
  if (!isNode(n)) return [];
  if (n.type === 'Literal') return typeof n.value === 'string' ? [n.value] : [];
  if (n.type === 'TemplateLiteral') return [...(n.quasis as { value: { raw: string } }[]).map((q) => q.value.raw), ...(n.expressions as Node[]).flatMap(texts)];
  if (n.type === 'ConditionalExpression') return [...texts(n.consequent), ...texts(n.alternate)];
  if (n.type === 'LogicalExpression' || n.type === 'BinaryExpression') return [...texts(n.left), ...texts(n.right)];
  return isNode(n.expression) ? texts(n.expression) : [];
}
const words = (n: unknown): string[] => texts(n).flatMap((t) => t.split(/\s+/)).filter((w) => /^[a-z][\w-]*[a-z\d]$/i.test(w));
const prop = (o: unknown, key: string): unknown => (isNode(o) && o.type === 'ObjectExpression' ? (o.properties as Node[]).find((p) => nameOf(p.key) === key)?.value : undefined);

const CONTROLS = ['button', 'input', 'select', 'textarea', 'details'];
const CONTROL_ROLES = new Set(['button', 'slider', 'tab', 'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'spinbutton', 'menuitem', 'textbox']);
const INPUTS: Record<string, Kind> = {
  checkbox: 'checkbox', radio: 'checkbox', range: 'slider', number: 'number', date: 'date', time: 'date', 'datetime-local': 'date', month: 'date', week: 'date', button: 'button', submit: 'button', reset: 'button', image: 'button',
};

/** The kind of finding a tag is, or null: it is made as it should be. */
function kindOf(tag: string, type: string, classes: readonly string[], numeric: boolean): Kind | null {
  const shared = classes.includes('ui-input');
  switch (tag) {
    case 'button': return 'button';
    case 'details': return 'fold';
    case 'dialog': return 'dialog';
    case 'canvas': return 'drawing';
    case 'textarea': return 'text';
    case 'select': return shared ? null : 'select';
    case 'input': return INPUTS[type] ?? (numeric ? 'number' : shared && (type === 'text' || type === 'search') ? null : 'text');
    default: return null;
  }
}

const WHOLE = 'an <svg> drawing', PART = 'part of an SVG drawing';
const SHAPE = /<(?:path|circle|ellipse|polyline|polygon|line|rect|text|g)(?=[\s>/])/;
/** A drawing no larger than an icon. */
const isIcon = (svg: string): boolean => { const v = /viewBox="0 0 (\d+) (\d+)"/.exec(svg); return !!v && Number(v[1]) <= 32 && Number(v[2]) <= 32; };

/** The controls and drawings in a piece of HTML, `at` giving where; `whole`: nothing is put into it. */
function inHtml(html: string, whole: boolean, found: (kind: Kind, what: string, at: number) => void): void {
  for (const m of html.matchAll(/<(button|input|select|textarea|details|dialog|canvas)(?=[\s>/]|$)([^>]*)/g)) {
    const attr = (k: string) => new RegExp(`\\b${k}="([^"]*)"`).exec(m[2])?.[1] ?? '';
    const kind = kindOf(m[1], attr('type') || 'text', attr('class').split(/\s+/), /numeric|decimal/.test(attr('inputmode')));
    if (kind) found(kind, `<${m[1]}${attr('type') ? ` type="${attr('type')}"` : ''}> in HTML`, m.index);
  }
  for (const m of html.matchAll(/<\w[^<>]*\srole="([a-z]+)"/g)) if (CONTROL_ROLES.has(m[1])) found('role', `role="${m[1]}" in HTML`, m.index);
  const roots = [...html.matchAll(/<svg(?=[\s>]|$)/g)];
  for (const m of roots) if (!isIcon(html.slice(m.index, html.indexOf('>', m.index) + 1 || undefined))) found('drawing', WHOLE, m.index);
  // A part of a drawing: a shape with something put into it.
  const shape = SHAPE.exec(html);
  if (shape && !roots.length && (!whole || html.lastIndexOf('<') > html.lastIndexOf('>'))) found('drawing', `${PART} (${shape[0]}…>)`, shape.index);
}

const lineAt = (code: string, at: number): number => code.slice(0, at).split('\n').length;

/** What a TypeScript source makes by itself, and the class names it gives to controls. */
export function scanTs(file: string, code: string): { found: Finding[]; classes: string[] } {
  const found: Finding[] = [];
  const classes: string[] = [];
  const add = (kind: Kind, what: string, at: number) => found.push({ kind, file, line: lineAt(code, at), what });
  const root = parse(file, code);
  const makers = new Set(['el', 'createElement', 'createElementNS']);
  const sure = new Set(['createElement']); // surely the page's, not another function called el
  walk(root, (n) => {
    if (n.type === 'ImportSpecifier') {
      const was = nameOf(n.imported), now = nameOf(n.local);
      if (was === 'el') { makers.add(now); sure.add(now); }
      if (['wheelFactor', 'WheelTurn', 'ZoomHistory'].includes(was)) add('wheel', `${was} (zooming a plot) used`, n.start);
    }
    if (n.type === 'CallExpression') {
      const callee = calleeOf(n), args = n.arguments as Node[];
      if (makers.has(callee)) {
        const [tagArg, props] = callee === 'createElementNS' ? [args[1], undefined] : args;
        const tags = new Set(texts(tagArg));
        if (!tags.size && sure.has(callee)) add('button', `${callee}(…): a tag that cannot be read here may be any control; write it out`, n.start);
        for (const tag of tags) {
          if (callee === 'createElementNS') { if (tag === 'svg') add('drawing', "createElementNS(…, 'svg')", n.start); continue; }
          const type = texts(prop(props, 'type'))[0] ?? 'text', cls = words(prop(props, 'className'));
          const kind = kindOf(tag, type, cls, texts(prop(props, 'inputMode')).some((m) => m === 'numeric' || m === 'decimal'));
          if (kind) add(kind, `${callee}('${tag}'${tag === 'input' ? `, { type: '${type}' }` : ''})${kind === 'select' || (kind === 'text' && tag === 'input') ? " without the class 'ui-input'" : ''}`, n.start);
          if (CONTROLS.includes(tag)) classes.push(...cls);
          if (!CONTROLS.includes(tag)) for (const r of texts(prop(props, 'role'))) if (CONTROL_ROLES.has(r)) add('role', `${callee}('${tag}', { role: '${r}' })`, n.start);
        }
      }
      if (['button', 'entryButton', 'clockButton'].includes(callee)) classes.push(...words(args[2]));
      if (callee === 'checkbox') classes.push(...words(prop(args[0], 'className')));
      if (callee === 'setAttribute' && nameOf(args[0]) === 'role') for (const r of texts(args[1])) if (CONTROL_ROLES.has(r)) add('role', `setAttribute('role', '${r}')`, n.start);
      if (callee === 'getContext') add('drawing', 'getContext(…): drawing on a canvas', n.start);
      if (callee === 'addEventListener' && texts(args[0]).includes('wheel')) add('wheel', "listens to 'wheel'", n.start);
    }
    if (n.type === 'NewExpression' && nameOf(n.callee) === 'OffscreenCanvas') add('drawing', 'new OffscreenCanvas(…)', n.start);
    // for (const t of ['pointerdown', 'wheel']) x.addEventListener(t, …)
    if (n.type === 'ArrayExpression' && (n.elements as unknown[]).some((e) => nameOf(e) === 'wheel' && (e as Node).type === 'Literal')) add('wheel', "a list of events with 'wheel'", n.start);
    if (n.type === 'MemberExpression' && nameOf(n.property) === 'onwheel') add('wheel', 'onwheel', n.start);
    if (n.type === 'Literal' && typeof n.value === 'string') inHtml(code.slice(n.start + 1, n.end - 1), true, (k, w, at) => add(k, w, n.start + 1 + at));
    if (n.type === 'TemplateLiteral') {
      let html = code.slice(n.start, n.end);
      const inside = n.expressions as Node[];
      // What is put into it is looked at by itself.
      for (const x of inside) html = html.slice(0, x.start - n.start) + '$'.repeat(x.end - x.start) + html.slice(x.end - n.start);
      inHtml(html, !inside.length, (k, w, at) => add(k, w, n.start + at));
    }
  });
  return { found, classes };
}

// ---- Stylesheets and pages ----------------------------------------------------------------------------------------

/** Says where a control is and how what is in it is laid out, not how it looks. */
const PLACE = /^(--[\w-]+|(min-|max-)?(width|inline-size)|margin(-[\w-]+)?|flex(-[\w-]+)?|grid(-[\w-]+)?|order|(align|justify|place)-self|position|inset(-[\w-]+)?|top|right|bottom|left|z-index|display|visibility|float|transition(-[\w-]+)?|pointer-events|touch-action|white-space|gap|(align|justify)-(items|content)|box-sizing)$/;
const CONTROL_TAG = /^(button|input|select|textarea|summary|details)$/;
const SHARED_CLASS = /^(btn|ui-(btn|entry|clock|input|seg|fold|check|step|list|time|number|duration|unit|pop|cal|fact)(-[\w-]+)?)$/;
/** Said of a control, not the name of one: `primary`, `bad`. */
const STATES = new Set(['primary', 'small', 'icon', 'quiet', 'bad', 'active', 'selected', 'on', 'panel', 'dead', 'head', 'inc', 'dec', 'tab']);

const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** The last part of each selector: what the rule is about. What is inside :is() counts, inside :not() and :has() not. */
function subjects(selector: string): string[] {
  let s = selector, was;
  do { was = s; s = s.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, ''); } while (s !== was);
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i <= s.length; i++) {
    if (s[i] === '(' || s[i] === '[') depth++;
    else if (s[i] === ')' || s[i] === ']') depth--;
    else if (i === s.length || (s[i] === ',' && !depth)) { out.push(s.slice(from, i)); from = i + 1; }
  }
  return out.map((x) => {
    let d = 0, at = 0;
    const t = x.trim();
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '(' || t[i] === '[') d++;
      else if (t[i] === ')' || t[i] === ']') d--;
      else if (!d && /[\s>+~]/.test(t[i])) at = i + 1;
    }
    return t.slice(at);
  });
}

const isControl = (subject: string, own: ReadonlySet<string>): boolean => {
  if (/\[(role="?(button|slider|tab|checkbox|radio|switch)"?|type="?\w+"?)\]/.test(subject)) return true;
  const plain = subject.replace(/\[[^\]]*\]/g, '').replace(/:{1,2}(?!is\b|where\b)[\w-]+/g, '');
  return [...plain.matchAll(/([.#]?)([a-zA-Z][\w-]*)/g)].some(([, mark, name]) => (mark === '.' ? SHARED_CLASS.test(name) || own.has(name) : !mark && CONTROL_TAG.test(name)));
};

/** Rules that say how a control looks. `own`: the class names the sources give to controls. */
export function scanCss(file: string, css: string, own: ReadonlySet<string> = new Set()): Finding[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  const found: Finding[] = [];
  // Innermost blocks only: a rule in @media is one, @media itself not.
  for (const m of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim();
    if (selector.startsWith('@') || !subjects(selector).some((s) => isControl(s, own))) continue;
    const look = [...m[2].matchAll(/(?:^|;)\s*([\w-]+)\s*:/g)].map((d) => d[1]).filter((p) => !PLACE.test(p));
    if (look.length) found.push({ kind: 'look', file, line: lineAt(text, m.index + m[1].length - m[1].trimStart().length), what: `${selector.replace(/\s+/g, ' ').slice(0, 90)} { ${[...new Set(look)].slice(0, 4).join(', ')} } says how a control looks` });
  }
  return found;
}

export function scanHtml(file: string, html: string, own?: ReadonlySet<string>): Finding[] {
  const found: Finding[] = [];
  const text = html.replace(/<!--[\s\S]*?-->/g, blank);
  for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) found.push(...scanCss(file, blank(text.slice(0, m.index + m[0].indexOf('>') + 1)) + m[1], own));
  inHtml(text.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, blank), true, (kind, what, at) => found.push({ kind, file, line: lineAt(text, at), what }));
  return found;
}

// ---- The app ------------------------------------------------------------------------------------------------------

export type Sources = Record<string, string>;

const FS = 'node:fs'; // not a literal: the app's tsconfig has no Node types
/** The sources and pages of the app, by path. (Read from the disk: Vitest gives stylesheets as empty.) */
export async function readSources(): Promise<Sources> {
  const fs = (await import(/* @vite-ignore */ FS)) as { readdirSync(d: string, o?: { recursive: boolean }): string[]; readFileSync(f: string, e: string): string };
  const files = [
    ...fs.readdirSync('src', { recursive: true }).map((f) => `src/${f}`).filter((f) => /\.(ts|css|html)$/.test(f) && !/\.(test|d)\.ts$/.test(f)),
    ...['.', 'public'].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.html')).map((f) => (d === '.' ? f : `${d}/${f}`))),
  ];
  return Object.fromEntries(files.sort().map((f) => [f, fs.readFileSync(f, 'utf8')]));
}

/** Everything found in the app, but for what the shared modules, window.css and the page are there for. */
export function scan(sources: Sources, r: Pick<Records, 'sharedModules' | 'chartModules'>): Finding[] {
  const found: Finding[] = [], own = new Set<string>();
  const ts = Object.entries(sources).filter(([f]) => f.endsWith('.ts'));
  for (const [file, code] of ts) {
    const s = scanTs(file, code);
    for (const c of s.classes) if (!STATES.has(c)) own.add(c);
    if (file in r.sharedModules || file === PAGE) continue;
    // The shapes of a drawing are not counted one by one: where there is no whole drawing, the first stands for them all.
    const parts = s.found.filter((f) => f.what.startsWith(PART));
    found.push(...s.found.filter((f) => !f.what.startsWith(PART)));
    if (!(file in r.chartModules) && !s.found.some((f) => f.what === WHOLE)) found.push(...parts.slice(0, 1));
  }
  for (const [file, text] of Object.entries(sources)) {
    if (file.endsWith('.css') && file !== LOOK) found.push(...scanCss(file, text, own));
    if (file.endsWith('.html')) found.push(...scanHtml(file, text, own));
  }
  return found;
}

/** How many of a kind a file may have. */
export function allowed(r: Records, file: string, kind: Kind): number {
  const chart = kind === 'drawing' || kind === 'wheel' ? r.chartModules[file]?.[kind] : 0;
  return (chart ?? 0) + (r.exceptions[file]?.[kind]?.n ?? 0);
}

/** More than is recorded, and less. */
export function compare(found: readonly Finding[], r: Records): { above: string[]; below: string[] } {
  const by = new Map<string, Finding[]>();
  for (const f of found) by.set(`${f.file} ${f.kind}`, [...(by.get(`${f.file} ${f.kind}`) ?? []), f]);
  for (const [file, kinds] of [...Object.entries(r.exceptions), ...Object.entries(r.chartModules)]) for (const k of ['drawing', 'wheel', ...Object.keys(kinds)]) if (k in INSTEAD && !by.has(`${file} ${k}`)) by.set(`${file} ${k}`, []);
  const above: string[] = [], below: string[] = [];
  for (const [key, list] of by) {
    const [file, kind] = key.split(' ') as [string, Kind], n = allowed(r, file, kind);
    if (list.length > n) above.push(`${file} has ${list.length} of kind "${kind}", ${n ? `${n} recorded: "git diff origin/main -- ${file}" shows which of these is new` : 'where none is allowed'}\n${list.map((f) => `  ${f.file}:${f.line}: ${f.what}`).join('\n')}\n  Use instead: ${INSTEAD[kind]}.`);
    if (list.length < n) below.push(`${file}: ${list.length} of kind "${kind}", ${n} recorded`);
  }
  return { above, below };
}

/** The records with every number that is too high brought down. None is ever raised. */
export function lowered(found: readonly Finding[], r: Records): Records {
  const out = structuredClone(r);
  const count = (file: string, kind: string) => found.filter((f) => f.file === file && f.kind === kind).length;
  for (const [file, c] of Object.entries(out.chartModules)) for (const k of ['drawing', 'wheel'] as const) if (c[k] !== undefined && !(c[k] = Math.min(c[k], count(file, k)))) delete c[k];
  for (const [file, kinds] of Object.entries(out.exceptions)) {
    for (const [k, c] of Object.entries(kinds)) if (!(c.n = Math.min(c.n, count(file, k)))) delete kinds[k as Kind];
    if (!Object.keys(kinds).length) delete out.exceptions[file];
  }
  return out;
}

/** As it is kept: a line for each count, so that PRs about different files change different lines. */
export const format = (r: Records): string => `${JSON.stringify(r, null, 2).replace(/\{\s*"n": (\d+),\s*"why": ("(?:[^"\\]|\\.)*")\s*\}/g, '{ "n": $1, "why": $2 }')}\n`;

// ---- The controls page ----------------------------------------------------------------------------------------------

const ELEMENT = /\b(HTML\w*|SVG\w*)Element\b/;

/** The controls a shared module exports: classes, functions that return an element, and those that make one. */
export function controlsIn(file: string, code: string): { name: string; line: number }[] {
  const root = parse(file, code), out: { name: string; line: number }[] = [];
  const locals = new Map<string, Node>();
  const declared = (d: Node): [string, Node][] => (d.type === 'VariableDeclaration' ? (d.declarations as Node[]).map((v) => [nameOf(v.id), v]) : d.id ? [[nameOf(d.id), d]] : []);
  for (const s of root.body as Node[]) for (const [name, d] of declared((s.declaration as Node | null) ?? s)) locals.set(name, d);
  const makes = (n: Node, seen = new Set<Node>()): boolean => {
    if (seen.has(n)) return false;
    seen.add(n);
    let yes = false;
    walk(n, (x) => {
      if (yes || x.type !== 'CallExpression') return;
      const c = calleeOf(x), to = (x.callee as Node).type === 'Identifier' ? locals.get(c) : undefined;
      if (c === 'el' || c === 'createElement' || (to && makes(to, seen))) yes = true;
    });
    return yes;
  };
  for (const s of root.body as Node[]) {
    if (s.type !== 'ExportNamedDeclaration' || !s.declaration || s.exportKind === 'type') continue;
    for (const [name, d] of declared(s.declaration as Node)) {
      if (d.type.startsWith('TS') || d.abstract || name === 'el') continue;
      const f = d.type === 'VariableDeclarator' ? (d.init as Node | null) : d;
      if (!f) continue;
      const returns = isNode(f.returnType) ? code.slice(f.returnType.start, f.returnType.end) : '';
      if (f.type === 'ClassDeclaration' || ELEMENT.test(returns) || (/Function/.test(f.type) && makes(f))) out.push({ name, line: lineAt(code, d.start) });
    }
  }
  return out;
}

/** Controls that are not on /controls.html, by name; `text` says so as `file:line: …`. */
export function missingOnPage(sources: Sources, r: Pick<Records, 'sharedModules'>): { name: string; text: string }[] {
  const used = new Set<string>(); // called or made there: an import alone shows nothing
  walk(parse(PAGE, sources[PAGE]), (n) => {
    if (n.type === 'CallExpression') used.add(calleeOf(n));
    if (n.type === 'NewExpression') used.add(nameOf(n.callee));
  });
  const out = Object.keys(r.sharedModules).flatMap((file) => controlsIn(file, sources[file] ?? '').filter((c) => !used.has(c.name)).map((c) => ({ name: c.name, text: `${file}:${c.line}: ${c.name} is a shared control, and is not on /controls.html` })));
  const seen = [PAGE, ...Object.keys(r.sharedModules)].map((f) => sources[f] ?? '').join('\n');
  const css = sources[LOOK].replace(/\/\*[\s\S]*?\*\//g, blank);
  for (const m of css.matchAll(/\.(ui-[\w-]+)/g)) if (!new RegExp(`\\b${m[1]}(?![\\w-])`).test(seen) && !out.some((o) => o.name === m[1])) out.push({ name: m[1], text: `${LOOK}:${lineAt(css, m.index)}: .${m[1]} is styled, and neither /controls.html nor a shared module has it` });
  return out;
}
