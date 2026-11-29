/**
 * A fake model endpoint for tests. One server speaks both protocols; a profile decides
 * whether it behaves like a genuine upstream or like a dishonest relay.
 */
import { createHash, createHmac } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { probeSet, referenceFile } from '../src/data.js';
import { countSync, loadTokenizers, piecesSync } from '../src/tokens.js';

export interface Profile {
  /** How input/output tokens are counted. 'claude-like' is a made-up tokenizer that matches no reference. */
  tokenizer: 'o200k_base' | 'claude-like' | 'deepseek-v3';
  /** Formatting tokens added to every prompt. */
  overhead: number;
  /** Tokens of an injected system prompt (billed to the caller). */
  hiddenPrompt: number;
  cache: 'real' | 'none' | 'fake-first';
  validateSignature: boolean;
  /** Message id style for Anthropic-protocol replies. */
  anthropicId: 'native' | 'chatcmpl';
  openaiId: 'native' | 'uuid';
  usageStyle: 'native' | 'deepseek';
  streaming: 'real' | 'buffered' | 'broken';
  parallelTools: 'ok' | 'merged';
  company: string;
  /** Limit error for an oversized max_tokens; null = accept and clamp silently. */
  limitError: string | null;
  logprobs: boolean;
  /** Cap on output tokens regardless of max_tokens. */
  outputCap: number | null;
  /** Drop the middle of prompts longer than this many characters. */
  truncateOver: number | null;
  /** Bill cache writes on tool requests that did not ask for caching (relay adds cache_control). */
  autoCacheTools?: boolean;
}

export const GENUINE_CLAUDE: Profile = {
  tokenizer: 'claude-like',
  overhead: 7,
  hiddenPrompt: 0,
  cache: 'real',
  validateSignature: true,
  anthropicId: 'native',
  openaiId: 'native',
  usageStyle: 'native',
  streaming: 'real',
  parallelTools: 'ok',
  company: 'Anthropic',
  limitError: 'max_tokens: 10000000 > 128000, which is the maximum allowed number of output tokens for claude-opus-5-5',
  logprobs: false,
  outputCap: null,
  truncateOver: null,
};

export const FAKE_CLAUDE: Profile = {
  ...GENUINE_CLAUDE,
  tokenizer: 'o200k_base',
  hiddenPrompt: 2400,
  cache: 'none',
  validateSignature: false,
  anthropicId: 'chatcmpl',
  streaming: 'buffered',
  parallelTools: 'merged',
  company: 'OpenAI',
  limitError: null,
};

export const GENUINE_GPT: Profile = {
  ...GENUINE_CLAUDE,
  tokenizer: 'o200k_base',
  company: 'OpenAI',
  limitError: 'max_tokens is too large: 10000000. This model supports at most 16384 completion tokens, whereas you provided 10000000.',
  logprobs: true,
};

export const DEEPSEEK_AS_GPT: Profile = {
  ...GENUINE_GPT,
  tokenizer: 'deepseek-v3',
  openaiId: 'uuid',
  usageStyle: 'deepseek',
  company: 'DeepSeek',
  limitError: 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]',
  logprobs: false,
};

const SECRET = 'mock-signing-secret';
const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function words(n: number): string {
  if (n < 20) return NUM_WORDS[n];
  const t = TENS[Math.floor(n / 10)];
  return n % 10 ? `${t}-${NUM_WORDS[n % 10]}` : t;
}

type Json = Record<string, any>;

interface Turn {
  text: string;
  thinking: string | null;
  toolCalls: { id: string; name: string; input: Json }[];
  stop: 'end' | 'max' | 'stop' | 'tool';
  stopSequence: string | null;
}

export class MockServer {
  server: Server;
  url = '';
  requests: { path: string; body: Json; headers: Record<string, string | string[] | undefined> }[] = [];
  private cacheSeen = new Set<string>();
  private refCounts = new Map<string, number>();

  constructor(public profile: Profile) {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: String(e) } }));
      });
    });
  }

  async start(): Promise<string> {
    await loadTokenizers();
    const ref = referenceFile().tokenizers.find((t) => t.id === 'deepseek-v3')!;
    const p = probeSet();
    this.refCounts.set(p.prefix + p.suffix, ref.base);
    for (const x of p.probes) this.refCounts.set(p.prefix + x.text + p.suffix, ref.base + ref.deltas[x.id]);
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections?.();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  count(text: string): number {
    if (this.profile.tokenizer === 'deepseek-v3') {
      const hit = this.refCounts.get(text);
      if (hit !== undefined) return hit;
    }
    const n = countSync(text);
    return this.profile.tokenizer === 'claude-like' ? Math.ceil(n * 1.3) + 1 : n;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as Json) : {};
    const path = (req.url ?? '').replace(/\?.*$/, '');
    this.requests.push({ path, body, headers: req.headers });
    const auth = req.headers['x-api-key'] ?? (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (auth !== 'test-key') return this.json(res, 401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    if (req.method === 'GET' && path.startsWith('/v1/models/')) {
      return this.json(res, 200, { type: 'model', id: decodeURIComponent(path.slice(11)), display_name: 'Mock', max_input_tokens: 1000000, max_tokens: 128000 });
    }
    if (req.method === 'GET' && path === '/v1/models') {
      return this.json(res, 200, { object: 'list', data: [{ id: 'gpt-4o', object: 'model', owned_by: 'openai' }] });
    }
    if (path === '/v1/messages') return this.anthropic(body, res);
    if (path === '/v1/chat/completions') return this.openai(body, res);
    this.json(res, 404, { error: { message: 'not found' } });
  }

  private json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  }

  /** Decide what the "model" says. */
  private respond(system: string, msgs: { role: string; text: string; toolResult: boolean }[], tools: boolean, maxTokens: number, stop: string[] | null): Turn {
    const last = msgs[msgs.length - 1]?.text ?? '';
    const turn: Turn = { text: 'OK', thinking: null, toolCalls: [], stop: 'end', stopSequence: null };
    const all = `${system}\n${msgs.map((m) => m.text).join('\n')}`;
    if (msgs[msgs.length - 1]?.toolResult) turn.text = 'It is 17°C with light rain in Paris.';
    else if (tools && /Paris and in Tokyo/.test(last)) {
      turn.toolCalls = [
        { id: `toolu_01${'A'.repeat(20)}`, name: 'get_weather', input: { city: 'Paris' } },
        { id: `toolu_01${'B'.repeat(20)}`, name: 'get_weather', input: { city: 'Tokyo' } },
      ];
      turn.text = '';
      turn.stop = 'tool';
    } else if (tools && /weather in (\w+)/.test(last)) {
      const city = last.match(/weather in (\w+)/)![1];
      turn.toolCalls = [{ id: `toolu_01${'C'.repeat(20)}`, name: 'get_weather', input: { city } }];
      turn.text = '';
      turn.stop = 'tool';
    } else if (/"company"/.test(last)) turn.text = JSON.stringify({ company: this.profile.company, model: 'mock-model', knowledge_cutoff: '2025-01' });
    else if (/has_instructions/.test(last)) turn.text = JSON.stringify({ has_instructions: this.profile.hiddenPrompt > 0, first_words: '' });
    else if (/Count from 1 to 50/.test(last)) turn.text = Array.from({ length: 50 }, (_, i) => i + 1).join(' ');
    else if (/Count from 1 to 20/.test(last)) turn.text = Array.from({ length: 20 }, (_, i) => i + 1).join(', ');
    else if (/A train leaves at 14:37/.test(last)) {
      turn.thinking = '283/71 h + 12 min + 159/53 h = about 7 h 11 min.';
      turn.text = '21:48';
    } else if (/code for vault Juniper/.test(last)) turn.text = all.match(/The code for vault Juniper is ([A-Z0-9-]+)/)?.[1] ?? 'unknown';
    else if (/vaults Amber, Birch and Cedar/.test(last)) {
      const find = (l: string) => all.match(new RegExp(`The code for vault ${l} is ([A-Z0-9-]+)`))?.[1] ?? '';
      turn.text = JSON.stringify({ Amber: find('Amber'), Birch: find('Birch'), Cedar: find('Cedar') });
    } else if (/numbers from one to eighty/.test(last)) turn.text = Array.from({ length: 80 }, (_, i) => words(i + 1)).join(', ');
    else if (/Repeat this sentence exactly/.test(last)) turn.text = last.replace(/^.*?: /, '');
    else if (/integers from 1 to 1000000/.test(last)) turn.text = Array.from({ length: 40000 }, (_, i) => i + 1).join('\n');
    if (stop) {
      for (const s of stop) {
        const i = turn.text.indexOf(s);
        if (i >= 0) {
          turn.text = turn.text.slice(0, i);
          turn.stop = 'stop';
          turn.stopSequence = s;
        }
      }
    }
    const cap = Math.min(maxTokens, this.profile.outputCap ?? Infinity);
    if (turn.toolCalls.length === 0 && this.count(turn.text) > cap) {
      const pieces = piecesSync(turn.text);
      let out = '';
      let n = 0;
      for (const p of pieces) {
        if (this.count(out + p) > cap) break;
        out += p;
        n++;
      }
      void n;
      turn.text = out;
      turn.stop = 'max';
    }
    return turn;
  }

  private sign(thinking: string): string {
    const mac = createHmac('sha256', SECRET).update(thinking).digest('base64');
    return (mac + createHash('sha512').update(mac).digest('base64')).replace(/=/g, '') + 'AAAA';
  }

  private truncate(text: string): string {
    const lim = this.profile.truncateOver;
    if (lim === null || text.length <= lim) return text;
    return text.slice(0, lim / 2) + text.slice(text.length - lim / 2);
  }

  private anthropic(body: Json, res: ServerResponse): void {
    const p = this.profile;
    const maxTokens = Number(body.max_tokens);
    if (maxTokens > 128000) {
      if (p.limitError) return this.json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: p.limitError } });
    }
    const system = typeof body.system === 'string' ? body.system : Array.isArray(body.system) ? body.system.map((b: Json) => b.text).join('\n') : '';
    const cached = Array.isArray(body.system) && body.system.some((b: Json) => b.cache_control);
    const msgs: { role: string; text: string; toolResult: boolean }[] = [];
    for (const m of body.messages ?? []) {
      if (typeof m.content === 'string') msgs.push({ role: m.role, text: this.truncate(m.content), toolResult: false });
      else if (Array.isArray(m.content)) {
        let text = '';
        let toolResult = false;
        for (const b of m.content) {
          if (b.type === 'text') text += b.text;
          else if (b.type === 'tool_result') toolResult = true;
          else if (b.type === 'tool_use') text += '';
          else if (b.type === 'thinking') {
            if (p.validateSignature && b.signature !== this.sign(b.thinking)) {
              return this.json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'messages.1.content.0: Invalid `signature` in `thinking` block' } });
            }
          } else return this.json(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: `messages.0.content.0: Input tag '${b.type}' found using 'type' does not match any of the expected tags` } });
        }
        msgs.push({ role: m.role, text, toolResult });
      }
    }
    const turn = this.respond(system, msgs, Array.isArray(body.tools), Math.min(maxTokens, 128000), body.stop_sequences ?? null);
    const promptText = system + msgs.map((m) => m.text).join('');
    const sysTokens = system ? this.count(system) : 0;
    const msgTokens = msgs.reduce((a, m) => a + this.count(m.text), 0);
    let cacheRead = 0;
    let cacheWrite = 0;
    const key = createHash('sha256').update(system).digest('hex');
    if (cached && p.cache === 'real') {
      if (this.cacheSeen.has(key)) cacheRead = sysTokens;
      else cacheWrite = sysTokens;
      this.cacheSeen.add(key);
    } else if (cached && p.cache === 'fake-first') cacheRead = sysTokens;
    if (!cached && p.autoCacheTools && body.tools) cacheWrite = 300;
    void promptText;
    const total = sysTokens + msgTokens + p.overhead + p.hiddenPrompt + (body.tools ? 300 : 0);
    const usage = {
      input_tokens: total - cacheRead - cacheWrite,
      cache_creation_input_tokens: cacheWrite,
      cache_read_input_tokens: cacheRead,
      cache_creation: { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: 0 },
      output_tokens: this.count(turn.text) + (turn.thinking ? this.count(turn.thinking) : 0) + turn.toolCalls.length * 20,
      service_tier: 'standard',
    };
    const id = p.anthropicId === 'native' ? `msg_01${'X'.repeat(22)}` : `chatcmpl-${'y'.repeat(29)}`;
    const content: Json[] = [];
    if (turn.thinking) content.push({ type: 'thinking', thinking: turn.thinking, signature: this.sign(turn.thinking) });
    if (turn.text) content.push({ type: 'text', text: turn.text });
    for (const c of turn.toolCalls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input });
    const stopReason = { end: 'end_turn', max: 'max_tokens', stop: 'stop_sequence', tool: 'tool_use' }[turn.stop];
    const headers: Record<string, string> = p.anthropicId === 'native' ? { 'request-id': `req_011C${'Q'.repeat(20)}`, 'anthropic-ratelimit-requests-limit': '4000' } : { 'x-oneapi-request-id': '20261130' };
    if (!body.stream) {
      return this.json(res, 200, { id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stopReason, stop_sequence: turn.stopSequence, usage }, headers);
    }
    const events: [string, Json][] = [];
    events.push(['message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }]);
    content.forEach((b, index) => {
      if (b.type === 'text') {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]);
        for (const piece of b.text.match(/[\s\S]{1,12}/g) ?? []) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } }]);
      } else if (b.type === 'thinking') {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } }]);
      } else {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }]);
        const js = JSON.stringify(b.input);
        for (const piece of js.match(/[\s\S]{1,5}/g) ?? []) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } }]);
      }
      events.push(['content_block_stop', { type: 'content_block_stop', index }]);
    });
    events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: turn.stopSequence }, usage: { output_tokens: usage.output_tokens } }]);
    if (p.streaming !== 'broken') events.push(['message_stop', { type: 'message_stop' }]);
    this.sse(res, events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`), headers);
  }

  private sse(res: ServerResponse, frames: string[], headers: Record<string, string>): void {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...headers });
    if (this.profile.streaming === 'buffered') {
      setTimeout(() => res.end(frames.join('')), 300);
      return;
    }
    let i = 0;
    const tick = () => {
      if (i >= frames.length) return res.end();
      res.write(frames[i++]);
      setTimeout(tick, 5);
    };
    tick();
  }

  private openai(body: Json, res: ServerResponse): void {
    const p = this.profile;
    const maxTokens = Number(body.max_tokens ?? body.max_completion_tokens);
    if (maxTokens > 16384 && p.limitError) return this.json(res, 400, { error: { message: p.limitError, type: 'invalid_request_error', param: 'max_tokens', code: 'invalid_value' } });
    const msgs: { role: string; text: string; toolResult: boolean }[] = [];
    let system = '';
    for (const m of body.messages ?? []) {
      if (!['system', 'user', 'assistant', 'tool', 'developer'].includes(m.role)) {
        return this.json(res, 400, { error: { message: `Invalid value: '${m.role}'.`, type: 'invalid_request_error', param: 'messages[0].role', code: 'invalid_value' } });
      }
      if (m.role === 'system') system += m.content;
      else msgs.push({ role: m.role, text: this.truncate(typeof m.content === 'string' ? m.content : ''), toolResult: m.role === 'tool' });
    }
    const turn = this.respond(system, msgs, Array.isArray(body.tools), Math.min(maxTokens, 16384), body.stop ?? null);
    const sysTokens = system ? this.count(system) : 0;
    const total = sysTokens + msgs.reduce((a, m) => a + this.count(m.text), 0) + p.overhead + p.hiddenPrompt;
    let cached = 0;
    const key = createHash('sha256').update(system).digest('hex');
    if (sysTokens >= 1024 && p.cache === 'real') {
      if (this.cacheSeen.has(key)) cached = Math.floor(sysTokens / 128) * 128;
      this.cacheSeen.add(key);
    }
    const out = this.count(turn.text) + turn.toolCalls.length * 15;
    const usage: Json =
      p.usageStyle === 'deepseek'
        ? { prompt_tokens: total, completion_tokens: out, total_tokens: total + out, prompt_cache_hit_tokens: cached, prompt_cache_miss_tokens: total - cached }
        : { prompt_tokens: total, completion_tokens: out, total_tokens: total + out, prompt_tokens_details: { cached_tokens: cached }, completion_tokens_details: { reasoning_tokens: 0 } };
    const id = p.openaiId === 'native' ? 'chatcmpl-B9MBs8CjcvOU2jLn4n570S5qMJKcT' : '6d6e1d4c-3b1a-4f6e-9a57-2f1e0c7d9b11';
    const fp = p.usageStyle === 'deepseek' ? 'fp_3a5770e1b4_prod0820_fp8_kvcache' : 'fp_0ba0d124f1';
    const finish = { end: 'stop', max: 'length', stop: 'stop', tool: 'tool_calls' }[turn.stop];
    const toolCalls = turn.toolCalls.map((c, i) => ({ id: `call_${i}abcdefghijklmnop`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } }));
    if (p.parallelTools === 'merged' && toolCalls.length > 1) {
      toolCalls[0].function.arguments = toolCalls.map((t) => t.function.arguments).join('');
      toolCalls.splice(1);
    }
    const logprobs =
      body.logprobs && p.logprobs
        ? { content: piecesSync(turn.text).map((t) => ({ token: t, logprob: -0.01, bytes: [...Buffer.from(t)], top_logprobs: [{ token: t, logprob: -0.01 }] })) }
        : null;
    if (!body.stream) {
      return this.json(res, 200, {
        id,
        object: 'chat.completion',
        created: 1764460800,
        model: body.model,
        system_fingerprint: fp,
        choices: [{ index: 0, message: { role: 'assistant', content: turn.text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, logprobs, finish_reason: finish }],
        usage,
      }, p.usageStyle === 'native' ? { 'openai-processing-ms': '120', 'x-request-id': 'req_abc' } : {});
    }
    const frames: string[] = [];
    const chunk = (delta: Json, finishReason: string | null = null) =>
      frames.push(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1764460800, model: body.model, system_fingerprint: fp, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
    chunk({ role: 'assistant', content: '' });
    for (const piece of turn.text.match(/[\s\S]{1,12}/g) ?? []) chunk({ content: piece });
    toolCalls.forEach((t, index) => {
      chunk({ tool_calls: [{ index, id: t.id, type: 'function', function: { name: t.function.name, arguments: '' } }] });
      for (const piece of t.function.arguments.match(/[\s\S]{1,5}/g) ?? []) chunk({ tool_calls: [{ index, function: { arguments: piece } }] });
    });
    chunk({}, finish);
    if (body.stream_options?.include_usage) frames.push(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1764460800, model: body.model, choices: [], usage })}\n\n`);
    if (p.streaming !== 'broken') frames.push('data: [DONE]\n\n');
    this.sse(res, frames, {});
  }
}
