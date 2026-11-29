import { costOf, formatMoney } from '../prices.js';
import { countSync } from '../tokens.js';
import { Signal, Status, Strength } from '../types.js';
import { Check, fmtInt, outcome } from './types.js';

/** Extra prompt tokens per request above which we warn / fail. Chat formatting adds a few on its own. */
const OVERHEAD_WARN = 60;
const OVERHEAD_FAIL = 300;

export const billingCheck: Check = {
  id: 'billing',
  title: 'Billing reconciliation',
  deep: false,
  proves:
    'Uses the requests the other checks made. It compares the input tokens billed for a 15-token prompt with what that prompt should cost, which exposes system prompts or padding the relay adds to every request at your expense; ' +
    'compares billed output tokens with a local count of the text; collects the cache and usage problems found by other checks; and, with a price table, prices every request so you can compare with what you were charged.',
  limits:
    'Claude\'s tokenizer is not public, so for Claude the input and output comparisons use ranges, not exact numbers: only large differences are flagged. Thinking tokens are invisible and cannot be counted locally. The expected cost uses list prices from the price table, not the relay\'s own rates (use --price-scale for a relay discount).',
  applies: () => null,
  plan: () => ({ requests: 0, inputTokens: 0, outputTokens: 0 }),
  async run(ctx) {
    const { ep, price } = ctx;
    const details: string[] = [];
    const signals: Signal[] = [];

    // 1. Hidden prompt overhead.
    const base = ctx.facts.get('tokenizerBase') as { reported: number; content: number | null; tokenizer: string | null } | undefined;
    let overhead: number | null = null;
    if (base) {
      const content = base.content ?? Math.ceil(countSync('Reply with the single word OK.\n\n\n\n(end of text)') * 1.35);
      overhead = base.reported - content;
      details.push(
        `A ${content}-token prompt was billed as ${fmtInt(base.reported)} input tokens: ${fmtInt(overhead)} tokens of formatting or added text${base.tokenizer ? ` (exact, ${base.tokenizer})` : ' (estimate)'}`,
      );
      if (overhead > OVERHEAD_FAIL) {
        signals.push({ topic: 'billing', direction: 'contradicts', strength: 'high', text: `About ${fmtInt(overhead)} hidden input tokens are added to every request` });
      } else if (overhead > OVERHEAD_WARN) {
        signals.push({ topic: 'billing', direction: 'contradicts', strength: 'medium', text: `About ${fmtInt(overhead)} extra input tokens per request (an added system prompt?)` });
      } else {
        signals.push({ topic: 'billing', direction: 'supports', strength: 'medium', text: `No hidden prompt: ${fmtInt(overhead)} tokens of overhead per request` });
      }
    }

    // 2. Output tokens versus the visible text.
    const sample = ctx.facts.get('streamSample') as { text: string; output: number | null; thinking: boolean } | undefined;
    let ratio: number | null = null;
    if (sample && sample.output && sample.text && !sample.thinking) {
      const local = countSync(sample.text);
      ratio = sample.output / Math.max(1, local);
      const exact = ep.info.tokenizer === 'o200k_base';
      details.push(`Streamed reply: ${fmtInt(sample.output)} output tokens billed, ${fmtInt(local)} by local o200k count (×${ratio.toFixed(2)})`);
      const limit = exact ? 1.1 : 2.0;
      if (ratio > limit && sample.output - local > 20) {
        signals.push({ topic: 'billing', direction: 'contradicts', strength: exact ? 'high' : 'medium', text: `Output tokens look inflated: ×${ratio.toFixed(2)} the local count` });
      }
    } else if (sample?.thinking) details.push('Output check skipped: the reply included thinking tokens, which cannot be counted locally');

    // 3. Usage problems from other checks.
    for (const r of ctx.results.values()) {
      for (const s of r.signals) if (s.topic === 'billing' && r.id !== 'billing') signals.push(s);
    }

    // 4. Price every request.
    const rows = ep.logs.filter((l) => l.usage);
    let total = 0;
    let priced = 0;
    const tot = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    for (const l of ep.logs) {
      if (!l.usage) continue;
      tot.input += l.usage.input ?? 0;
      tot.cacheRead += l.usage.cacheRead ?? 0;
      tot.cacheWrite += l.usage.cacheWrite ?? 0;
      tot.output += l.usage.output ?? 0;
      if (price) {
        const c = costOf(price, l.usage, ctx.priceScale);
        l.cost = c;
        if (c !== null) {
          total += c;
          priced++;
        }
      }
    }
    const currency = price?.rows[0]?.currency ?? 'USD';
    details.push(
      `Billed in total: ${fmtInt(tot.input)} input, ${fmtInt(tot.cacheWrite)} cache write, ${fmtInt(tot.cacheRead)} cache read, ${fmtInt(tot.output)} output tokens over ${rows.length} requests`,
    );
    if (price) details.push(`Expected cost at ${price.model} prices: ${formatMoney(total, currency)} (${priced} requests)`);
    else details.push('No price for this model: pass --prices <file-or-url> to see the expected cost');

    const contra = signals.filter((s) => s.direction === 'contradicts');
    let status: Status = 'pass';
    let conf: Strength = base?.content !== null && base?.content !== undefined ? 'high' : 'medium';
    let summary =
      overhead !== null && overhead <= OVERHEAD_WARN
        ? `No hidden prompt (${fmtInt(overhead)} tokens overhead)${price ? `; run cost ${formatMoney(total, currency)}` : ''}`
        : `${fmtInt(tot.input + tot.cacheRead + tot.cacheWrite)} input / ${fmtInt(tot.output)} output tokens billed`;
    if (contra.some((s) => s.strength === 'high')) {
      status = 'fail';
      conf = 'high';
      summary = contra.find((s) => s.strength === 'high')!.text;
    } else if (contra.length > 0) {
      status = 'warn';
      conf = 'medium';
      summary = contra[0].text;
    }
    return outcome(status, conf, summary, details, signals, {
      overheadTokens: overhead,
      outputRatio: ratio,
      totals: tot,
      expectedCost: price ? total : null,
      currency: price ? currency : null,
    });
  },
};
