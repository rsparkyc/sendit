#!/usr/bin/env node
// Machine-wide leases for heavy local work (Playwright, vitest, builds, cargo). See scripts/lease.sh
// for usage. One budget of CPU slots and memory is shared by every worktree and agent on the machine;
// a job waits (FIFO) until its share is free, runs with its lease size exported to the tools, and gives
// the share back when it exits. A lease whose processes are gone (crash, kill -9) is reclaimed.
//
// State lives outside any worktree, in $SENDIT_LEASE_DIR (default ~/.cache/sendit-leases):
//   lock/            mkdir mutex around every read-modify-write (owner pid inside; stale ones broken)
//   queue/<t>.json   waiting requests, served strictly in ticket order (no starvation of big jobs)
//   leases/<id>.json granted leases: pids + start times, cpu, mem, command, worktree
//   config.json      optional {"cpu": 10, "mem": "16G", "loadFactor": 1.5}
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const env = process.env;
const DIR = env.SENDIT_LEASE_DIR || path.join(os.homedir(), '.cache', 'sendit-leases');
const POLL_MS = Number(env.SENDIT_LEASE_POLL_MS || 1000);
const log = (m) => process.stderr.write(`lease: ${m}\n`);
const die = (m, code = 2) => { log(m); process.exit(code); };

// ---------- sizes ----------
function parseMem(s) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i.exec(String(s).trim());
  if (!m) die(`bad memory size: ${s} (use e.g. 512M, 6G)`);
  const mult = { '': 1 / (1024 * 1024), k: 1 / 1024, m: 1, g: 1024, t: 1024 * 1024 }[m[2].toLowerCase()];
  return Math.ceil(Number(m[1]) * mult); // MB
}
const fmtMem = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)}G` : `${mb}M`);

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')); } catch { return {}; }
}
function budget() {
  const cfg = readConfig();
  const cores = os.cpus().length;
  const cpu = Number(env.SENDIT_LEASE_CPU_BUDGET || cfg.cpu || Math.max(1, cores - 2));
  const mem = env.SENDIT_LEASE_MEM_BUDGET ? parseMem(env.SENDIT_LEASE_MEM_BUDGET)
    : cfg.mem ? parseMem(cfg.mem) : Math.floor(os.totalmem() / (1024 * 1024) / 2);
  const loadFactor = Number(env.SENDIT_LEASE_LOAD_FACTOR || cfg.loadFactor || 1.5);
  return { cpu, mem, cores, loadFactor };
}

// cpu = slots reserved; workers = test/compile parallelism handed to the tools (<= cpu).
const PRESETS = {
  // 1 Playwright worker + its browser + vite preview. The e2e config serves on the fixed port 4173, so two
  // browser runs on one machine would collide: the port is an exclusive resource of the lease.
  browser: { cpu: 2, mem: '3G', workers: 1, exclusive: ['port:4173'] },
  unit: { cpu: 4, mem: '4G' },
  build: { cpu: 2, mem: '3G' },
  cargo: { cpu: 4, mem: '4G' },
  light: { cpu: 1, mem: '1G' },
};
function guessPreset(cmd) {
  const s = cmd.join(' ');
  if (/playwright|test:browsers/.test(s)) return 'browser';
  if (/cargo|build-web\.sh/.test(s)) return 'cargo';
  if (/vitest|pnpm( run)? test\b/.test(s)) return 'unit';
  if (/build/.test(s)) return 'build';
  return 'build';
}

// ---------- processes ----------
function startTime(pid) {
  try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return null; }
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim() || null; }
  catch { return null; }
}
const aliveAs = (p) => p && p.pid && startTime(p.pid) === p.start;
const holderAlive = (rec) => (rec.procs || []).some(aliveAs);

// ---------- lock ----------
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withLock(fn) {
  const lock = path.join(DIR, 'lock');
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner'), JSON.stringify({ pid: process.pid, start: startTime(process.pid) }));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // Break a lock whose owner died, or that is implausibly old (a holder keeps it for milliseconds).
      let stale = false;
      try {
        const st = fs.statSync(lock);
        const o = JSON.parse(fs.readFileSync(path.join(lock, 'owner'), 'utf8'));
        stale = !aliveAs(o) || Date.now() - st.mtimeMs > 30_000;
      } catch { try { stale = Date.now() - fs.statSync(lock).mtimeMs > 5_000; } catch { /* gone */ } }
      if (stale) fs.rmSync(lock, { recursive: true, force: true });
      else sleepSync(20 + Math.random() * 30);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

const readDir = (d) => {
  const full = path.join(DIR, d);
  return fs.readdirSync(full).filter((f) => f.endsWith('.json')).sort().map((f) => {
    try { return { file: path.join(full, f), ...JSON.parse(fs.readFileSync(path.join(full, f), 'utf8')) }; }
    catch { return null; }
  }).filter(Boolean);
};
/** Under the lock: drop leases and tickets whose processes are gone. Returns live leases and queue. */
function reap() {
  const leases = readDir('leases').filter((l) => {
    if (holderAlive(l)) return true;
    log(`reclaimed lease ${l.id} (${l.cpu} cpu, ${fmtMem(l.mem)}) of dead process ${l.procs.map((p) => p.pid).join('/')}: ${l.cmd}`);
    fs.rmSync(l.file, { force: true });
    return false;
  });
  const queue = readDir('queue').filter((q) => holderAlive(q) || (fs.rmSync(q.file, { force: true }), false));
  return { leases, queue };
}
const used = (leases) => leases.reduce((a, l) => ({ cpu: a.cpu + l.cpu, mem: a.mem + l.mem }), { cpu: 0, mem: 0 });
const load1 = () => os.loadavg()[0];
/** A port:N resource is also busy while anything (e.g. an unleased run) listens on N. */
const portBusy = (port) => new Promise((res) => {
  const s = net.connect({ port, host: 'localhost' });
  const done = (v) => { s.destroy(); res(v); };
  s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(1000, () => done(false));
});

// ---------- caps on the command line ----------
/** Clamp worker/thread flags in argv to the lease (Playwright --workers/-j, vitest --maxWorkers, cargo -j). */
function clampArgs(cmd, workers) {
  const maxRepeat = Number(env.SENDIT_LEASE_MAX_REPEAT || 3);
  const out = [...cmd];
  const flags = { '--workers': workers, '-j': workers, '--jobs': workers, '--maxWorkers': workers, '--max-workers': workers, '--repeat-each': maxRepeat };
  for (let i = 0; i < out.length; i++) {
    const m = /^(--workers|-j|--jobs|--maxWorkers|--max-workers|--repeat-each)(?:=(.*))?$/.exec(out[i]);
    if (!m) continue;
    const cap = flags[m[1]];
    const inline = m[2] !== undefined;
    const raw = inline ? m[2] : out[i + 1];
    const n = Number(String(raw).replace(/%$/, ''));
    if (!Number.isFinite(n) || String(raw).endsWith('%') || n > cap) {
      if (m[1] === '--repeat-each' && env.SENDIT_LEASE_ALLOW_REPEAT === '1') continue;
      log(`${m[1]} ${raw} exceeds this lease; using ${cap}${m[1] === '--repeat-each' ? ' (high-repeat proof belongs in CI; SENDIT_LEASE_ALLOW_REPEAT=1 to override)' : ' (ask for a bigger lease with --cpu)'}`);
      if (inline) out[i] = `${m[1]}=${cap}`; else out[i + 1] = String(cap);
    }
  }
  return out;
}
function leaseEnv(id, cpu, mem, workers) {
  const w = String(workers);
  return {
    ...env,
    SENDIT_LEASE_ID: id, SENDIT_LEASE_CPU: String(cpu), SENDIT_LEASE_MEM_MB: String(mem), SENDIT_LEASE_WORKERS: w,
    CARGO_BUILD_JOBS: w,            // cargo (core/scripts/build-web.sh reads it too)
    RAYON_NUM_THREADS: w,           // rolldown (vite build), rustc helpers
    GOMAXPROCS: w,                  // esbuild
    UV_THREADPOOL_SIZE: w,
    VITEST_MAX_WORKERS: w,          // vite.config.ts test.maxWorkers
  };
}

// ---------- run ----------
async function run(argv) {
  let cpu, mem, workers, preset, exclusive, timeout = Number(env.SENDIT_LEASE_TIMEOUT || 3600), guard = true;
  let i = 0;
  for (; i < argv.length && argv[i] !== '--'; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === '--cpu') cpu = Number(v());
    else if (a === '--mem') mem = parseMem(v());
    else if (a === '--workers') workers = Number(v());
    else if (a === '--preset') preset = v();
    else if (a === '--timeout') timeout = Number(v());
    else if (a === '--no-load-guard') guard = false;
    else if (a === '--exclusive') exclusive = [...(exclusive ?? []), v()];
    else die(`unknown option ${a}`);
  }
  const cmd = argv.slice(i + 1);
  if (!cmd.length) die('usage: scripts/lease.sh [--preset browser|unit|build|cargo|light] [--cpu N] [--mem 6G] [--workers N] [--timeout S] -- <command...>');
  preset ??= guessPreset(cmd);
  const p = PRESETS[preset] ?? die(`unknown preset ${preset} (${Object.keys(PRESETS).join(', ')})`);
  const b = budget();
  cpu ??= p.cpu; mem ??= parseMem(p.mem);
  if (cpu > b.cpu) { log(`--cpu ${cpu} is more than the machine budget; clamped to ${b.cpu}`); cpu = b.cpu; }
  if (mem > b.mem) { log(`--mem ${fmtMem(mem)} is more than the machine budget; clamped to ${fmtMem(b.mem)}`); mem = b.mem; }
  exclusive ??= p.exclusive ?? [];
  workers = Math.max(1, Math.min(workers ?? p.workers ?? cpu, cpu));

  // Nested: already inside a lease (e.g. solve-campaign.sh's steps). Run within the parent's share.
  if (env.SENDIT_LEASE_ID) {
    const pw = Number(env.SENDIT_LEASE_WORKERS || 1);
    return exec(clampArgs(cmd, pw), { ...env }, null);
  }

  fs.mkdirSync(path.join(DIR, 'leases'), { recursive: true });
  fs.mkdirSync(path.join(DIR, 'queue'), { recursive: true });
  const me = { pid: process.pid, start: startTime(process.pid) };
  const id = `${Date.now().toString(36)}-${process.pid}`;
  const worktree = (() => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return process.cwd(); } })();
  const rec = { id, cpu, mem, workers, exclusive, cmd: cmd.join(' '), worktree, procs: [me], created: Date.now() };
  // Ticket names sort in arrival order: the timestamp is taken under the lock, so it is monotonic per machine.
  const ticket = withLock(() => {
    const f = path.join(DIR, 'queue', `${String(Date.now()).padStart(15, '0')}-${id}.json`);
    fs.writeFileSync(f, JSON.stringify(rec));
    return f;
  });
  const dropTicket = () => fs.rmSync(ticket, { force: true });
  const onSig = () => { dropTicket(); process.exit(130); };
  process.on('SIGINT', onSig); process.on('SIGTERM', onSig); process.on('SIGHUP', onSig);

  const t0 = Date.now();
  let lastMsg = 0, why = '';
  for (;;) {
    let portsFree = true;
    for (const r of exclusive) {
      const m = /^port:(\d+)$/.exec(r);
      if (m && await portBusy(Number(m[1]))) { portsFree = false; why = `port ${m[1]} is in use by a process outside this lease`; }
    }
    const granted = portsFree && withLock(() => {
      const { leases, queue } = reap();
      const u = used(leases);
      const pos = queue.findIndex((q) => q.id === id);
      if (pos > 0) { why = `${pos} request(s) ahead in the queue`; return false; }
      if (u.cpu + cpu > b.cpu || u.mem + mem > b.mem) {
        why = `need ${cpu} cpu/${fmtMem(mem)}, free ${b.cpu - u.cpu} cpu/${fmtMem(b.mem - u.mem)} (${leases.length} lease(s) held)`;
        return false;
      }
      const clash = leases.find((l) => (l.exclusive ?? []).some((r) => exclusive.includes(r)));
      if (clash) { why = `${clash.exclusive.filter((r) => exclusive.includes(r)).join(', ')} is held by pid ${clash.procs[0].pid}: ${clash.cmd}`; return false; }
      // Live-load guard: work outside the lease system (other apps, unleased runs) still counts.
      if (guard && load1() > b.cores * b.loadFactor) { why = `load ${load1().toFixed(1)} is above ${b.loadFactor} x ${b.cores} cores`; return false; }
      fs.writeFileSync(path.join(DIR, 'leases', `${id}.json`), JSON.stringify({ ...rec, granted: Date.now() }));
      dropTicket();
      return true;
    });
    if (granted) break;
    const waited = (Date.now() - t0) / 1000;
    if (waited > timeout) { dropTicket(); die(`gave up after ${Math.round(waited)}s waiting for a lease: ${why}. See scripts/lease.sh status.`, 75); }
    if (Date.now() - lastMsg > 60_000) { log(`waiting: ${why}`); lastMsg = Date.now(); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  process.off('SIGINT', onSig); process.off('SIGTERM', onSig); process.off('SIGHUP', onSig);
  log(`granted ${cpu} cpu, ${fmtMem(mem)}, ${workers} worker(s) after ${Math.round((Date.now() - t0) / 1000)}s: ${cmd.join(' ')}`);
  return exec(clampArgs(cmd, workers), leaseEnv(id, cpu, mem, workers), { ...rec, file: path.join(DIR, 'leases', `${id}.json`) });
}

function exec(cmd, childEnv, lease) {
  return new Promise(() => {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit', env: childEnv });
    const release = () => { if (lease) fs.rmSync(lease.file, { force: true }); };
    if (lease) {
      // Record the child too: if this wrapper is SIGKILLed the child keeps the lease until it exits.
      const c = { pid: child.pid, start: startTime(child.pid) };
      if (c.start) withLock(() => fs.writeFileSync(lease.file, JSON.stringify({ ...lease, file: undefined, procs: [...lease.procs, c], granted: Date.now() })));
    }
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { try { child.kill(s); } catch { /* gone */ } });
    child.on('error', (e) => { release(); die(`cannot run ${cmd[0]}: ${e.message}`, 127); });
    child.on('exit', (code, sig) => { release(); process.exit(code ?? (sig ? 128 + (os.constants.signals[sig] ?? 1) : 1)); });
  });
}

function status() {
  const b = budget();
  fs.mkdirSync(path.join(DIR, 'leases'), { recursive: true });
  fs.mkdirSync(path.join(DIR, 'queue'), { recursive: true });
  const { leases, queue } = withLock(reap);
  const u = used(leases);
  const age = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 120 ? `${s}s` : `${Math.round(s / 60)}m`; };
  const short = (w) => w.replace(os.homedir(), '~').replace(/.*\.claude\/worktrees\//, 'wt:');
  console.log(`budget ${b.cpu} cpu, ${fmtMem(b.mem)} (${b.cores} cores; load ${os.loadavg()[0].toFixed(1)}, guard at ${(b.cores * b.loadFactor).toFixed(0)})  state ${DIR}`);
  console.log(`free   ${b.cpu - u.cpu} cpu, ${fmtMem(b.mem - u.mem)}`);
  console.log(`leases (${leases.length}):`);
  for (const l of leases) console.log(`  ${String(l.cpu).padStart(2)} cpu ${fmtMem(l.mem).padStart(6)}  ${age(l.granted).padStart(4)}  pid ${l.procs.map((p) => p.pid).join('/')}  ${short(l.worktree)}  ${(l.exclusive ?? []).map((r) => `[${r}] `).join('')}${l.cmd}`);
  console.log(`queue (${queue.length}):`);
  for (const q of queue) console.log(`  ${String(q.cpu).padStart(2)} cpu ${fmtMem(q.mem).padStart(6)}  waiting ${age(q.created)}  pid ${q.procs[0].pid}  ${short(q.worktree)}  ${q.cmd}`);
}

const [sub, ...rest] = process.argv.slice(2);
if (sub === 'status') status();
else if (sub === 'run') await run(rest);
else await run([sub, ...rest].filter((x) => x !== undefined));
