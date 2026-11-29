import { Msg, Reply } from '../endpoint.js';
import { Signal } from '../types.js';
import { Check, outcome } from './types.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Change 8 characters in the middle of a base64 signature, keeping it valid base64. */
export function tamper(sig: string): string {
  const chars = [...sig];
  const start = Math.max(0, Math.floor(chars.length / 2) - 4);
  for (let i = start; i < Math.min(chars.length, start + 8); i++) {
    const idx = B64.indexOf(chars[i]);
    chars[i] = idx < 0 ? chars[i] : B64[(idx + 7) % 64];
  }
  return chars.join('');
}

// A question that needs some reasoning: adaptive thinking skips trivial ones and returns no thinking block.
const QUESTION =
  'A train leaves at 14:37 and travels 283 km at 71 km/h, waits 12 minutes, then travels 159 km at 53 km/h. At what time does it arrive? Give only the time.';

export const thinkingCheck: Check = {
  id: 'thinking',
  title: 'Thinking signature',
  deep: false,
  proves:
    'Claude returns each thinking block with a cryptographic signature, and Anthropic\'s API (also on Amazon Bedrock and Google Vertex AI) rejects a later request that replays the block with a modified signature. ' +
    'The check asks a question with thinking on, replays the answer unchanged (must be accepted), then replays it with 8 characters of the signature changed (must be rejected with a signature error). ' +
    'A converter that serves another model cannot produce signatures Anthropic will verify.',
  limits:
    'Anthropic protocol only. If the tampered replay is accepted, either the upstream is not Anthropic or the relay strips thinking blocks from the history before forwarding; the check cannot tell which. ' +
    'A relay that remembers every signature it issued could fake the rejection, which is unlikely but possible.',
  applies: (ctx) => {
    if (ctx.ep.protocol !== 'anthropic') return 'Anthropic protocol only';
    if (ctx.ep.info.vendor !== 'anthropic') return 'only meaningful for Claude models';
    return null;
  },
  plan: () => ({ requests: 3, inputTokens: 1500, outputTokens: 1200 }),
  async run(ctx) {
    const { ep } = ctx;
    const details: string[] = [];
    const signals: Signal[] = [];
    let mode = ep.info.thinking;
    const patchFor = (m: typeof mode) => (body: Record<string, unknown>) => {
      if (m === 'budget') body.thinking = { type: 'enabled', budget_tokens: 2048 };
      else body.thinking = { type: 'adaptive' };
    };
    const maxTokens = 8000;
    const ask = (label: string, m: typeof mode) =>
      ep.ask({ check: 'thinking', label, messages: [{ role: 'user', content: QUESTION }], maxTokens, patch: patchFor(m) });
    let first: Reply = await ask('question with thinking', mode);
    if (!first.ok && mode !== 'budget' && /thinking|adaptive/i.test(first.error ?? '')) {
      mode = 'budget';
      first = await ask('question with thinking (budget)', mode);
    }
    if (!first.ok) return outcome('error', 'low', `thinking request failed: ${first.error}`);
    if (!first.thinking.some((b) => b.type === 'thinking' && b.signature)) {
      // Adaptive thinking may still decide not to think; one more try before judging.
      const again = await ask('question with thinking, again', mode);
      if (again.ok && again.thinking.some((b) => b.type === 'thinking' && b.signature)) first = again;
    }
    const block = first.thinking.find((b) => b.type === 'thinking' && b.signature);
    if (!block || !block.signature) {
      const unsigned = first.thinking.length > 0;
      signals.push({
        topic: 'model',
        direction: 'contradicts',
        strength: unsigned ? 'medium' : 'low',
        text: unsigned ? 'Thinking blocks come back without a signature' : 'No thinking block came back, so signatures could not be tested',
      });
      return outcome('warn', 'low', unsigned ? 'Thinking blocks have no signature' : 'No thinking block returned twice; signature not tested', details, signals, {
        blocks: first.content.map((b) => b.type),
      });
    }
    const sig = block.signature;
    const sigLooksRight = /^[A-Za-z0-9+/=_-]{40,}$/.test(sig);
    details.push(`Signature: ${sig.length} characters${sigLooksRight ? ', base64' : ', not base64'}`);
    if (!sigLooksRight) signals.push({ topic: 'model', direction: 'contradicts', strength: 'medium', text: 'Thinking signature is not a base64 string' });

    const replay = (content: unknown[]): Msg[] => [
      { role: 'user', content: QUESTION },
      { role: 'assistant', anthropicContent: content },
      { role: 'user', content: 'Thanks. Now reply with the single word OK.' },
    ];
    const original = first.content;
    const good = await ep.ask({ check: 'thinking', label: 'replay, signature intact', messages: replay(original), maxTokens, patch: patchFor(mode) });
    if (!good.ok) {
      details.push(`Intact replay failed: ${good.error}`);
      signals.push({ topic: 'model', direction: 'contradicts', strength: 'low', text: 'Replaying an unchanged thinking block fails' });
    }
    const altered = original.map((b) => (b === block.raw ? { ...b, signature: tamper(sig) } : b));
    const bad = await ep.ask({ check: 'thinking', label: 'replay, signature changed', messages: replay(altered), maxTokens, patch: patchFor(mode), noRetry: true });
    const data = { signatureLength: sig.length, intactAccepted: good.ok, tamperedAccepted: bad.ok, tamperedError: bad.error, mode };
    if (!bad.ok && /signature/i.test(bad.error ?? '')) {
      details.push(`Changed signature rejected: ${bad.error?.slice(0, 200)}`);
      signals.push({ topic: 'model', direction: 'supports', strength: 'high', text: 'A changed thinking signature was rejected: signatures are verified upstream' });
      return outcome(good.ok ? 'pass' : 'warn', 'high', 'Changed signature rejected, intact one accepted' + (good.ok ? '' : ' (intact replay failed)'), details, signals, data);
    }
    if (!bad.ok) {
      details.push(`Changed signature rejected with another error: ${bad.error?.slice(0, 200)}`);
      return outcome('warn', 'low', 'Changed signature rejected, but not with a signature error', details, signals, data);
    }
    signals.push({
      topic: 'model',
      direction: 'contradicts',
      strength: 'medium',
      text: "A thinking block with a changed signature was accepted; Anthropic's API rejects it",
    });
    return outcome('fail', 'medium', 'Changed signature accepted: not verified upstream, or the relay drops thinking history', details, signals, data);
  },
};
