import { Signal, Status, Strength } from '../types.js';
import { Check, fmtInt, outcome } from './types.js';

const PROMPT = 'Write the numbers from one to eighty in English words, separated by commas, and nothing else.';

export const streamingCheck: Check = {
  id: 'streaming',
  title: 'Streaming',
  deep: false,
  proves:
    'Streams a reply of a few hundred tokens and checks every event against the protocol (Anthropic: message_start → content blocks → message_delta → message_stop with matching event names; OpenAI: chat.completion.chunk objects ending in [DONE], with a usage chunk). ' +
    'Measures time to first token and output speed, and flags "fake streaming", where the whole reply arrives in one burst after it was fully generated.',
  limits: 'One sample: speed depends on load, region and your network. Speed alone does not identify a model.',
  applies: () => null,
  plan: (ctx) => ({ requests: 1, inputTokens: 40, outputTokens: ctx.ep.info.thinking === 'always' ? 900 : 500 }),
  async run(ctx) {
    const { ep } = ctx;
    const details: string[] = [];
    const signals: Signal[] = [];
    const r = await ep.ask({ check: 'streaming', label: 'stream', messages: [{ role: 'user', content: PROMPT }], maxTokens: ep.info.thinking === 'always' ? 2048 : 700, stream: true, lowEffort: true });
    if (!r.ok) return outcome('error', 'low', `stream failed: ${r.error}`, r.stream?.problems ?? []);
    const s = r.stream;
    if (!s) return outcome('fail', 'high', 'Asked for a stream, got a plain response', [], [{ topic: 'stream', direction: 'contradicts', strength: 'high', text: 'stream: true is ignored' }]);
    const problems = [...s.problems];
    const out = r.usage?.output ?? null;
    if (out === null) problems.push('no output token usage in the stream');
    const span = s.deltaTimes.length > 1 ? s.deltaTimes[s.deltaTimes.length - 1] - s.deltaTimes[0] : 0;
    const tps = out && span > 0 ? (out / span) * 1000 : null;
    details.push(`Events: ${s.events}, content deltas: ${s.deltaTimes.length}`);
    details.push(`First byte ${fmtInt(r.http.firstByteMs)} ms, first token ${fmtInt(r.ttftMs)} ms, total ${fmtInt(r.ms)} ms`);
    details.push(`Output: ${fmtInt(out)} tokens over ${fmtInt(span)} ms${tps ? ` = ${tps.toFixed(1)} tokens/s` : ''}`);
    const buffered = s.deltaTimes.length >= 10 && out !== null && out > 150 && span < 150;
    if (buffered) {
      signals.push({ topic: 'stream', direction: 'contradicts', strength: 'medium', text: `All ${s.deltaTimes.length} deltas arrived within ${span} ms: the reply was buffered, then replayed as a stream` });
    }
    for (const p of problems) details.push(`Problem: ${p}`);
    if (problems.length > 0) signals.push({ topic: 'stream', direction: 'contradicts', strength: 'high', text: problems[0] });
    let status: Status = 'pass';
    let conf: Strength = 'high';
    let summary = `TTFT ${fmtInt(r.ttftMs)} ms, ${tps ? `${tps.toFixed(0)} tokens/s` : 'speed n/a'}, events well formed`;
    if (problems.length > 0) {
      status = 'fail';
      summary = problems[0];
    } else if (buffered) {
      status = 'warn';
      conf = 'medium';
      summary = `Buffered: ${s.deltaTimes.length} deltas in ${span} ms after ${fmtInt(s.firstDeltaMs)} ms`;
    } else signals.push({ topic: 'stream', direction: 'supports', strength: 'high', text: summary });
    ctx.facts.set('streamSample', { text: r.text, output: out, thinking: r.thinking.length > 0 || (r.usage?.reasoning ?? 0) > 0 });
    return outcome(status, conf, summary, details, signals, {
      ttftMs: r.ttftMs,
      firstByteMs: r.http.firstByteMs,
      totalMs: r.ms,
      outputTokens: out,
      tokensPerSecond: tps,
      deltas: s.deltaTimes.length,
      events: s.events,
      problems,
      buffered,
    });
  },
};
