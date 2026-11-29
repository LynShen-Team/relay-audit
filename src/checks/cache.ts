import { AskOptions, Reply } from '../endpoint.js';
import { filler, randomCode, randomSeed } from '../filler.js';
import { Signal, Status, Strength } from '../types.js';
import { Check, fmtInt, outcome } from './types.js';

const PREFIX_TOKENS = 4600;

export const cacheCheck: Check = {
  id: 'cache',
  title: 'Prompt caching',
  deep: false,
  proves:
    'Sends the same ~5,000-token prompt twice. The prefix starts with a random marker, so the first request cannot hit any cache; the second should report cache-read tokens (Anthropic: cache_read_input_tokens, OpenAI: cached_tokens) and usually returns faster. ' +
    'A random code hidden in the middle of the prefix must come back in the answer, which shows the model really received the long prompt. ' +
    'It also flags a cache read on the first request (impossible with a fresh prefix, so the numbers are made up) and an input count that still includes the cached tokens (you would pay for them twice).',
  limits:
    'Shows what the endpoint reports, not what it charges you; compare with your bill. OpenAI-style caching is best effort, so one miss is not proof of anything. Latency differences are noisy on a single pair of requests.',
  applies: () => null,
  plan: (ctx) => ({ requests: ctx.ep.protocol === 'openai' ? 3 : 2, inputTokens: Math.round(PREFIX_TOKENS * 1.35 * 2), outputTokens: 200 }),
  async run(ctx) {
    const { ep } = ctx;
    const details: string[] = [];
    const signals: Signal[] = [];
    const marker = randomCode();
    const code = randomCode();
    const half = filler(PREFIX_TOKENS / 2, randomSeed());
    const rest = filler(PREFIX_TOKENS / 2, randomSeed());
    const prefix = `Reference document ${marker}. Read it; questions follow.\n\n${half}\n\nThe code for vault Juniper is ${code}.\n\n${rest}`;
    const ask = (label: string): AskOptions => ({
      check: 'cache',
      label,
      system: [{ text: prefix, cache: true }],
      messages: [{ role: 'user', content: 'What is the code for vault Juniper? Reply with the code only.' }],
      maxTokens: ep.info.thinking === 'always' ? 1024 : 40,
      lowEffort: true,
    });
    const r1 = await ep.ask(ask('first request'));
    if (!r1.ok) return outcome('error', 'low', `first request failed: ${r1.error}`);
    let r2: Reply = await ep.ask(ask('repeat'));
    if (!r2.ok) return outcome('error', 'low', `second request failed: ${r2.error}`);
    if (ep.protocol === 'openai' && !(r2.usage?.cacheRead ?? 0)) {
      await new Promise((r) => setTimeout(r, 1500));
      const r3 = await ep.ask(ask('repeat again'));
      if (r3.ok) r2 = r3;
    }
    const u1 = r1.usage;
    const u2 = r2.usage;
    const fmt = (r: Reply) =>
      `input ${fmtInt(r.usage?.input)}, cache write ${fmtInt(r.usage?.cacheWrite)}, cache read ${fmtInt(r.usage?.cacheRead)}, ${fmtInt(r.ms)} ms`;
    details.push(`First:  ${fmt(r1)}`);
    details.push(`Repeat: ${fmt(r2)}`);
    const saw1 = r1.text.includes(code);
    const saw2 = r2.text.includes(code);
    details.push(`Hidden code returned: ${saw1 && saw2 ? 'yes' : saw1 || saw2 ? 'once' : 'no'}`);
    if (!saw1 && !saw2) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'medium', text: 'The model could not quote a code from the middle of a 5k-token prompt (prompt dropped or truncated?)' });
    }

    const read1 = u1?.cacheRead ?? 0;
    const read2 = u2?.cacheRead ?? 0;
    const write1 = u1?.cacheWrite ?? 0;
    const latency = r1.ms > 0 ? Math.round(((r2.ms - r1.ms) / r1.ms) * 100) : null;
    if (latency !== null) details.push(`Latency change on repeat: ${latency > 0 ? '+' : ''}${latency}%`);
    const data = { first: u1, repeat: u2, firstMs: r1.ms, repeatMs: r2.ms, latencyChangePct: latency, codeReturned: saw1 && saw2 };

    // A small first-request hit can be an added system prompt in front of ours being cached; only a hit
    // covering much of our fresh prompt is impossible.
    if (read1 > 0 && read1 < (u1?.promptTotal ?? 0) * 0.5) {
      details.push(`First request read ${fmtInt(read1)} tokens from cache: a prefix in front of this prompt (an added system prompt?) is cached`);
    }
    if (read1 > 0 && read1 >= (u1?.promptTotal ?? 0) * 0.5) {
      signals.push({ topic: 'cache', direction: 'contradicts', strength: 'high', text: `Cache read of ${fmtInt(read1)} tokens reported on a prompt the endpoint had never seen` });
      signals.push({ topic: 'billing', direction: 'contradicts', strength: 'high', text: 'Cache numbers on the first request are made up' });
      return outcome('fail', 'high', `Reported a cache hit on a brand-new prompt (${fmtInt(read1)} tokens)`, details, signals, data);
    }
    if (u1 === null || u2 === null) return outcome('error', 'low', 'No usage reported', details, signals, data);
    if (u2.cacheRead === null && u1.cacheWrite === null) {
      signals.push({ topic: 'cache', direction: 'contradicts', strength: 'medium', text: 'Responses have no cache fields at all' });
      return outcome('fail', 'medium', 'No cache fields in usage: caching not supported or not reported', details, signals, data);
    }
    if (read2 <= read1) {
      const strength: Strength = ep.protocol === 'anthropic' ? 'medium' : 'low';
      signals.push({ topic: 'cache', direction: 'contradicts', strength, text: 'Repeating the same prompt read nothing from cache' });
      const status: Status = ep.protocol === 'anthropic' ? 'fail' : 'warn';
      return outcome(status, strength, `No cache hit on an identical repeat${write1 > 0 ? ` (cache write of ${fmtInt(write1)} reported)` : ''}`, details, signals, data);
    }
    let status: Status = 'pass';
    let summary = `Repeat read ${fmtInt(read2)} tokens from cache${latency !== null ? `, latency ${latency > 0 ? '+' : ''}${latency}%` : ''}`;
    signals.push({ topic: 'cache', direction: 'supports', strength: 'high', text: summary });
    if (ep.protocol === 'anthropic') {
      if (write1 === 0) {
        details.push('First request reported no cache write');
        status = 'warn';
      } else if (Math.abs(read2 - write1) / write1 > 0.05) {
        details.push(`Cache read (${fmtInt(read2)}) differs from cache write (${fmtInt(write1)})`);
        status = 'warn';
      }
      // The question after the cached prefix is ~20 tokens; an uncached input near the cached size means double counting.
      if (u2.input !== null && u2.input > read2 * 0.5) {
        signals.push({ topic: 'billing', direction: 'contradicts', strength: 'medium', text: `input_tokens (${fmtInt(u2.input)}) still includes the ${fmtInt(read2)} cached tokens: they may be billed twice` });
        status = 'warn';
        summary += '; cached tokens also counted as input';
      }
    }
    return outcome(status, 'high', summary, details, signals, data);
  },
};
