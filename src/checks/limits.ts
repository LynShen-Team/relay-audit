import { haystack, randomCode, randomSeed } from '../filler.js';
import { countSync } from '../tokens.js';
import { Signal } from '../types.js';
import { extractJson } from './identity.js';
import { Check, fmtInt, outcome, RunContext } from './types.js';

const DEFAULT_OUTPUT_CAP = 32_768;
const DEFAULT_CONTEXT_CAP = 200_000;

export function outputTarget(ctx: RunContext): number | null {
  if (ctx.options.maxOutputTokens) return ctx.options.maxOutputTokens;
  if (ctx.limits.maxOutput) return Math.min(ctx.limits.maxOutput, DEFAULT_OUTPUT_CAP);
  return null;
}

export function contextTarget(ctx: RunContext): number | null {
  if (ctx.options.contextTokens) return ctx.options.contextTokens;
  if (ctx.limits.context) return Math.min(Math.floor(ctx.limits.context * 0.9), DEFAULT_CONTEXT_CAP);
  return null;
}

export const maxOutputCheck: Check = {
  id: 'max-output',
  title: 'Long output',
  deep: true,
  proves:
    'Asks for an endless list with max_tokens set to the target (the claimed maximum output, capped at 32,768 unless you pass --max-output). The reply should run until it hits that limit, with the matching stop reason and about that many output tokens billed. ' +
    'Relays that quietly lower max_tokens, or cut long streams, stop early.',
  limits:
    'Costs the full output (target × output price). A model may still decide to stop by itself, which makes the result inconclusive rather than a failure.',
  applies: (ctx) => (outputTarget(ctx) ? null : 'unknown output limit: pass --max-output <tokens>'),
  plan: (ctx) => ({ requests: 1, inputTokens: 60, outputTokens: outputTarget(ctx) ?? 0 }),
  async run(ctx) {
    const { ep } = ctx;
    const target = outputTarget(ctx)!;
    const signals: Signal[] = [];
    const details: string[] = [];
    const r = await ep.ask({
      check: 'max-output',
      label: `long output (${target})`,
      messages: [
        {
          role: 'user',
          content: 'Write the integers from 1 to 1000000 in order, one per line. Do not skip, summarize or stop early, and write nothing else.',
        },
      ],
      maxTokens: target,
      stream: true,
      lowEffort: true,
      timeoutMs: Math.max(ep.opts.timeoutMs, Math.ceil(target / 15) * 1000 + 60_000),
    });
    if (!r.ok) {
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'medium', text: `max_tokens ${fmtInt(target)} was refused: ${r.error?.slice(0, 120)}` });
      return outcome('fail', 'medium', `max_tokens ${fmtInt(target)} refused: ${r.error?.slice(0, 120)}`, details, signals);
    }
    const out = r.usage?.output ?? null;
    const visible = countSync(r.text);
    const hitLimit = r.stopReason === 'max_tokens' || r.stopReason === 'length';
    details.push(`Stop reason ${r.stopReason}, ${fmtInt(out)} output tokens billed, ${fmtInt(visible)} by local count, ${fmtInt(r.ms)} ms`);
    const data = { target, stopReason: r.stopReason, outputTokens: out, localTokens: visible, ms: r.ms };
    if (hitLimit && out !== null && out >= target * 0.95) {
      signals.push({ topic: 'limits', direction: 'supports', strength: 'high', text: `Generated ${fmtInt(out)} tokens up to max_tokens ${fmtInt(target)}` });
      return outcome('pass', 'high', `Reached max_tokens ${fmtInt(target)} (${fmtInt(out)} tokens)`, details, signals, data);
    }
    if (hitLimit) {
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'high', text: `Output stopped at ${fmtInt(out ?? visible)} tokens with a limit stop reason, below max_tokens ${fmtInt(target)}` });
      return outcome('fail', 'high', `Cut at ${fmtInt(out ?? visible)} of ${fmtInt(target)} tokens: max_tokens is lowered`, details, signals, data);
    }
    if (!r.stopReason) {
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'medium', text: `Stream ended without a stop reason after ${fmtInt(out ?? visible)} tokens` });
      return outcome('fail', 'medium', `Stream ended without a stop reason after ${fmtInt(out ?? visible)} tokens`, details, signals, data);
    }
    return outcome('warn', 'low', `The model stopped by itself at ${fmtInt(out ?? visible)} tokens (${r.stopReason}); limit not reached`, details, signals, data);
  },
};

export const contextCheck: Check = {
  id: 'context',
  title: 'Long context',
  deep: true,
  proves:
    'Sends a prompt of the target size (90% of the claimed context window, capped at 200K tokens unless you pass --context-tokens) with three codes hidden at 10%, 50% and 90% of its length, and asks for all three. ' +
    'Relays that truncate long prompts, or route them to a model with a smaller window, lose codes or fail; the billed input tokens are also compared with the prompt size.',
  limits: 'Costs the whole prompt (target × input price). Finding three codes shows the text reached the model, not that the model reasons well over all of it.',
  applies: (ctx) => (contextTarget(ctx) ? null : 'unknown context window: pass --context-tokens <tokens>'),
  plan: (ctx) => ({ requests: 1, inputTokens: Math.round((contextTarget(ctx) ?? 0) * 1.2), outputTokens: 300 }),
  async run(ctx) {
    const { ep } = ctx;
    const target = contextTarget(ctx)!;
    const signals: Signal[] = [];
    const details: string[] = [];
    // Claude-style tokenizers produce more tokens than o200k; aim the o200k size lower so the real size lands near the target.
    const scale = ep.info.vendor === 'anthropic' ? 1.25 : 1;
    const needles = [
      { at: 0.1, label: 'Amber', code: randomCode() },
      { at: 0.5, label: 'Birch', code: randomCode() },
      { at: 0.9, label: 'Cedar', code: randomCode() },
    ];
    const text = haystack(Math.floor(target / scale) - 200, randomSeed(), needles);
    const local = countSync(text);
    const r = await ep.ask({
      check: 'context',
      label: `long context (${target})`,
      messages: [
        {
          role: 'user',
          content: `${text}\n\nList the codes for vaults Amber, Birch and Cedar from the text above. Answer with one line of JSON: {"Amber": "...", "Birch": "...", "Cedar": "..."}`,
        },
      ],
      maxTokens: ep.info.thinking === 'always' ? 2048 : 200,
      stream: true,
      lowEffort: true,
      timeoutMs: Math.max(ep.opts.timeoutMs, 600_000),
    });
    if (!r.ok) {
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'medium', text: `A ${fmtInt(local)}-token (o200k) prompt was refused: ${r.error?.slice(0, 120)}` });
      return outcome('fail', 'medium', `Refused: ${r.error?.slice(0, 140)}`, details, signals, { target, local });
    }
    const j = extractJson(r.text) ?? {};
    const found = needles.filter((n) => String(j[n.label] ?? '').includes(n.code) || r.text.includes(n.code));
    const billed = r.usage?.promptTotal ?? null;
    details.push(`Prompt: ${fmtInt(local)} tokens by o200k count, ${fmtInt(billed)} billed`);
    details.push(`Codes found: ${found.map((n) => `${n.label} (${Math.round(n.at * 100)}%)`).join(', ') || 'none'}`);
    const data = { target, localTokens: local, billedTokens: billed, found: found.map((n) => n.label) };
    if (billed !== null && billed < local * 0.8) {
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'high', text: `Billed ${fmtInt(billed)} input tokens for a ${fmtInt(local)}-token prompt: it was truncated` });
    }
    if (found.length === 3) signals.push({ topic: 'limits', direction: 'supports', strength: 'high', text: `All three codes found in a ${fmtInt(billed ?? local)}-token prompt` });
    else {
      const missing = needles.filter((n) => !found.includes(n)).map((n) => `${Math.round(n.at * 100)}%`);
      signals.push({ topic: 'limits', direction: 'contradicts', strength: found.length === 0 ? 'high' : 'medium', text: `Codes at ${missing.join(', ')} of the prompt were not found` });
    }
    const contra = signals.filter((s) => s.direction === 'contradicts');
    if (contra.length === 0) return outcome('pass', 'high', `3/3 codes found at ${fmtInt(billed ?? local)} tokens`, details, signals, data);
    const high = contra.some((s) => s.strength === 'high');
    return outcome(high ? 'fail' : 'warn', high ? 'high' : 'medium', contra[0].text, details, signals, data);
  },
};
