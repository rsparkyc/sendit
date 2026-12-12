/**
 * The Rust verifier (infra/leaderboard-rust.yaml) invoked synchronously
 * (Lambda Invoke, RequestResponse) with the same hand-written SigV4 signing as
 * the DynamoDB client: no SDK in the bundle. IAM: the submit role may invoke
 * only that one function (infra/leaderboard.yaml).
 */
import { amzDateOf, signV4, type Credentials } from './dynamo';
import type { Invoke, VerifierReply, VerifierRequest } from './engine';

export interface LambdaInvokeOptions {
  readonly region: string;
  /** Function name or ARN. */
  readonly functionName: string;
  readonly creds: () => Credentials;
  /** Longest wait for an answer, ms (the verifier's own timeout is shorter). */
  readonly timeoutMs: number;
  /** Retries of throttling and 5xx answers (not of timeouts). */
  readonly retries?: number;
}

export function lambdaInvoke(o: LambdaInvokeOptions): Invoke {
  return lambdaInvokeJson<VerifierRequest, VerifierReply>(o);
}

/** Any function, JSON in and out (the operator's mission saves invoke the submit function this way). */
export function lambdaInvokeJson<Req, Res>(o: LambdaInvokeOptions): (req: Req) => Promise<Res> {
  const host = `lambda.${o.region}.amazonaws.com`;
  const path = `/2015-03-31/functions/${encodeURIComponent(o.functionName)}/invocations`;
  const retries = o.retries ?? 2;
  return async (req) => {
    const body = JSON.stringify(req);
    for (let attempt = 0; ; attempt++) {
      const headers = await signV4(
        { method: 'POST', host, path, query: '', headers: { 'content-type': 'application/json', 'x-amz-invocation-type': 'RequestResponse' }, body, region: o.region, service: 'lambda', amzDate: amzDateOf(Date.now()) },
        o.creds(),
      );
      delete headers.host; // fetch sets it
      const res = await fetch(`https://${host}${path}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(o.timeoutMs) });
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await new Promise((ok) => setTimeout(ok, 100 * 2 ** attempt));
        continue;
      }
      if (!res.ok) throw new Error(`Lambda Invoke ${o.functionName}: HTTP ${res.status}: ${text.slice(0, 300)}`);
      const fnError = res.headers.get('x-amz-function-error');
      if (fnError) throw new Error(`${o.functionName} ${fnError} error: ${text.slice(0, 300)}`);
      return JSON.parse(text) as Res;
    }
  };
}
