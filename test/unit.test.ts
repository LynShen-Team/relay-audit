import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tamper } from '../src/checks/thinking.js';
import { bestMatch, matchDeltas } from '../src/checks/tokenizer.js';
import { lookupModel, normalizeModelId, probeSet, referenceFile, vendorFromText } from '../src/data.js';
import { anthropicUsage, apiRoot, openaiUsage } from '../src/endpoint.js';
import { contradiction, errorShapeClue, parseLimitError } from '../src/fingerprints.js';
import { costOf, findPrice, parsePrices } from '../src/prices.js';
import { safeUrl } from '../src/report/style.js';
import { SseParser } from '../src/sse.js';
import { candidates, countSync, loadTokenizers, probePrompts } from '../src/tokens.js';
import { modelVerdict } from '../src/verdict.js';

test('SSE parser handles split chunks, CRLF and comments', () => {
  const p = new SseParser();
  const events = [
    ...p.feed('event: message_start\r\ndata: {"a"', 1),
    ...p.feed(':1}\r\n\r\n: keep-alive\n\nevent: ping\ndata: {}\n', 2),
    ...p.feed('\ndata: [DONE]', 3),
    ...p.end(4),
  ];
  assert.deepEqual(
    events.map((e) => [e.event, e.data]),
    [
      ['message_start', '{"a":1}'],
      ['ping', '{}'],
      [null, '[DONE]'],
    ],
  );
  assert.equal(p.junkLines, 0);
});

test('apiRoot adds /v1 unless a version segment is present', () => {
  assert.equal(apiRoot('https://api.example.com'), 'https://api.example.com/v1');
  assert.equal(apiRoot('https://api.example.com/'), 'https://api.example.com/v1');
  assert.equal(apiRoot('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(apiRoot('https://api.example.com/api/paas/v4'), 'https://api.example.com/api/paas/v4');
  assert.equal(apiRoot('https://api.example.com/anthropic'), 'https://api.example.com/anthropic/v1');
});

test('model ids are normalized and looked up', () => {
  assert.equal(normalizeModelId('anthropic/claude-opus-5-5'), 'claude-opus-5-5');
  assert.equal(normalizeModelId('us.anthropic.claude-sonnet-4-5-20250929-v1:0'), 'claude-sonnet-4-5-20250929');
  assert.equal(normalizeModelId('claude-sonnet-4-6[1m]'), 'claude-sonnet-4-6');
  const opus = lookupModel('claude-opus-5-5');
  assert.equal(opus.vendor, 'anthropic');
  assert.equal(opus.maxOutput, 128000);
  assert.equal(lookupModel('claude-opus-5').name, 'Claude Opus 5');
  assert.equal(lookupModel('gpt-4o-mini').tokenizer, 'o200k_base');
  assert.equal(lookupModel('deepseek-chat').tokenizer, 'deepseek-v4');
  assert.equal(lookupModel('glm-5.3').tokenizer, 'glm-5.3');
  assert.equal(lookupModel('gpt-6-astra').vendor, 'openai');
  assert.equal(lookupModel('some-unknown-model').vendor, null);
  assert.equal(vendorFromText('Anthropic'), 'anthropic');
  assert.equal(vendorFromText('I was trained by OpenAI.'), 'openai');
  assert.equal(vendorFromText('nobody'), null);
});

test('bundled o200k/cl100k reference counts agree with js-tiktoken', async () => {
  await loadTokenizers();
  const ref = referenceFile();
  assert.equal(ref.probes_version, probeSet().version);
  const prompts = probePrompts();
  for (const name of ['o200k_base', 'cl100k_base'] as const) {
    const row = ref.tokenizers.find((t) => t.id === name)!;
    const base = countSync(prompts[0].content, name);
    assert.equal(base, row.base, `${name} base`);
    for (const p of prompts.slice(1)) assert.equal(countSync(p.content, name) - base, row.deltas[p.id], `${name} ${p.id}`);
  }
});

test('every reference tokenizer is recognized as itself', () => {
  const cands = candidates();
  for (const c of cands) {
    const hit = bestMatch(matchDeltas(c.deltas, cands));
    assert.equal(hit?.candidate.id, c.id, `${c.id} should be recognized as itself`);
  }
  // Identical tokenizers are merged into one candidate.
  const ds = cands.find((c) => c.ids.includes('deepseek-v4'))!;
  assert.ok(ds.ids.includes('deepseek-v3'));
});

test('usage is normalized for both protocols', () => {
  assert.deepEqual(anthropicUsage({ input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 5 }), {
    promptTotal: 110,
    input: 10,
    cacheRead: 100,
    cacheWrite: 0,
    output: 5,
    reasoning: null,
  });
  assert.equal(openaiUsage({ prompt_tokens: 2000, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1920 } })!.input, 80);
  assert.equal(openaiUsage({ prompt_tokens: 2000, completion_tokens: 3, prompt_cache_hit_tokens: 1000 })!.cacheRead, 1000);
});

test('limit errors reveal the upstream limit and model', () => {
  const a = parseLimitError('max_tokens: 10000000 > 64000, which is the maximum allowed number of output tokens for claude-sonnet-4-5-20250929');
  assert.equal(a.maxOutput, 64000);
  assert.equal(a.model, 'claude-sonnet-4-5-20250929');
  assert.equal(a.points, 'anthropic');
  const o = parseLimitError('max_tokens is too large: 10000000. This model supports at most 16384 completion tokens, whereas you provided 10000000.');
  assert.equal(o.maxOutput, 16384);
  assert.equal(o.points, 'openai');
  const d = parseLimitError('Invalid max_tokens value, the valid range of max_tokens is [1, 8192]');
  assert.equal(d.maxOutput, 8192);
  assert.equal(d.points, 'deepseek');
  assert.equal(parseLimitError('something else').maxOutput, null);
});

test('error shapes and contradictions', () => {
  assert.equal(errorShapeClue({ type: 'error', error: { type: 'invalid_request_error', message: 'x' } })!.points, 'anthropic');
  assert.equal(errorShapeClue({ error: { message: 'x', type: 'new_api_error' } })!.points, 'one-api/new-api');
  assert.equal(errorShapeClue({ error: { message: 'x', type: 'invalid_request_error', param: null, code: null } })!.points, 'openai');
  assert.equal(errorShapeClue({ type: 'error', error: { type: '<nil>', message: 'x' } })!.points, 'relay');
  assert.equal(contradiction('anthropic', 'aws-bedrock'), null);
  assert.equal(contradiction('anthropic', 'deepseek'), 'high');
  assert.equal(contradiction('openai', 'azure-openai'), null);
  assert.equal(contradiction('deepseek', 'deepseek'), null);
  assert.equal(contradiction('deepseek', 'anthropic'), 'high');
});

test('tampered signatures stay base64 but differ', () => {
  const sig = 'EqQBCkYIBRgCIkB'.repeat(10) + '==';
  const t = tamper(sig);
  assert.notEqual(t, sig);
  assert.equal(t.length, sig.length);
  assert.match(t, /^[A-Za-z0-9+/=]+$/);
});

test('price formats: simple, pricebook with tiers, litellm', () => {
  const simple = parsePrices({ currency: 'USD', models: { 'claude-opus-5-5': { input: 4, output: 20, cache_read: 0.2, cache_write: 5 } } }, 'x');
  assert.equal(simple.format, 'simple');
  const p = findPrice(simple, 'anthropic/claude-opus-5-5')!;
  assert.ok(p);
  const cost = costOf(p, { promptTotal: 1_100_000, input: 100_000, cacheRead: 1_000_000, cacheWrite: 0, output: 10_000, reasoning: null })!;
  assert.ok(Math.abs(cost - (0.4 + 0.2 + 0.2)) < 1e-9);

  const book = parsePrices(
    {
      providers: [
        {
          provider: { id: 'example' },
          models: [
            {
              id: 'example-large-2',
              aliases: ['example-large-latest'],
              context_window: 256000,
              max_output: 32000,
              prices: [
                { currency: 'USD', input: 2, output: 8, cache_read: 0.2, when: { input_tokens_lte: 200000 } },
                { currency: 'USD', input: 4, output: 16, when: { input_tokens_gt: 200000 } },
                { tier: 'batch', currency: 'USD', input: 1, output: 4 },
              ],
            },
          ],
        },
      ],
    },
    'y',
  );
  assert.equal(book.format, 'pricebook');
  const bp = findPrice(book, 'example-large-latest')!;
  assert.equal(bp.rows.length, 2);
  assert.equal(bp.maxOutput, 32000);
  const small = costOf(bp, { promptTotal: 1000, input: 1000, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: null })!;
  const large = costOf(bp, { promptTotal: 300000, input: 300000, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: null })!;
  assert.ok(Math.abs(small - 0.002) < 1e-9);
  assert.ok(Math.abs(large - 1.2) < 1e-9);

  const lite = parsePrices({ sample_spec: {}, 'gpt-4o': { input_cost_per_token: 2.5e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 1.25e-6, max_output_tokens: 16384 } }, 'z');
  assert.equal(lite.format, 'litellm');
  const lp = findPrice(lite, 'gpt-4o')!;
  assert.equal(lp.rows[0].input, 2.5);
  assert.equal(lp.rows[0].cacheRead, 1.25);
});

test('published pricebook records: long cache writes, dated and time-of-day rows, keys', () => {
  const t = parsePrices(
    {
      version: 1,
      unit: 'per 1M tokens',
      models: [
        {
          key: 'example/m-1',
          provider: 'example',
          id: 'm-1',
          aliases: [],
          context_window: 1000000,
          max_output: 64000,
          prices: [
            { tier: 'standard', region: null, currency: 'CNY', input: 2, output: 8, cache_read: 0.5, cache_write: null, cache_write_long: 4, when: { time: 'peak' }, from: null, until: null },
            { tier: 'standard', region: null, currency: 'CNY', input: 1, output: 4, cache_read: 0.25, cache_write: null, cache_write_long: null, when: null, from: null, until: null },
            { tier: 'standard', region: null, currency: 'CNY', input: 9, output: 9, when: null, from: '2999-01-01', until: null },
            { tier: 'standard', region: 'intl', currency: 'USD', input: 0.3, output: 1.2, when: null },
          ],
        },
      ],
    },
    'book',
  );
  const p = findPrice(t, 'example/m-1')!;
  assert.ok(p);
  assert.equal(p.rows.length, 2);
  assert.equal(p.rows[0].input, 1, 'unconditional row first');
  assert.equal(p.rows[0].currency, 'CNY');
  assert.equal(p.rows[1].cacheWrite1h, 4);
  assert.equal(p.maxOutput, 64000);
});

test('model verdict combines evidence', () => {
  assert.equal(modelVerdict('m', [{ topic: 'model', direction: 'contradicts', strength: 'high', text: 'a' }, { topic: 'model', direction: 'supports', strength: 'high', text: 'b' }]).status, 'fail');
  assert.equal(modelVerdict('m', [{ topic: 'model', direction: 'supports', strength: 'high', text: 'b' }]).status, 'pass');
  assert.equal(modelVerdict('m', [{ topic: 'model', direction: 'supports', strength: 'low', text: 'b' }]).status, 'info');
  assert.equal(modelVerdict('m', [{ topic: 'model', direction: 'contradicts', strength: 'medium', text: 'a' }]).status, 'warn');
});

test('credentials are stripped from printed URLs', () => {
  assert.equal(safeUrl('https://user:pw@api.example.com/v1?api_key=abc&x=1'), 'https://api.example.com/v1?api_key=REDACTED&x=1');
});
