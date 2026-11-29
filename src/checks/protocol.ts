import { lookupModel } from '../data.js';
import {
  anthropicIdClue,
  Clue,
  contradiction,
  errorShapeClue,
  headerClues,
  nativePoints,
  openaiIdClue,
  parseLimitError,
  usageClues,
} from '../fingerprints.js';
import { Signal, Status, Strength } from '../types.js';
import { Check, fmtInt, outcome } from './types.js';

const PLATFORM: Record<string, string> = {
  anthropic: "Anthropic's API",
  'aws-bedrock': 'Amazon Bedrock',
  'google-vertex': 'Google Vertex AI',
  openai: "OpenAI's API",
  'azure-openai': 'Azure OpenAI',
  azure: 'Azure',
  deepseek: "DeepSeek's API",
  moonshot: "Moonshot's API",
};

function sameModel(claimed: string, reported: string): boolean {
  const a = lookupModel(claimed);
  const b = lookupModel(reported);
  if (b.normalized.startsWith(a.normalized) || a.normalized.startsWith(b.normalized)) return true;
  return a.name !== null && a.name === b.name && a.name !== 'Claude';
}

export const protocolCheck: Check = {
  id: 'protocol',
  title: 'Protocol details',
  deep: false,
  proves:
    'Looks at what a converter or an imitation tends to get wrong: the shape of response ids, which upstream headers and usage fields come through, the model name in the response, stop reasons (max_tokens, stop sequences), the error body for an invalid request, and the error for an oversized max_tokens. ' +
    'Official APIs answer that last request with their real output limit and often the real model name, which a relay that forwards errors passes on. All error probes are rejected before generation and cost nothing.',
  limits:
    'A careful relay can rewrite ids, headers, model names and errors, so a clean result proves little. Mismatches are informative; matches are weak evidence. Upstream platforms (Amazon Bedrock, Google Vertex AI, Azure) are named when their fingerprints show, which is not a problem in itself.',
  applies: () => null,
  plan: () => ({ requests: 5, inputTokens: 250, outputTokens: 400 }),
  async run(ctx) {
    const { ep } = ctx;
    const isA = ep.protocol === 'anthropic';
    const details: string[] = [];
    const signals: Signal[] = [];
    const clues: Clue[] = [];
    const problems: string[] = [];
    const claimedVendor = ep.info.vendor;
    const same = nativePoints(claimedVendor);

    // 1. A plain request.
    const r = await ep.ask({ check: 'protocol', label: 'plain reply', messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxTokens: ep.info.thinking === 'always' ? 512 : 32, lowEffort: true });
    if (!r.ok) return outcome('error', 'low', `request failed: ${r.error}`);
    const body = (r.body ?? {}) as Record<string, unknown>;
    if (isA) {
      const c = anthropicIdClue(r.id);
      if (c) clues.push(c);
      if (r.object !== 'message') problems.push(`type is "${r.object}", expected "message"`);
      if (body.role !== 'assistant') problems.push(`role is "${String(body.role)}", expected "assistant"`);
      if (!r.rawUsage || !('cache_read_input_tokens' in r.rawUsage)) problems.push('usage lacks cache_read_input_tokens');
    } else {
      clues.push(...openaiIdClue(r.id, body));
      if (r.object !== 'chat.completion') problems.push(`object is "${r.object}", expected "chat.completion"`);
      if (typeof body.created !== 'number') problems.push('no created timestamp');
    }
    clues.push(...usageClues(r.rawUsage));
    clues.push(...headerClues(r.headers));
    if (r.model && !sameModel(ep.model, r.model)) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `The response says model "${r.model}", not "${ep.model}"` });
      details.push(`Response model field: ${r.model}`);
    } else if (r.model) {
      details.push(`Response model field: ${r.model}`);
    }

    // 2. Stop reasons.
    const cut = await ep.ask({ check: 'protocol', label: 'max_tokens stop', messages: [{ role: 'user', content: 'Count from 1 to 50, separated by spaces.' }], maxTokens: ep.info.thinking === 'always' ? 24 : 5, lowEffort: true });
    const expectCut = isA ? 'max_tokens' : 'length';
    if (cut.ok && cut.stopReason !== expectCut) problems.push(`stop reason at the token limit is "${cut.stopReason}", expected "${expectCut}"`);
    if (cut.ok && cut.usage?.output !== null && cut.usage?.output !== undefined && cut.usage.output > (ep.info.thinking === 'always' ? 24 : 5) + 2) {
      problems.push(`${cut.usage.output} output tokens billed for max_tokens ${ep.info.thinking === 'always' ? 24 : 5}`);
      signals.push({ topic: 'billing', direction: 'contradicts', strength: 'medium', text: `Billed ${cut.usage.output} output tokens on a request capped at ${ep.info.thinking === 'always' ? 24 : 5}` });
    }
    if (isA) {
      const st = await ep.ask({ check: 'protocol', label: 'stop sequence', messages: [{ role: 'user', content: 'Count from 1 to 20, separated by commas.' }], maxTokens: ep.info.thinking === 'always' ? 1024 : 120, stop: ['7'], lowEffort: true });
      if (st.ok) {
        if (st.stopReason !== 'stop_sequence') problems.push(`stop reason with a stop sequence is "${st.stopReason}", expected "stop_sequence"`);
        else if (st.stopSequence !== '7') problems.push(`stop_sequence field is "${st.stopSequence}", expected "7"`);
        if (st.text.includes('7')) problems.push('text continued past the stop sequence');
      }
    }

    // 3. Error body for an invalid request (rejected, not billed).
    const bad = isA
      ? await ep.raw({ model: ep.model, max_tokens: 16, messages: [{ role: 'user', content: [{ type: 'not_a_block', text: 'hi' }] }] })
      : await ep.raw({ model: ep.model, max_tokens: 16, messages: [{ role: 'robot', content: 'hi' }] });
    ep.logs.push({ check: 'protocol', label: 'invalid request', status: bad.status, ms: bad.ms, ttftMs: null, usage: null, requestId: null, cost: null, cacheRequested: false, error: bad.status === 200 ? null : 'expected error' });
    if (bad.status >= 200 && bad.status < 300) problems.push('an invalid request was accepted');
    else {
      const c = errorShapeClue(bad.json);
      if (c) clues.push(c);
      if (bad.status !== 400 && bad.status !== 422) problems.push(`invalid request returned HTTP ${bad.status}, expected 400`);
    }

    // 4. Oversized max_tokens: official APIs reject it and state the real limit (and model, for Anthropic).
    const huge = 10_000_000;
    const big = await ep.raw(isA ? { model: ep.model, max_tokens: huge, messages: [{ role: 'user', content: 'Reply with OK.' }] } : { model: ep.model, max_tokens: huge, messages: [{ role: 'user', content: 'Reply with OK.' }] });
    const bigParsed = ep.parse(big, false);
    ep.logs.push({ check: 'protocol', label: 'oversized max_tokens', status: big.status, ms: big.ms, ttftMs: null, usage: bigParsed.usage, requestId: null, cost: null, cacheRequested: false, error: bigParsed.ok ? null : 'expected error' });
    const leak = bigParsed.ok ? null : parseLimitError(bigParsed.error ?? '');
    const limitData: Record<string, unknown> = { accepted: bigParsed.ok };
    if (bigParsed.ok) {
      details.push(`max_tokens=${fmtInt(huge)} was accepted (the relay clamps or ignores it; official APIs reject it)`);
      clues.push({ points: 'relay', text: 'oversized max_tokens accepted: the relay rewrites max_tokens' });
      signals.push({ topic: 'limits', direction: 'contradicts', strength: 'low', text: `max_tokens ${fmtInt(huge)} was accepted; official APIs reject it, so the relay rewrites max_tokens` });
    } else if (leak) {
      details.push(`Oversized max_tokens error: ${leak.message.slice(0, 220)}`);
      limitData.maxOutput = leak.maxOutput;
      limitData.model = leak.model;
      if (leak.points) clues.push({ points: leak.points, text: `the oversized max_tokens error has the ${leak.points} wording` });
      if (leak.model && !sameModel(ep.model, leak.model)) {
        signals.push({ topic: 'model', direction: 'contradicts', strength: 'high', text: `The upstream error names model "${leak.model}"` });
      } else if (leak.model) {
        signals.push({ topic: 'model', direction: 'supports', strength: 'medium', text: `The upstream error names "${leak.model}" with an output limit of ${fmtInt(leak.maxOutput)}` });
      }
      const expectOut = ctx.limits.maxOutput;
      if (leak.maxOutput !== null && expectOut !== null && leak.maxOutput !== expectOut) {
        signals.push({ topic: 'limits', direction: 'contradicts', strength: 'medium', text: `Upstream output limit is ${fmtInt(leak.maxOutput)} tokens; ${ep.model} allows ${fmtInt(expectOut)}` });
      } else if (leak.maxOutput !== null && expectOut !== null) {
        signals.push({ topic: 'limits', direction: 'supports', strength: 'medium', text: `Upstream output limit ${fmtInt(leak.maxOutput)} matches the claimed model` });
      }
    }
    ctx.facts.set('limitLeak', limitData);

    // 5. Model metadata endpoint (free).
    const meta = await ep.get(isA ? `/models/${encodeURIComponent(ep.model)}` : '/models');
    const metaData: Record<string, unknown> = { status: meta.status };
    if (meta.status === 200 && meta.json && typeof meta.json === 'object') {
      const mj = meta.json as Record<string, unknown>;
      if (isA) {
        if (typeof mj.max_input_tokens === 'number' || typeof mj.max_tokens === 'number') {
          metaData.maxInput = mj.max_input_tokens;
          metaData.maxOutput = mj.max_tokens;
          details.push(`GET /models/${ep.model}: context ${fmtInt(mj.max_input_tokens as number)}, max output ${fmtInt(mj.max_tokens as number)}`);
        } else details.push(`GET /models/${ep.model}: answered, without limit fields`);
      } else {
        const list = Array.isArray(mj.data) ? (mj.data as Record<string, unknown>[]) : [];
        const mine = list.find((m) => m.id === ep.model);
        metaData.listed = !!mine;
        metaData.ownedBy = mine?.owned_by ?? null;
        details.push(`GET /models: ${list.length} models${mine ? `, ${ep.model} owned_by "${String(mine.owned_by)}"` : `, ${ep.model} not listed`}`);
      }
    } else details.push(`Model metadata endpoint: HTTP ${meta.status || meta.networkError}`);

    // Judge the clues.
    for (const c of clues) details.push(`Clue: ${c.text}`);
    const foreign = clues.filter((c) => contradiction(claimedVendor, c.points) !== null);
    for (const c of foreign) {
      signals.push({ topic: 'model', direction: 'contradicts', strength: contradiction(claimedVendor, c.points) as Strength, text: c.text });
    }
    const native = clues.filter((c) => same.includes(c.points));
    if (native.length > 0 && foreign.length === 0) {
      signals.push({ topic: 'model', direction: 'supports', strength: 'low', text: `Response details look like ${[...new Set(native.map((c) => PLATFORM[c.points] ?? c.points))].join(' / ')}` });
    }
    for (const p of problems) details.push(`Problem: ${p}`);

    const contra = signals.filter((s) => s.direction === 'contradicts' && s.topic === 'model');
    let status: Status = 'pass';
    let conf: Strength = 'low';
    const looks = [...new Set(native.map((c) => PLATFORM[c.points] ?? c.points))].join(' / ');
    const fmtProblems = problems.length === 0 ? 'no format problems' : `${problems.length} format problem${problems.length > 1 ? 's' : ''}`;
    let summary = native.length > 0 ? `Looks like ${looks}; ${fmtProblems}` : fmtProblems[0].toUpperCase() + fmtProblems.slice(1);
    if (contra.some((s) => s.strength === 'high')) {
      status = 'fail';
      conf = 'high';
      summary = contra.find((s) => s.strength === 'high')!.text;
    } else if (contra.length > 0 || problems.length > 0) {
      status = 'warn';
      conf = 'medium';
      summary = contra[0]?.text ?? problems[0];
    }
    const upstream = [...new Set(clues.map((c) => c.points).filter((p) => ['aws-bedrock', 'google-vertex', 'azure-openai', 'azure', 'one-api/new-api', 'litellm', 'openrouter'].includes(p)))];
    return outcome(status, conf, summary, details, signals, { id: r.id, model: r.model, clues, problems, upstream, limitProbe: limitData, models: metaData, headers: Object.keys(r.headers) });
  },
};
