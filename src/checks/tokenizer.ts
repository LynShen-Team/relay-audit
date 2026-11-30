import { registry } from '../data.js';
import { measureAnthropicReference } from '../reference.js';
import { Candidate, candidates, probePrompts } from '../tokens.js';
import { Signal } from '../types.js';
import { Check, fmtInt, outcome } from './types.js';

export interface FingerprintMatch {
  candidate: Candidate;
  exact: number;
  total: number;
}

/** Compare measured deltas with every known tokenizer; best match first. */
export function matchDeltas(deltas: Record<string, number>, cands: Candidate[]): FingerprintMatch[] {
  const out: FingerprintMatch[] = [];
  for (const c of cands) {
    let exact = 0;
    let total = 0;
    for (const [id, d] of Object.entries(deltas)) {
      if (!(id in c.deltas)) continue;
      total++;
      if (c.deltas[id] === d) exact++;
    }
    out.push({ candidate: c, exact, total });
  }
  return out.sort((a, b) => b.exact - a.exact);
}

/**
 * The one tokenizer the counts point at, or null. An exact match on every probe wins; otherwise a single
 * candidate within one probe of the counts; several near matches from one vendor resolve to the closest.
 */
export function bestMatch(matches: FingerprintMatch[]): FingerprintMatch | null {
  const near = identified(matches);
  const exact = near.filter((m) => m.exact === m.total);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  if (near.length === 1) return near[0];
  if (near.length > 1 && near.every((m) => m.candidate.vendor === near[0].candidate.vendor) && near[0].exact > near[1].exact) return near[0];
  return null;
}

/** A tokenizer counts as identified when it matches all probes, or all but one. */
export function identified(matches: FingerprintMatch[]): FingerprintMatch[] {
  return matches.filter((m) => m.total >= 4 && m.exact >= m.total - 1);
}

function claudeGeneration(model: string): string | null {
  const row = registry().models.find((r) => new RegExp(r.match).test(model));
  return row?.tokenizer ?? null;
}

export const tokenizerCheck: Check = {
  id: 'tokenizer',
  title: 'Tokenizer fingerprint',
  deep: false,
  proves:
    'Sends a baseline prompt and 8 variants that each add one known string (English, Chinese, code, numbers, emoji, repeats, other scripts, a URL), and reads how many input tokens the endpoint bills for each. ' +
    'Every tokenizer splits these strings differently, so the 8 deltas form a fingerprint. It is compared with OpenAI o200k/cl100k and the published DeepSeek, Qwen, GLM, Kimi and MiniMax tokenizers, and with Claude counts measured on the official API where available. ' +
    'An exact match with a tokenizer other than the claimed model\'s is strong evidence that another model (or a usage estimate) is behind the endpoint.',
  limits:
    'Shows the tokenizer, not the exact model: models that share a tokenizer (for example GPT-4o and GPT-4o mini, or Claude models of one generation) look the same. ' +
    'Claude\'s tokenizer is not published, so a Claude claim is only confirmed against counts measured on the official API (pass --reference-key, or a reference shipped in data/token-reference.json). ' +
    'If the relay rewrites usage numbers, this check sees the rewritten numbers.',
  applies: () => null,
  plan: () => ({ requests: 9, inputTokens: 9 * 70, outputTokens: 9 * 64 }),
  async run(ctx) {
    const { ep } = ctx;
    const prompts = probePrompts();
    const totals: Record<string, number> = {};
    const details: string[] = [];
    const signals: Signal[] = [];
    const maxTokens = ep.info.thinking === 'always' ? 64 : 16;
    for (const p of prompts) {
      const r = await ep.ask({
        check: 'tokenizer',
        label: `probe ${p.id}`,
        messages: [{ role: 'user', content: p.content }],
        maxTokens,
        lowEffort: true,
      });
      if (!r.ok) return outcome('error', 'low', `probe "${p.id}" failed: ${r.error}`);
      const total = r.usage?.promptTotal ?? null;
      if (total === null) return outcome('fail', 'medium', 'The endpoint does not report input token usage', [], [
        { topic: 'billing', direction: 'contradicts', strength: 'medium', text: 'No input token usage in responses' },
      ]);
      totals[p.id] = total;
    }
    const deltas: Record<string, number> = {};
    for (const p of prompts.slice(1)) deltas[p.id] = totals[p.id] - totals.base;
    details.push(`Baseline prompt: ${fmtInt(totals.base)} input tokens`);
    details.push(`Deltas: ${Object.entries(deltas).map(([k, v]) => `${k} ${v}`).join(', ')}`);

    // How many tokens this endpoint bills per o200k token, overall and for plain English (used by billing).
    const o200k = candidates().find((c) => c.id === 'o200k_base');
    if (o200k) {
      const sum = (o: Record<string, number>) => Object.keys(deltas).reduce((a, k) => a + (o[k] ?? 0), 0);
      ctx.facts.set('tokenRatio', { overall: sum(deltas) / Math.max(1, sum(o200k.deltas)), english: deltas.english / Math.max(1, o200k.deltas.english) });
    }
    const negative = Object.values(deltas).some((d) => d <= 0);
    if (negative) {
      signals.push({ topic: 'billing', direction: 'contradicts', strength: 'medium', text: 'Input token counts are not consistent: adding text did not add tokens' });
    }

    const cands = candidates();
    let reference: { counts: Record<string, number>; source: string } | null = null;
    const claimedVendor = ep.info.vendor;
    if (ctx.options.referenceKey && claimedVendor === 'anthropic') {
      try {
        const m = await measureAnthropicReference(ep.info.normalized, ctx.options.referenceKey, ctx.options.referenceBaseUrl);
        reference = { counts: m.deltas, source: `official count_tokens for ${ep.info.normalized}` };
        cands.push({
          id: `measured:${ep.info.normalized}`,
          ids: [`measured:${ep.info.normalized}`],
          label: `${ep.info.normalized} (official count_tokens, measured now)`,
          vendor: 'anthropic',
          source: reference.source,
          model: ep.info.normalized,
          base: m.base,
          deltas: m.deltas,
        });
      } catch (e) {
        details.push(`Reference measurement failed: ${(e as Error).message}`);
      }
    }

    const matches = matchDeltas(deltas, cands);
    const hits = identified(matches);
    const best = matches[0];
    details.push(
      `Closest known tokenizers: ${matches
        .slice(0, 3)
        .map((m) => `${m.candidate.label} ${m.exact}/${m.total}`)
        .join(', ')}`,
    );
    void hits;
    const hit = bestMatch(matches);
    const data = { totals, deltas, matches: matches.map((m) => ({ id: m.candidate.id, exact: m.exact, total: m.total })), identified: hit?.candidate.id ?? null };
    if (hit) ctx.facts.set('tokenizerBase', { reported: totals.base, content: hit.candidate.base, tokenizer: hit.candidate.label });
    else ctx.facts.set('tokenizerBase', { reported: totals.base, content: null, tokenizer: null });

    const expected = ep.info.tokenizer;
    const regTok = registry().tokenizers;
    const hitIsClaude = hit?.candidate.vendor === 'anthropic';

    if (negative && !hit) {
      return outcome('warn', 'medium', 'Input token counts are inconsistent: adding text did not always add tokens', details, signals, data);
    }

    if (!claimedVendor) {
      const s = hit ? `Token counts match ${hit.candidate.label}` : 'Token counts match no known tokenizer';
      return outcome('info', hit ? 'high' : 'low', s, details, signals, data);
    }

    // Claimed model has a known open tokenizer: an exact match is a strong yes, anything else a strong no.
    if (expected && regTok[expected]) {
      const label = regTok[expected].label;
      if (hit && hit.candidate.ids.includes(expected)) {
        signals.push({ topic: 'model', direction: 'supports', strength: 'high', text: `Token counts match the ${label} tokenizer exactly` });
        return outcome('pass', 'high', `Matches ${label} on ${hit.exact}/${hit.total} probes`, details, signals, data);
      }
      if (hit) {
        signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `Token counts match ${hit.candidate.label}, not ${label}` });
        return outcome('fail', 'high', `Counts match ${hit.candidate.label}, not ${label}`, details, signals, data);
      }
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'medium', text: `Token counts do not match the ${label} tokenizer (${best?.exact ?? 0}/${best?.total ?? 0} closest)` });
      return outcome('fail', 'medium', `Counts do not match ${label}; usage may be estimated or another model is behind it`, details, signals, data);
    }

    // Claude (or another closed tokenizer).
    if (claimedVendor === 'anthropic') {
      if (hit && !hitIsClaude) {
        signals.push({
          topic: 'model',
          direction: 'contradicts',
          strength: 'high',
          text: `Token counts match ${hit.candidate.label} exactly; Claude uses its own tokenizer`,
        });
        signals.push({ topic: 'billing', direction: 'contradicts', strength: 'medium', text: `Usage is counted with ${hit.candidate.label}, not Claude's tokenizer` });
        return outcome('fail', 'high', `Counts match ${hit.candidate.label}: not Claude's tokenizer`, details, signals, data);
      }
      const claimedGen = expected;
      if (hit && hitIsClaude) {
        const refModel = hit.candidate.model ?? '';
        const refGen = claudeGeneration(refModel);
        if (refModel === ep.info.normalized || (claimedGen && refGen === claimedGen)) {
          signals.push({ topic: 'model', direction: 'supports', strength: 'high', text: `Token counts match Claude reference counts (${hit.candidate.label})` });
          return outcome('pass', 'high', `Matches Claude reference counts (${hit.candidate.label})`, details, signals, data);
        }
        signals.push({
          topic: 'model',
          direction: 'contradicts',
          strength: 'high',
          text: `Token counts match ${hit.candidate.label}, a different Claude tokenizer generation than ${ep.info.name ?? ep.model}`,
        });
        return outcome('fail', 'high', `Counts match ${hit.candidate.label}, another Claude generation`, details, signals, data);
      }
      const sameGenRefs = cands.filter((c) => c.vendor === 'anthropic' && (c.model === ep.info.normalized || (claimedGen !== null && claudeGeneration(c.model ?? '') === claimedGen)));
      if (sameGenRefs.length > 0) {
        signals.push({ topic: 'model', direction: 'contradicts', strength: 'medium', text: `Token counts differ from Claude reference counts for this model generation` });
        return outcome('fail', 'medium', 'Counts differ from Claude reference counts measured on the official API', details, signals, data);
      }
      signals.push({ topic: 'model', direction: 'supports', strength: 'low', text: 'Token counts match no known non-Claude tokenizer' });
      return outcome(
        'pass',
        'low',
        `Matches none of ${cands.length} known non-Claude tokenizers (no Claude reference to confirm)`,
        details,
        signals,
        data,
      );
    }

    // Other closed tokenizers (Gemini, Grok, ...): a match with a known open tokenizer still says a lot.
    if (hit && hit.candidate.vendor === claimedVendor) {
      signals.push({ topic: 'model', direction: 'supports', strength: 'medium', text: `Token counts match ${hit.candidate.label}, from the claimed vendor` });
      return outcome('pass', 'medium', `Matches ${hit.candidate.label}`, details, signals, data);
    }
    if (hit) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `Token counts match ${hit.candidate.label}` });
      return outcome('fail', 'high', `Counts match ${hit.candidate.label}`, details, signals, data);
    }
    return outcome('info', 'low', 'Counts match no known tokenizer (no reference for this model)', details, signals, data);
  },
};
