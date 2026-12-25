/* Reads a live stream over the same door as every other call, so the token stays in a header. */
import { asProblem, call, type Problem } from './http';

const QUIET = 15_000; // the backend says something every 5 seconds

/** Calls `on` for each event. Resolves when the stream ends, rejects with a Problem when it breaks. */
export async function readStream<T>(path: string, signal: AbortSignal, on: (event: T) => void) {
  const response = await call(path, { signal, timeout: 15_000 });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', stop);
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const quiet = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(lost), QUIET);
      });
      const { done, value } = await Promise.race([reader.read(), quiet]).finally(() => clearTimeout(timer));
      if (signal.aborted) throw cancelled;
      // A character can be split between two pieces; the decoder keeps the first half.
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const parts = rest.split('\n\n');
      rest = parts.pop() ?? '';
      for (const part of parts) {
        const data = part.split('\n').find((l) => l.startsWith('data: '));
        if (data) on(JSON.parse(data.slice(6)) as T);
      }
      if (done) return;
    }
  } catch (e) {
    if (signal.aborted) throw cancelled;
    const p = asProblem(e);
    throw p.code === 'unexpected' ? lost : p;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
const lost: Problem = {
  kind: 'offline',
  code: 'stream_lost',
  message: 'Connection lost.',
  hint: 'Is the backend running?',
};
const cancelled: Problem = { kind: 'cancelled', code: 'cancelled', message: 'Cancelled.', hint: '' };
