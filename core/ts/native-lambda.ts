/**
 * The native verifier binary (core/src/bin/lambda.rs) run locally through its
 * real Lambda Runtime API loop, against a local stand-in of the Runtime API.
 * `invoke` sends one event (a function URL event, or a direct {op: ...}
 * request) and resolves with the function's JSON response; `verifier` is the
 * same as the leaderboard engine's Invoke (server/leaderboard/engine.ts).
 */
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Invoke, VerifierReply } from '../../server/leaderboard/engine';

export interface NativeLambda {
  invoke(ev: unknown): Promise<unknown>;
  readonly verifier: Invoke;
  close(): void;
}

export async function nativeLambda(bin: string, env: Record<string, string> = {}): Promise<NativeLambda> {
  const waiting: ((ev: [string, unknown]) => void)[] = [];
  const queue: [string, unknown][] = [];
  const pending = new Map<string, (r: unknown) => void>();
  let n = 0;
  const read = (req: IncomingMessage) =>
    new Promise<string>((ok) => {
      let s = '';
      req.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
    });
  const server = createServer(async (req, res) => {
    const body = await read(req);
    if (req.method === 'GET' && req.url === '/2018-06-01/runtime/invocation/next') {
      const [id, ev] = await new Promise<[string, unknown]>((ok) => (queue.length ? ok(queue.shift()!) : waiting.push(ok)));
      const text = JSON.stringify(ev);
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'lambda-runtime-aws-request-id': id, 'lambda-runtime-deadline-ms': String(Date.now() + 60_000) });
      res.end(text);
      return;
    }
    const m = /^\/2018-06-01\/runtime\/invocation\/([^/]+)\/response$/.exec(req.url ?? '');
    if (req.method === 'POST' && m && pending.has(m[1])) {
      pending.get(m[1])!(JSON.parse(body));
      pending.delete(m[1]);
      res.writeHead(202, { 'content-type': 'application/json' }).end('{"status":"OK"}');
      return;
    }
    res.writeHead(404).end(`unexpected ${req.method} ${req.url}: ${body}`);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const proc = spawn(bin, [], { env: { ...process.env, ...env, AWS_LAMBDA_RUNTIME_API: `127.0.0.1:${port}` }, stdio: ['ignore', 'inherit', 'pipe'] });
  let stderr = '';
  proc.stderr.setEncoding('utf8').on('data', (c) => (stderr = (stderr + c).slice(-4000)));
  const exited = new Promise<never>((_, no) => proc.on('exit', (c) => no(new Error(`lambda exited ${c}: ${stderr}`))));
  exited.catch(() => {});
  const invoke = (ev: unknown): Promise<unknown> => {
    const id = `req-${++n}`;
    const r = new Promise<unknown>((ok) => pending.set(id, ok));
    const w = waiting.shift();
    if (w) w([id, ev]);
    else queue.push([id, ev]);
    return Promise.race([r, exited]);
  };
  return {
    invoke,
    verifier: async (req) => (await invoke(req)) as VerifierReply,
    close() {
      proc.kill();
      server.close();
    },
  };
}
