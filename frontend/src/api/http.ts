/* The one door to the backend. Adds the token, stops slow calls, can be cancelled, and turns
   every failure into the same friendly shape. */
import { getAddress, getToken, isLocalAddress } from './connection';

export type Problem = {
  kind: 'offline' | 'slow' | 'token' | 'conflict' | 'invalid' | 'cancelled' | 'server' | 'other';
  code: string;
  message: string;
  hint: string;
  status?: number;
  fields?: Record<string, string>;
  current?: unknown;
  details?: Record<string, unknown>;
};

export type CallOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
  /** Milliseconds until the first byte of the answer. */
  timeout?: number;
  idempotencyKey?: string;
  connection?: { address: string; token: string };
};

const problem = (kind: Problem['kind'], code: string, message: string, hint: string): Problem => ({
  kind,
  code,
  message,
  hint,
});
export const isProblem = (e: unknown): e is Problem =>
  typeof e === 'object' && e !== null && 'kind' in e && 'hint' in e;
export const asProblem = (e: unknown): Problem =>
  isProblem(e) ? e : problem('other', 'unexpected', 'Something unexpected happened.', 'Try again.');

const kindOf = (status: number): Problem['kind'] =>
  status === 401
    ? 'token'
    : status === 409
      ? 'conflict'
      : status === 422
        ? 'invalid'
        : status >= 500 && status !== 502 // 502: a model provider failed, the backend already tried them all
          ? 'server'
          : 'other';

async function readProblem(r: Response): Promise<Problem> {
  const body = (await r.json().catch(() => null)) as { error?: Record<string, unknown> } | null;
  const { code, message, hint, fields, current, ...details } = body?.error ?? {};
  return {
    kind: kindOf(r.status),
    status: r.status,
    code: String(code ?? 'http_error'),
    message: String(message ?? `The backend answered with an error (${r.status}).`),
    hint: String(hint ?? 'Try again.'),
    ...(fields ? { fields: fields as Record<string, string> } : {}),
    ...(current !== undefined ? { current } : {}),
    details,
  };
}

/** Resolves with a good response, or rejects with a Problem. */
export async function call(path: string, o: CallOptions = {}): Promise<Response> {
  const address = o.connection?.address ?? getAddress();
  const token = o.connection?.token ?? getToken();
  if (!isLocalAddress(address))
    throw problem('other', 'not_local', 'Lumi only talks to this computer.', 'Use 127.0.0.1 and a port.');
  const stop = new AbortController();
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    stop.abort();
  }, o.timeout ?? 15_000);
  const cancel = () => stop.abort();
  o.signal?.addEventListener('abort', cancel);
  if (o.signal?.aborted) cancel();
  try {
    const binary = o.body instanceof Blob;
    const response = await fetch(`http://${address}/api${path}`, {
      method: o.method ?? 'GET',
      signal: stop.signal,
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${token ?? ''}`,
        ...(o.body !== undefined && {
          'Content-Type': binary ? 'application/octet-stream' : 'application/json',
        }),
        ...(o.idempotencyKey && { 'Idempotency-Key': o.idempotencyKey }),
      },
      ...(o.body !== undefined && { body: binary ? (o.body as Blob) : JSON.stringify(o.body) }),
    });
    if (!response.ok) throw await readProblem(response);
    return response;
  } catch (e) {
    if (isProblem(e)) throw e;
    if (slow)
      throw problem(
        'slow',
        'timeout',
        'The backend is taking too long to answer.',
        'It may be busy. Try again in a moment.',
      );
    if (o.signal?.aborted) throw problem('cancelled', 'cancelled', 'Cancelled.', '');
    throw problem(
      'offline',
      'offline',
      `Nothing answered at ${address}.`,
      'Is the backend running, and is the port right?',
    );
  } finally {
    clearTimeout(timer);
    // The signal stays connected so a caller can still stop a streaming body.
  }
}

export const newKey = () => crypto.randomUUID();
