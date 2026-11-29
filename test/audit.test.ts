import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { renderMarkdown, renderTerminal, Report, runAudit } from '../src/index.js';
import { DEEPSEEK_AS_GPT, FAKE_CLAUDE, GENUINE_CLAUDE, GENUINE_GPT, MockServer, Profile } from './mock-server.js';

async function audit(profile: Profile, model: string, extra: Partial<Parameters<typeof runAudit>[0]> = {}): Promise<{ report: Report; server: MockServer }> {
  const server = new MockServer(profile);
  const url = await server.start();
  try {
    const report = await runAudit({ baseUrl: url, apiKey: 'test-key', model, retryDelayMs: 0, timeoutMs: 20_000, prices: null, ...extra });
    return { report, server };
  } finally {
    await server.stop();
  }
}

const status = (r: Report, id: string) => r.results.find((x) => x.id === id)?.status;
const verdict = (r: Report, topic: string) => r.verdicts.find((v) => v.topic === topic)!;

describe('genuine Claude endpoint', () => {
  let report: Report;
  before(async () => {
    ({ report } = await audit(GENUINE_CLAUDE, 'claude-opus-5-5'));
  });

  test('model looks genuine', () => {
    assert.equal(report.target.protocol, 'anthropic');
    assert.equal(status(report, 'identity'), 'pass');
    assert.equal(status(report, 'tokenizer'), 'pass');
    assert.equal(status(report, 'thinking'), 'pass');
    assert.notEqual(status(report, 'protocol'), 'fail');
    assert.equal(verdict(report, 'model').status, 'pass', JSON.stringify(verdict(report, 'model')));
  });

  test('caching, tools, streaming and billing pass', () => {
    assert.equal(status(report, 'cache'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'cache')));
    assert.equal(status(report, 'tools'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'tools')));
    assert.equal(status(report, 'streaming'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'streaming')));
    assert.equal(status(report, 'billing'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'billing')));
    assert.equal(status(report, 'logprobs'), 'skip');
    assert.equal(status(report, 'max-output'), undefined, 'deep checks are off by default');
  });

  test('limit probe reads the upstream output limit', () => {
    const p = report.results.find((r) => r.id === 'protocol')!;
    assert.equal((p.data.limitProbe as { maxOutput: number }).maxOutput, 128000);
    assert.equal(verdict(report, 'limits').status, 'pass');
  });

  test('reports render', () => {
    const md = renderMarkdown(report);
    assert.match(md, /## Verdict/);
    assert.match(md, /Tokenizer fingerprint/);
    assert.doesNotMatch(md, /test-key/);
    const term = renderTerminal(report, { color: false, columns: 100 });
    assert.match(term, /Verdict/);
    assert.doesNotMatch(JSON.stringify(report), /test-key/);
  });
});

describe('relay that serves a GPT model as Claude', () => {
  let report: Report;
  before(async () => {
    ({ report } = await audit(FAKE_CLAUDE, 'claude-opus-5-5'));
  });

  test('model verdict is negative', () => {
    assert.equal(status(report, 'tokenizer'), 'fail');
    assert.equal(status(report, 'identity'), 'fail');
    assert.equal(status(report, 'thinking'), 'fail');
    const v = verdict(report, 'model');
    assert.equal(v.status, 'fail');
    assert.ok(v.reasons.some((r) => r.includes('o200k')), v.reasons.join('\n'));
  });

  test('missing cache, hidden prompt and buffered stream are caught', () => {
    assert.equal(status(report, 'cache'), 'fail');
    assert.equal(status(report, 'billing'), 'fail');
    assert.ok((report.results.find((r) => r.id === 'billing')!.data.overheadTokens as number) > 2000);
    assert.equal(status(report, 'streaming'), 'warn');
  });
});

describe('genuine GPT endpoint', () => {
  let report: Report;
  before(async () => {
    ({ report } = await audit(GENUINE_GPT, 'gpt-4o'));
  });
  test('tokenizer and logprobs confirm the claim', () => {
    assert.equal(report.target.protocol, 'openai');
    assert.equal(status(report, 'tokenizer'), 'pass');
    assert.equal(status(report, 'logprobs'), 'pass');
    assert.equal(status(report, 'thinking'), 'skip');
    assert.equal(verdict(report, 'model').status, 'pass', JSON.stringify(verdict(report, 'model')));
    assert.equal(status(report, 'cache'), 'pass');
    assert.equal(status(report, 'tools'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'tools')));
    assert.equal(status(report, 'streaming'), 'pass');
  });
});

describe('DeepSeek served as GPT-4o', () => {
  test('tokenizer, usage format and limit error point at DeepSeek', async () => {
    const { report } = await audit(DEEPSEEK_AS_GPT, 'gpt-4o');
    assert.equal(status(report, 'tokenizer'), 'fail');
    assert.match(report.results.find((r) => r.id === 'tokenizer')!.summary, /DeepSeek/);
    assert.equal(status(report, 'protocol'), 'fail');
    assert.equal(verdict(report, 'model').status, 'fail');
  });
});

describe('broken parallel tool calls', () => {
  test('merged arguments fail the tools check', async () => {
    const { report } = await audit({ ...GENUINE_GPT, parallelTools: 'merged' }, 'gpt-4o', { only: ['tools'] });
    assert.equal(status(report, 'tools'), 'fail');
    assert.match(report.results.find((r) => r.id === 'tools')!.summary, /not valid JSON|no call for/);
  });
});

describe('fabricated cache numbers', () => {
  test('a cache read on a fresh prompt fails', async () => {
    const { report } = await audit({ ...GENUINE_CLAUDE, cache: 'fake-first' }, 'claude-opus-5-5', { only: ['cache'] });
    assert.equal(status(report, 'cache'), 'fail');
    assert.match(report.results.find((r) => r.id === 'cache')!.summary, /brand-new prompt/);
  });
});

describe('cache writes nobody asked for', () => {
  test('are reported by billing', async () => {
    const { report } = await audit({ ...GENUINE_CLAUDE, autoCacheTools: true }, 'claude-opus-5-5', { only: ['tools'] });
    const b = report.results.find((r) => r.id === 'billing')!;
    assert.equal(b.status, 'warn', JSON.stringify(b));
    assert.match(b.summary, /without cache_control/);
  });
});

describe('deep checks', () => {
  test('pass on an honest endpoint', async () => {
    const { report } = await audit(GENUINE_CLAUDE, 'claude-opus-5-5', { only: ['max-output', 'context'], maxOutputTokens: 300, contextTokens: 3000 });
    assert.equal(status(report, 'max-output'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'max-output')));
    assert.equal(status(report, 'context'), 'pass', JSON.stringify(report.results.find((r) => r.id === 'context')));
  });
  test('catch capped output and truncated prompts', async () => {
    const { report } = await audit({ ...GENUINE_CLAUDE, outputCap: 150, truncateOver: 4000 }, 'claude-opus-5-5', {
      only: ['max-output', 'context'],
      maxOutputTokens: 300,
      contextTokens: 3000,
    });
    assert.equal(status(report, 'max-output'), 'fail');
    assert.equal(status(report, 'context'), 'fail');
  });
});

describe('prices and plan', () => {
  test('the plan carries a cost estimate and requests are priced', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'relay-audit-'));
    const file = join(dir, 'prices.json');
    await writeFile(file, JSON.stringify({ currency: 'USD', models: { 'claude-opus-5-5': { input: 4, output: 20, cache_read: 0.2, cache_write: 5 } } }));
    let planned = 0;
    const { report } = await audit(GENUINE_CLAUDE, 'claude-opus-5-5', {
      prices: file,
      only: ['identity'],
      confirm: async (plan) => {
        planned = plan.cost ?? -1;
        return true;
      },
    });
    assert.ok(planned > 0);
    assert.ok((report.cost.expected ?? 0) > 0);
    assert.ok(report.requests.every((q) => q.usage === null || q.cost !== null));
  });

  test('an unreachable default price list does not stop the run', async () => {
    const offline: typeof fetch = (input, init) =>
      String(input).startsWith('https://') ? Promise.reject(new Error('offline')) : fetch(input, init);
    let note: string | null = null;
    const { report } = await audit(GENUINE_CLAUDE, 'claude-opus-5-5', {
      prices: undefined,
      fetchImpl: offline,
      only: ['identity'],
      confirm: async (plan) => {
        note = plan.priceNote;
        return true;
      },
    });
    assert.match(String(note), /default price list unavailable/);
    assert.equal(report.results.find((r) => r.id === 'identity')?.status, 'pass');
  });

  test('a declined plan sends nothing', async () => {
    const { report, server } = await audit(GENUINE_CLAUDE, 'claude-opus-5-5', { confirm: async () => false });
    assert.equal(report.aborted, 'cancelled before any request');
    assert.equal(server.requests.length, 0);
  });
});

describe('authentication', () => {
  test('a wrong key stops the run with a clear error', async () => {
    const server = new MockServer(GENUINE_CLAUDE);
    const url = await server.start();
    try {
      await assert.rejects(runAudit({ baseUrl: url, apiKey: 'wrong', model: 'claude-opus-5-5', retryDelayMs: 0, prices: null }), /key was rejected/);
    } finally {
      await server.stop();
    }
  });
});

after(() => {
  // node:test keeps the process alive if a socket lingers; nothing to clean up beyond servers.
});
