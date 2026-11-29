import { request } from './http.js';
import { USER_AGENT } from './endpoint.js';
import { probePrompts } from './tokens.js';

export interface MeasuredCounts {
  base: number;
  deltas: Record<string, number>;
}

/**
 * Measure the probe deltas on the official Anthropic token-counting endpoint
 * (POST /v1/messages/count_tokens, free of charge). Needs an official API key.
 */
export async function measureAnthropicReference(
  model: string,
  apiKey: string,
  baseUrl = 'https://api.anthropic.com',
  fetchImpl?: typeof fetch,
): Promise<MeasuredCounts> {
  const root = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  const counts: Record<string, number> = {};
  for (const p of probePrompts()) {
    const res = await request(`${root}/v1/messages/count_tokens`, {
      headers: {
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: { model, messages: [{ role: 'user', content: p.content }] },
      timeoutMs: 60_000,
      fetchImpl,
    });
    const j = res.json as { input_tokens?: unknown; error?: { message?: string } } | null;
    if (res.status !== 200 || typeof j?.input_tokens !== 'number') {
      const why = res.networkError ?? j?.error?.message ?? `HTTP ${res.status}`;
      throw new Error(`count_tokens failed for ${model}: ${why}`);
    }
    counts[p.id] = j.input_tokens;
  }
  const deltas: Record<string, number> = {};
  for (const [id, c] of Object.entries(counts)) if (id !== 'base') deltas[id] = c - counts.base;
  return { base: counts.base, deltas };
}
