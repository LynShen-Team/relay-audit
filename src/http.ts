import { SseEvent, SseParser } from './sse.js';

export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  /** Raw body text (for streams: the whole body as received). */
  text: string;
  json: unknown;
  /** Total time until the body was fully read. */
  ms: number;
  /** Time until response headers arrived. */
  headersMs: number;
  /** Time until the first body bytes arrived. */
  firstByteMs: number | null;
  /** Parsed SSE events when the request was a stream. */
  events: SseEvent[];
  /** Arrival time of every body chunk, for spotting buffered streams. */
  chunkTimes: number[];
  sseJunkLines: number;
  networkError: string | null;
}

export interface HttpOptions {
  method?: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  stream?: boolean;
  fetchImpl?: typeof fetch;
}

function headersToObject(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export async function request(url: string, opts: HttpOptions): Promise<HttpResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const doFetch = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  const result: HttpResult = {
    status: 0,
    headers: {},
    text: '',
    json: null,
    ms: 0,
    headersMs: 0,
    firstByteMs: null,
    events: [],
    chunkTimes: [],
    sseJunkLines: 0,
    networkError: null,
  };
  try {
    const res = await doFetch(url, {
      method: opts.method ?? 'POST',
      headers: opts.headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: ctrl.signal,
    });
    result.status = res.status;
    result.headers = headersToObject(res.headers);
    result.headersMs = elapsed();
    const isSse = (result.headers['content-type'] ?? '').includes('text/event-stream');
    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SseParser();
      const parts: string[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const t = elapsed();
        if (result.firstByteMs === null) result.firstByteMs = t;
        result.chunkTimes.push(t);
        const chunk = decoder.decode(value, { stream: true });
        parts.push(chunk);
        if (opts.stream || isSse) result.events.push(...parser.feed(chunk, t));
      }
      const tail = decoder.decode();
      if (tail) parts.push(tail);
      result.text = parts.join('');
      if (opts.stream || isSse) {
        result.events.push(...parser.end(elapsed()));
        result.sseJunkLines = parser.junkLines;
      }
    }
    if (!(opts.stream || isSse) || result.events.length === 0) {
      try {
        result.json = result.text ? JSON.parse(result.text) : null;
      } catch {
        result.json = null;
      }
    }
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    if (e.name === 'AbortError') result.networkError = `timed out after ${Math.round(opts.timeoutMs / 1000)}s`;
    else result.networkError = [e.message, e.cause?.code ?? e.cause?.message].filter(Boolean).join(': ');
  } finally {
    clearTimeout(timer);
    result.ms = elapsed();
  }
  return result;
}

/** Headers that are safe to keep in a report (never auth, never cookies). */
export function reportableHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (/^(set-cookie|cookie|authorization|x-api-key|proxy-authorization)$/.test(k)) continue;
    out[k] = v.length > 200 ? `${v.slice(0, 200)}…` : v;
  }
  return out;
}
