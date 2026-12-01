import { request, HttpResult } from './http.js';
import { SseEvent } from './sse.js';
import { ModelInfo, Protocol, RequestLog, Usage } from './types.js';

export const USER_AGENT = 'relay-audit/0.1.2';

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string | null;
  name: string;
  /** Arguments exactly as the endpoint sent them (JSON text). */
  args: string;
  parsed: unknown;
  parseError: string | null;
}

export interface Msg {
  role: 'user' | 'assistant';
  content?: string;
  toolCalls?: ToolCall[];
  toolResults?: { id: string; name: string; content: string }[];
  /** Anthropic only: replay these content blocks verbatim (e.g. thinking blocks). */
  anthropicContent?: unknown[];
}

export interface SystemBlock {
  text: string;
  cache?: boolean;
}

export interface AskOptions {
  check: string;
  label: string;
  system?: string | SystemBlock[];
  messages: Msg[];
  maxTokens: number;
  tools?: ToolDef[];
  stream?: boolean;
  stop?: string[];
  /** OpenAI only: request logprobs with this many alternatives. */
  topLogprobs?: number;
  /** Ask for low reasoning effort where the model supports it (keeps probes cheap). */
  lowEffort?: boolean;
  /** Final adjustment of the request body before sending. */
  patch?: (body: Record<string, unknown>) => void;
  /** Do not retry on 429/5xx (used for probes that are meant to fail). */
  noRetry?: boolean;
  /** Override the request timeout (long generations). */
  timeoutMs?: number;
}

export interface ThinkingBlock {
  type: 'thinking' | 'redacted_thinking';
  thinking: string;
  signature: string | null;
  raw: Record<string, unknown>;
}

export interface StreamInfo {
  events: number;
  types: string[];
  problems: string[];
  /** Arrival times (ms) of content deltas. */
  deltaTimes: number[];
  firstEventMs: number | null;
  firstDeltaMs: number | null;
  doneMarker: boolean;
}

export interface Reply {
  ok: boolean;
  status: number;
  error: string | null;
  errorType: string | null;
  id: string | null;
  model: string | null;
  object: string | null;
  text: string;
  thinking: ThinkingBlock[];
  toolCalls: ToolCall[];
  stopReason: string | null;
  stopSequence: string | null;
  usage: Usage | null;
  rawUsage: Record<string, unknown> | null;
  /** Anthropic: the assistant content blocks, reconstructed for streams. */
  content: Record<string, unknown>[];
  logprobs: { token: string; logprob: number; bytes: number[] | null; top: number }[] | null;
  headers: Record<string, string>;
  body: unknown;
  http: HttpResult;
  ms: number;
  /** Time to first visible output (text or tool arguments). */
  ttftMs: number | null;
  stream: StreamInfo | null;
  attempts: number;
}

export interface EndpointOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: Protocol;
  info: ModelInfo;
  timeoutMs: number;
  anthropicVersion: string;
  auth: 'auto' | 'x-api-key' | 'bearer';
  fetchImpl?: typeof fetch;
  /** Wait before retrying 429/5xx; tests set this to 0. */
  retryDelayMs?: number;
}

/** Append /v1 unless the URL already ends in a version segment such as /v1 or /v4. */
export function apiRoot(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return /\/v\d+(beta\d*)?$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function anthropicUsage(u: Record<string, unknown> | null): Usage | null {
  if (!u) return null;
  const input = num(u.input_tokens);
  const cacheRead = num(u.cache_read_input_tokens);
  const cacheWrite = num(u.cache_creation_input_tokens);
  const total = input === null ? null : input + (cacheRead ?? 0) + (cacheWrite ?? 0);
  return { promptTotal: total, input, cacheRead, cacheWrite, output: num(u.output_tokens), reasoning: null };
}

export function openaiUsage(u: Record<string, unknown> | null): Usage | null {
  if (!u) return null;
  const prompt = num(u.prompt_tokens);
  const details = obj(u.prompt_tokens_details);
  const cDetails = obj(u.completion_tokens_details);
  // OpenAI: prompt_tokens_details.cached_tokens. DeepSeek: prompt_cache_hit_tokens. Moonshot: cached_tokens.
  const cacheRead = num(details?.cached_tokens) ?? num(u.prompt_cache_hit_tokens) ?? num(u.cached_tokens);
  const cacheWrite = num(details?.cache_creation_tokens) ?? num(details?.cache_write_tokens);
  const input = prompt === null ? null : Math.max(0, prompt - (cacheRead ?? 0) - (cacheWrite ?? 0));
  return {
    promptTotal: prompt,
    input,
    cacheRead,
    cacheWrite,
    output: num(u.completion_tokens),
    reasoning: num(cDetails?.reasoning_tokens),
  };
}

function errorText(json: unknown, text: string): { message: string; type: string | null } {
  const j = obj(json);
  const e = obj(j?.error);
  if (e) {
    const message = typeof e.message === 'string' ? e.message : JSON.stringify(e);
    const type = typeof e.type === 'string' ? e.type : typeof e.code === 'string' ? e.code : null;
    return { message, type };
  }
  if (j && typeof j.error === 'string') return { message: j.error, type: null };
  if (j && typeof j.message === 'string') return { message: j.message, type: typeof j.type === 'string' ? j.type : null };
  return { message: text.slice(0, 500) || '(empty body)', type: null };
}

function parseArgs(args: string): { parsed: unknown; parseError: string | null } {
  if (args.trim() === '') return { parsed: {}, parseError: null };
  try {
    return { parsed: JSON.parse(args), parseError: null };
  } catch (e) {
    return { parsed: undefined, parseError: (e as Error).message };
  }
}

export class Endpoint {
  readonly root: string;
  readonly logs: RequestLog[] = [];
  private features = {
    effort: true,
    maxCompletionTokens: false,
    reasoningEffort: true,
    streamOptions: true,
    bearer: false,
  };

  constructor(readonly opts: EndpointOptions) {
    this.root = apiRoot(opts.baseUrl);
    this.features.bearer = opts.protocol === 'openai' || opts.auth === 'bearer';
    this.features.maxCompletionTokens = opts.protocol === 'openai' && opts.info.reasoning === true;
  }

  get protocol(): Protocol {
    return this.opts.protocol;
  }

  get model(): string {
    return this.opts.model;
  }

  get info(): ModelInfo {
    return this.opts.info;
  }

  get authScheme(): string {
    return this.features.bearer ? 'Authorization: Bearer' : 'x-api-key';
  }

  headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
    };
    if (this.opts.protocol === 'anthropic') h['anthropic-version'] = this.opts.anthropicVersion;
    if (this.features.bearer) h.authorization = `Bearer ${this.opts.apiKey}`;
    else h['x-api-key'] = this.opts.apiKey;
    return h;
  }

  url(path: string): string {
    return `${this.root}${path}`;
  }

  async get(path: string): Promise<HttpResult> {
    return request(this.url(path), {
      method: 'GET',
      headers: this.headers(),
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
  }

  /** Send a raw body to the chat endpoint of the current protocol. */
  async raw(body: Record<string, unknown>, stream = false, timeoutMs?: number): Promise<HttpResult> {
    const path = this.opts.protocol === 'anthropic' ? '/messages' : '/chat/completions';
    return request(this.url(path), {
      headers: this.headers(),
      body,
      timeoutMs: timeoutMs ?? this.opts.timeoutMs,
      stream,
      fetchImpl: this.opts.fetchImpl,
    });
  }

  buildBody(o: AskOptions): Record<string, unknown> {
    return this.opts.protocol === 'anthropic' ? this.anthropicBody(o) : this.openaiBody(o);
  }

  private anthropicBody(o: AskOptions): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.opts.model,
      max_tokens: o.maxTokens,
      messages: o.messages.map((m) => {
        if (m.anthropicContent) return { role: m.role, content: m.anthropicContent };
        if (m.toolResults) {
          return {
            role: 'user',
            content: m.toolResults.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })),
          };
        }
        if (m.toolCalls) {
          return {
            role: 'assistant',
            content: [
              ...(m.content ? [{ type: 'text', text: m.content }] : []),
              ...m.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.parsed ?? {} })),
            ],
          };
        }
        return { role: m.role, content: m.content ?? '' };
      }),
    };
    if (o.system !== undefined) {
      body.system =
        typeof o.system === 'string'
          ? o.system
          : o.system.map((b) => ({ type: 'text', text: b.text, ...(b.cache ? { cache_control: { type: 'ephemeral' } } : {}) }));
    }
    if (o.tools) body.tools = o.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (o.stop) body.stop_sequences = o.stop;
    if (o.stream) body.stream = true;
    const t = this.opts.info.thinking;
    if (o.lowEffort && this.features.effort && (t === 'always' || t === 'adaptive')) body.output_config = { effort: 'low' };
    o.patch?.(body);
    return body;
  }

  private openaiBody(o: AskOptions): Record<string, unknown> {
    const messages: Record<string, unknown>[] = [];
    if (o.system !== undefined) {
      messages.push({ role: 'system', content: typeof o.system === 'string' ? o.system : o.system.map((b) => b.text).join('\n\n') });
    }
    for (const m of o.messages) {
      if (m.toolResults) {
        for (const r of m.toolResults) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
      } else if (m.toolCalls) {
        messages.push({
          role: 'assistant',
          content: m.content ?? null,
          tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
        });
      } else {
        messages.push({ role: m.role, content: m.content ?? '' });
      }
    }
    const body: Record<string, unknown> = { model: this.opts.model, messages };
    body[this.features.maxCompletionTokens ? 'max_completion_tokens' : 'max_tokens'] = o.maxTokens;
    if (o.tools) {
      body.tools = o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }
    if (o.stop) body.stop = o.stop;
    if (o.stream) {
      body.stream = true;
      if (this.features.streamOptions) body.stream_options = { include_usage: true };
    }
    if (o.topLogprobs !== undefined) {
      body.logprobs = true;
      body.top_logprobs = o.topLogprobs;
    }
    if (o.lowEffort && this.features.reasoningEffort && this.opts.info.reasoning === true) body.reasoning_effort = 'low';
    o.patch?.(body);
    return body;
  }

  /** Adjust features after a 4xx that names a parameter we can drop or rename. Returns true to retry. */
  private adapt(res: HttpResult, msg: string): boolean {
    const m = msg.toLowerCase();
    if ((res.status === 401 || res.status === 403) && this.opts.protocol === 'anthropic' && this.opts.auth === 'auto' && !this.features.bearer) {
      this.features.bearer = true;
      return true;
    }
    if (res.status !== 400 && res.status !== 422) return false;
    if (this.opts.protocol === 'anthropic') {
      if (this.features.effort && (m.includes('output_config') || m.includes('effort'))) {
        this.features.effort = false;
        return true;
      }
      return false;
    }
    if (!this.features.maxCompletionTokens && m.includes('max_completion_tokens')) {
      this.features.maxCompletionTokens = true;
      return true;
    }
    if (this.features.maxCompletionTokens && m.includes('max_completion_tokens') && (m.includes('unrecognized') || m.includes('unknown') || m.includes('extra'))) {
      this.features.maxCompletionTokens = false;
      return true;
    }
    if (this.features.reasoningEffort && m.includes('reasoning_effort')) {
      this.features.reasoningEffort = false;
      return true;
    }
    if (this.features.streamOptions && m.includes('stream_options')) {
      this.features.streamOptions = false;
      return true;
    }
    return false;
  }

  async ask(o: AskOptions): Promise<Reply> {
    let attempts = 0;
    let transient = 0;
    for (;;) {
      attempts++;
      const body = this.buildBody(o);
      const res = await this.raw(body, o.stream === true, o.timeoutMs);
      const reply = this.parse(res, o.stream === true, attempts);
      if (!reply.ok && attempts < 4 && this.adapt(res, reply.error ?? '')) continue;
      const retryable = res.networkError !== null || res.status === 429 || res.status >= 500;
      if (!reply.ok && retryable && !o.noRetry && transient < 2) {
        transient++;
        const ra = Number(res.headers['retry-after']);
        const base = this.opts.retryDelayMs ?? 2000;
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20_000) : base * transient;
        if (base > 0) await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      this.logs.push({
        check: o.check,
        label: o.label,
        status: res.status,
        ms: reply.ms,
        ttftMs: reply.ttftMs,
        usage: reply.usage,
        requestId: res.headers['request-id'] ?? res.headers['x-request-id'] ?? null,
        cost: null,
        cacheRequested: JSON.stringify(body).includes('"cache_control"'),
        error: reply.ok ? null : reply.error,
      });
      return reply;
    }
  }

  parse(res: HttpResult, stream: boolean, attempts = 1): Reply {
    const base: Reply = {
      ok: false,
      status: res.status,
      error: null,
      errorType: null,
      id: null,
      model: null,
      object: null,
      text: '',
      thinking: [],
      toolCalls: [],
      stopReason: null,
      stopSequence: null,
      usage: null,
      rawUsage: null,
      content: [],
      logprobs: null,
      headers: res.headers,
      body: res.json,
      http: res,
      ms: res.ms,
      ttftMs: null,
      stream: null,
      attempts,
    };
    if (res.networkError) {
      base.error = `network error: ${res.networkError}`;
      return base;
    }
    if (res.status < 200 || res.status >= 300) {
      const e = errorText(res.json, res.text);
      base.error = `HTTP ${res.status}: ${e.message}`;
      base.errorType = e.type;
      return base;
    }
    if (stream && res.events.length > 0) {
      return this.opts.protocol === 'anthropic' ? this.parseAnthropicStream(res, base) : this.parseOpenaiStream(res, base);
    }
    if (stream) {
      base.stream = {
        events: 0,
        types: [],
        problems: [`expected an event stream, got ${res.headers['content-type'] ?? 'no content-type'}`],
        deltaTimes: [],
        firstEventMs: null,
        firstDeltaMs: null,
        doneMarker: false,
      };
    }
    const j = obj(res.json);
    if (!j) {
      base.error = `response is not JSON: ${res.text.slice(0, 200)}`;
      return base;
    }
    return this.opts.protocol === 'anthropic' ? this.parseAnthropic(j, base) : this.parseOpenai(j, base);
  }

  private parseAnthropic(j: Record<string, unknown>, r: Reply): Reply {
    if (j.type === 'error') {
      const e = errorText(j, '');
      r.error = e.message;
      r.errorType = e.type;
      return r;
    }
    r.ok = true;
    r.id = typeof j.id === 'string' ? j.id : null;
    r.model = typeof j.model === 'string' ? j.model : null;
    r.object = typeof j.type === 'string' ? j.type : null;
    r.stopReason = typeof j.stop_reason === 'string' ? j.stop_reason : null;
    r.stopSequence = typeof j.stop_sequence === 'string' ? j.stop_sequence : null;
    r.rawUsage = obj(j.usage);
    r.usage = anthropicUsage(r.rawUsage);
    r.content = Array.isArray(j.content) ? (j.content.filter((b) => obj(b)) as Record<string, unknown>[]) : [];
    this.collectAnthropicContent(r);
    r.ttftMs = r.ms;
    return r;
  }

  private collectAnthropicContent(r: Reply): void {
    const texts: string[] = [];
    for (const b of r.content) {
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        r.thinking.push({
          type: b.type,
          thinking: typeof b.thinking === 'string' ? b.thinking : '',
          signature: typeof b.signature === 'string' ? b.signature : typeof b.data === 'string' ? b.data : null,
          raw: b,
        });
      } else if (b.type === 'tool_use') {
        const args = typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {});
        const p = typeof b.input === 'string' ? parseArgs(b.input) : { parsed: b.input, parseError: null };
        r.toolCalls.push({ id: typeof b.id === 'string' ? b.id : null, name: String(b.name ?? ''), args, ...p });
      }
    }
    r.text = texts.join('');
  }

  private parseAnthropicStream(res: HttpResult, r: Reply): Reply {
    const problems: string[] = [];
    const types: string[] = [];
    const deltaTimes: number[] = [];
    const blocks = new Map<number, Record<string, unknown> & { _json?: string; _open?: boolean }>();
    let message: Record<string, unknown> | null = null;
    let usage: Record<string, unknown> = {};
    let stopped = false;
    let firstVisible: number | null = null;
    let sawDelta = false;
    for (const ev of res.events) {
      let d: Record<string, unknown> | null = null;
      try {
        d = obj(JSON.parse(ev.data));
      } catch {
        problems.push(`event data is not JSON: ${ev.data.slice(0, 80)}`);
        continue;
      }
      if (!d) continue;
      const type = String(d.type ?? '');
      types.push(type);
      if (ev.event !== null && ev.event !== type) problems.push(`"event: ${ev.event}" line does not match data type "${type}"`);
      if (ev.event === null) problems.push(`event "${type}" has no "event:" line`);
      if (stopped) problems.push(`"${type}" arrived after message_stop`);
      switch (type) {
        case 'message_start': {
          if (message) problems.push('second message_start');
          message = obj(d.message);
          if (!message) problems.push('message_start without a message object');
          usage = { ...(obj(message?.usage) ?? {}) };
          break;
        }
        case 'content_block_start': {
          if (!message) problems.push('content_block_start before message_start');
          const idx = num(d.index);
          const cb = obj(d.content_block);
          if (idx === null || !cb) {
            problems.push('content_block_start without index or content_block');
            break;
          }
          if (blocks.has(idx)) problems.push(`content block ${idx} started twice`);
          blocks.set(idx, { ...cb, _open: true, _json: '' });
          break;
        }
        case 'content_block_delta': {
          const idx = num(d.index);
          const delta = obj(d.delta);
          const b = idx === null ? undefined : blocks.get(idx);
          if (!b || !delta) {
            problems.push(`delta for unknown block ${idx}`);
            break;
          }
          if (!b._open) problems.push(`delta for closed block ${idx}`);
          sawDelta = true;
          deltaTimes.push(ev.t);
          const dt = delta.type;
          if (dt === 'text_delta') {
            b.text = String(b.text ?? '') + String(delta.text ?? '');
            firstVisible ??= ev.t;
          } else if (dt === 'thinking_delta') {
            b.thinking = String(b.thinking ?? '') + String(delta.thinking ?? '');
          } else if (dt === 'signature_delta') {
            b.signature = String(b.signature ?? '') + String(delta.signature ?? '');
          } else if (dt === 'input_json_delta') {
            b._json = (b._json ?? '') + String(delta.partial_json ?? '');
            firstVisible ??= ev.t;
          } else {
            problems.push(`unknown delta type "${String(dt)}"`);
          }
          break;
        }
        case 'content_block_stop': {
          const idx = num(d.index);
          const b = idx === null ? undefined : blocks.get(idx);
          if (!b) problems.push(`stop for unknown block ${idx}`);
          else b._open = false;
          break;
        }
        case 'message_delta': {
          const delta = obj(d.delta);
          if (delta && 'stop_reason' in delta) r.stopReason = typeof delta.stop_reason === 'string' ? delta.stop_reason : null;
          if (delta && typeof delta.stop_sequence === 'string') r.stopSequence = delta.stop_sequence;
          const u = obj(d.usage);
          if (u) {
            for (const [k, v] of Object.entries(u)) if (v !== null && v !== undefined) usage[k] = v;
          } else problems.push('message_delta without usage');
          break;
        }
        case 'message_stop':
          stopped = true;
          break;
        case 'ping':
          break;
        case 'error': {
          const e = obj(d.error);
          r.error = `stream error: ${String(e?.message ?? ev.data)}`;
          r.errorType = typeof e?.type === 'string' ? e.type : null;
          break;
        }
        default:
          problems.push(`unknown event type "${type}"`);
      }
    }
    if (!message) problems.push('no message_start event');
    if (!stopped) problems.push('stream ended without message_stop');
    if (!types.includes('message_delta')) problems.push('no message_delta event');
    for (const [idx, b] of blocks) if (b._open) problems.push(`content block ${idx} never stopped`);
    if (res.sseJunkLines > 0) problems.push(`${res.sseJunkLines} lines that are not SSE fields`);

    r.content = [...blocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, b]) => {
        const { _json, _open, ...rest } = b;
        void _open;
        if (rest.type === 'tool_use') {
          const p = parseArgs(_json ?? '');
          rest.input = p.parsed ?? _json;
        }
        return rest;
      });
    // Tool arguments come from the deltas; keep the raw text so a broken stream shows up.
    const jsonByBlock = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b._json ?? '');
    const m = message as Record<string, unknown> | null;
    r.id = typeof m?.id === 'string' ? m.id : null;
    r.model = typeof m?.model === 'string' ? m.model : null;
    r.object = typeof m?.type === 'string' ? m.type : null;
    r.rawUsage = usage;
    r.usage = anthropicUsage(usage);
    this.collectAnthropicContent(r);
    r.toolCalls.forEach((c, i) => {
      const toolBlocks = r.content.map((b, bi) => ({ b, raw: jsonByBlock[bi] })).filter((x) => x.b.type === 'tool_use');
      const raw = toolBlocks[i]?.raw ?? c.args;
      const p = parseArgs(raw);
      c.args = raw;
      c.parsed = p.parsed;
      c.parseError = p.parseError;
    });
    r.ttftMs = firstVisible;
    r.stream = {
      events: res.events.length,
      types,
      problems,
      deltaTimes,
      firstEventMs: res.events[0]?.t ?? null,
      firstDeltaMs: deltaTimes[0] ?? null,
      doneMarker: stopped,
    };
    r.ok = r.error === null && !!message;
    if (!message && !r.error) r.error = 'stream had no message_start';
    return r;
  }

  private parseOpenai(j: Record<string, unknown>, r: Reply): Reply {
    if (j.error) {
      const e = errorText(j, '');
      r.error = e.message;
      r.errorType = e.type;
      return r;
    }
    r.ok = true;
    r.id = typeof j.id === 'string' ? j.id : null;
    r.model = typeof j.model === 'string' ? j.model : null;
    r.object = typeof j.object === 'string' ? j.object : null;
    r.rawUsage = obj(j.usage);
    r.usage = openaiUsage(r.rawUsage);
    const choice = Array.isArray(j.choices) ? obj(j.choices[0]) : null;
    if (!choice) {
      r.ok = false;
      r.error = 'response has no choices';
      return r;
    }
    r.stopReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;
    const msg = obj(choice.message);
    r.text = typeof msg?.content === 'string' ? msg.content : '';
    const reasoning = msg?.reasoning_content ?? msg?.reasoning;
    if (typeof reasoning === 'string' && reasoning) {
      r.thinking.push({ type: 'thinking', thinking: reasoning, signature: null, raw: { reasoning } });
    }
    const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
    for (const c of calls) {
      const co = obj(c);
      const fn = obj(co?.function);
      const args = typeof fn?.arguments === 'string' ? fn.arguments : JSON.stringify(fn?.arguments ?? {});
      r.toolCalls.push({ id: typeof co?.id === 'string' ? co.id : null, name: String(fn?.name ?? ''), args, ...parseArgs(args) });
    }
    const lp = obj(choice.logprobs);
    if (lp && Array.isArray(lp.content)) {
      r.logprobs = lp.content.map((t) => {
        const to = obj(t) ?? {};
        return {
          token: String(to.token ?? ''),
          logprob: typeof to.logprob === 'number' ? to.logprob : NaN,
          bytes: Array.isArray(to.bytes) ? (to.bytes as number[]) : null,
          top: Array.isArray(to.top_logprobs) ? to.top_logprobs.length : 0,
        };
      });
    }
    r.ttftMs = r.ms;
    return r;
  }

  private parseOpenaiStream(res: HttpResult, r: Reply): Reply {
    const problems: string[] = [];
    const types: string[] = [];
    const deltaTimes: number[] = [];
    const calls = new Map<number, { id: string | null; name: string; args: string }>();
    let done = false;
    let id: string | null = null;
    let firstVisible: number | null = null;
    let reasoning = '';
    const texts: string[] = [];
    for (const ev of res.events as SseEvent[]) {
      if (ev.data.trim() === '[DONE]') {
        done = true;
        continue;
      }
      if (done) problems.push('data after [DONE]');
      let d: Record<string, unknown> | null = null;
      try {
        d = obj(JSON.parse(ev.data));
      } catch {
        problems.push(`chunk is not JSON: ${ev.data.slice(0, 80)}`);
        continue;
      }
      if (!d) continue;
      if (d.error) {
        const e = errorText(d, '');
        r.error = `stream error: ${e.message}`;
        continue;
      }
      types.push(String(d.object ?? '(no object)'));
      if (d.object !== undefined && d.object !== 'chat.completion.chunk') problems.push(`chunk object is "${String(d.object)}"`);
      if (typeof d.id === 'string') {
        if (id !== null && d.id !== id && d.id !== '') problems.push('chunk ids change within one stream');
        id ??= d.id;
      }
      if (typeof d.model === 'string') r.model ??= d.model;
      const u = obj(d.usage);
      if (u) {
        r.rawUsage = u;
        r.usage = openaiUsage(u);
      }
      const choices = Array.isArray(d.choices) ? d.choices : [];
      for (const c of choices) {
        const co = obj(c);
        const delta = obj(co?.delta);
        if (typeof co?.finish_reason === 'string') r.stopReason = co.finish_reason;
        if (!delta) continue;
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          texts.push(delta.content);
          deltaTimes.push(ev.t);
          firstVisible ??= ev.t;
        }
        const rc = delta.reasoning_content ?? delta.reasoning;
        if (typeof rc === 'string' && rc.length > 0) {
          reasoning += rc;
          deltaTimes.push(ev.t);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const t = obj(tc);
            const idx = num(t?.index);
            if (idx === null) {
              problems.push('tool call delta without index');
              continue;
            }
            const fn = obj(t?.function);
            const cur = calls.get(idx) ?? { id: null, name: '', args: '' };
            if (typeof t?.id === 'string' && t.id) cur.id = t.id;
            if (typeof fn?.name === 'string') cur.name += fn.name;
            if (typeof fn?.arguments === 'string') cur.args += fn.arguments;
            calls.set(idx, cur);
            deltaTimes.push(ev.t);
            firstVisible ??= ev.t;
          }
        }
      }
    }
    if (!done) problems.push('stream ended without data: [DONE]');
    if (res.sseJunkLines > 0) problems.push(`${res.sseJunkLines} lines that are not SSE fields`);
    r.id = id;
    r.object = 'chat.completion.chunk';
    r.text = texts.join('');
    if (reasoning) r.thinking.push({ type: 'thinking', thinking: reasoning, signature: null, raw: { reasoning } });
    r.toolCalls = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => ({ id: c.id, name: c.name, args: c.args, ...parseArgs(c.args) }));
    r.ttftMs = firstVisible;
    r.stream = {
      events: res.events.length,
      types,
      problems,
      deltaTimes,
      firstEventMs: res.events[0]?.t ?? null,
      firstDeltaMs: deltaTimes[0] ?? null,
      doneMarker: done,
    };
    r.ok = r.error === null;
    return r;
  }
}
