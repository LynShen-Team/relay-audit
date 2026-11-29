import { registry } from '../data.js';
import { countSync } from '../tokens.js';
import { Signal } from '../types.js';
import { Check, outcome } from './types.js';

const SENTENCE = 'The quick brown fox jumps over the lazy dog near the riverbank.';

export const logprobsCheck: Check = {
  id: 'logprobs',
  title: 'Logprobs',
  deep: false,
  proves:
    'Requests token log-probabilities. Whether they come back should match what the claimed model supports. When they do, each returned token should be a single token of the claimed model\'s tokenizer (for GPT models, o200k or cl100k), which a different model behind the endpoint fails.',
  limits: 'OpenAI protocol only. Many relays drop the logprobs parameter, so a missing result is weak evidence. Reasoning models do not return logprobs.',
  applies: (ctx) => (ctx.ep.protocol !== 'openai' ? 'OpenAI protocol only' : null),
  plan: () => ({ requests: 1, inputTokens: 40, outputTokens: 30 }),
  async run(ctx) {
    const { ep } = ctx;
    const signals: Signal[] = [];
    const details: string[] = [];
    const expected = ep.info.logprobs;
    const r = await ep.ask({
      check: 'logprobs',
      label: 'logprobs',
      messages: [{ role: 'user', content: `Repeat this sentence exactly and nothing else: ${SENTENCE}` }],
      maxTokens: 40,
      topLogprobs: 3,
    });
    const supported = r.ok && Array.isArray(r.logprobs) && r.logprobs.length > 0;
    if (!r.ok) details.push(`Request with logprobs failed: ${r.error}`);
    if (!supported) {
      if (expected === true) {
        signals.push({ topic: 'model', direction: 'contradicts', strength: 'low', text: `No logprobs returned; ${ep.info.name ?? ep.model} supports them (the relay may drop the parameter)` });
        return outcome('warn', 'low', 'No logprobs returned (the official model supports them)', details, signals, { supported: false });
      }
      return outcome('info', 'low', expected === false ? 'No logprobs (as expected for this model)' : 'No logprobs returned', details, signals, { supported: false });
    }
    const lp = r.logprobs!;
    const bad = lp.filter((t) => !(t.logprob <= 0.0001));
    if (bad.length > 0) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `${bad.length} logprob values are positive or not numbers` });
    }
    if (expected === false) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'medium', text: `Logprobs returned, but ${ep.info.name ?? ep.model} does not provide them` });
    }
    const joined = lp.map((t) => t.token).join('');
    details.push(`${lp.length} tokens with logprobs; text match: ${joined === r.text ? 'yes' : 'no'}`);
    const tok = ep.info.tokenizer;
    let single = null as number | null;
    if (tok === 'o200k_base' || tok === 'cl100k_base') {
      const whole = lp.filter((t) => !t.token.includes('�') && t.token.length > 0);
      const ok = whole.filter((t) => countSync(t.token, tok) === 1).length;
      single = whole.length ? ok / whole.length : null;
      const label = registry().tokenizers[tok].label;
      if (single !== null && single >= 0.9) {
        signals.push({ topic: 'model', direction: 'supports', strength: 'high', text: `Logprob tokens are ${label} tokens (${Math.round(single * 100)}%)` });
      } else if (single !== null) {
        signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `Only ${Math.round(single * 100)}% of logprob tokens are ${label} tokens` });
      }
      details.push(`Tokens that are single ${label} tokens: ${single === null ? 'n/a' : `${Math.round(single * 100)}%`}`);
    }
    const contra = signals.filter((s) => s.direction === 'contradicts');
    const status = contra.some((s) => s.strength === 'high') ? 'fail' : contra.length ? 'warn' : 'pass';
    const summary = contra[0]?.text ?? (single !== null ? `Returned; tokens fit ${registry().tokenizers[tok!].label}` : 'Returned');
    return outcome(status, single !== null ? 'high' : 'low', summary, details, signals, { supported: true, tokens: lp.length, singleTokenShare: single });
  },
};
