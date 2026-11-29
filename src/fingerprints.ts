/** Pattern tables for response ids, headers, usage shapes and error messages. */

export interface Clue {
  /** Vendor or platform the clue points at, e.g. "anthropic", "aws-bedrock", "deepseek", "new-api". */
  points: string;
  text: string;
}

export function anthropicIdClue(id: string | null): Clue | null {
  if (!id) return { points: 'none', text: 'response has no id' };
  if (/^msg_bdrk_[A-Za-z0-9]{16,}$/.test(id)) return { points: 'aws-bedrock', text: `message id ${id.slice(0, 14)}… has the Amazon Bedrock form` };
  if (/^msg_vrtx_[A-Za-z0-9]{16,}$/.test(id)) return { points: 'google-vertex', text: `message id ${id.slice(0, 14)}… has the Google Vertex AI form` };
  if (/^msg_[A-Za-z0-9]{20,}$/.test(id)) return { points: 'anthropic', text: `message id ${id.slice(0, 10)}… has the Anthropic form` };
  if (/^chatcmpl-/.test(id)) return { points: 'openai-format', text: `message id ${id.slice(0, 14)}… is an OpenAI chat id: the reply was converted from an OpenAI-format upstream` };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { points: 'other', text: `message id is a bare UUID, not the Anthropic msg_ form` };
  return { points: 'other', text: `message id "${id.slice(0, 24)}" does not have the Anthropic msg_ form` };
}

export function openaiIdClue(id: string | null, body: Record<string, unknown>): Clue[] {
  const out: Clue[] = [];
  if (!id) out.push({ points: 'none', text: 'response has no id' });
  else if (/^chatcmpl-[0-9a-f]{32}$/.test(id)) out.push({ points: 'vllm', text: 'id has the vLLM form (chatcmpl- + 32 hex): a self-hosted open model server' });
  else if (/^chatcmpl-[A-Za-z0-9]{29}$/.test(id) && /[A-Z]/.test(id.slice(9))) out.push({ points: 'openai', text: `id ${id.slice(0, 14)}… has the OpenAI form` });
  else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) out.push({ points: 'info', text: 'id is a bare UUID (DeepSeek and several other vendors use this form)' });
  else if (/^msg_/.test(id)) out.push({ points: 'anthropic', text: `id ${id.slice(0, 10)}… is an Anthropic message id: converted from an Anthropic-format upstream` });
  else out.push({ points: 'info', text: `id "${id.slice(0, 24)}"` });
  const fp = body.system_fingerprint;
  if (typeof fp === 'string') {
    if (/_prod\d*/.test(fp)) out.push({ points: 'deepseek', text: `system_fingerprint "${fp}" has the DeepSeek form` });
    else if (/^fp_[0-9a-f]{8,}$/.test(fp)) out.push({ points: 'openai', text: `system_fingerprint ${fp} has the OpenAI form` });
  }
  if ('prompt_filter_results' in body || (Array.isArray(body.choices) && JSON.stringify(body.choices).includes('content_filter_results'))) {
    out.push({ points: 'azure-openai', text: 'content filter results are present (Azure OpenAI adds these)' });
  }
  return out;
}

/**
 * How strongly a clue contradicts the claimed vendor (null = it does not).
 * Platforms that resell the vendor's own models (Bedrock, Vertex, Azure) do not count against it.
 */
export function contradiction(claimedVendor: string | null, points: string): 'high' | 'medium' | null {
  if (!claimedVendor) return null;
  const table: Record<string, Record<string, 'high' | 'medium'>> = {
    anthropic: { 'openai-format': 'medium', openai: 'high', 'azure-openai': 'high', deepseek: 'high', moonshot: 'high', vllm: 'medium' },
    openai: { anthropic: 'high', 'aws-bedrock': 'high', 'google-vertex': 'high', deepseek: 'high', moonshot: 'high', vllm: 'medium' },
  };
  if (table[claimedVendor]) return table[claimedVendor][points] ?? null;
  if (points === claimedVendor) return null;
  if (points === 'anthropic' || points === 'deepseek' || points === 'moonshot') return 'high';
  if (points === 'openai' || points === 'azure-openai') return 'medium';
  return null;
}

/** Platforms that legitimately serve the vendor's models. */
export function nativePoints(claimedVendor: string | null): string[] {
  if (claimedVendor === 'anthropic') return ['anthropic', 'aws-bedrock', 'google-vertex'];
  if (claimedVendor === 'openai') return ['openai', 'azure-openai', 'azure'];
  return claimedVendor ? [claimedVendor] : [];
}

export function usageClues(raw: Record<string, unknown> | null): Clue[] {
  if (!raw) return [];
  const out: Clue[] = [];
  if ('prompt_cache_hit_tokens' in raw) out.push({ points: 'deepseek', text: 'usage has prompt_cache_hit_tokens (DeepSeek usage format)' });
  if ('cached_tokens' in raw && !('prompt_tokens_details' in raw)) out.push({ points: 'moonshot', text: 'usage has a top-level cached_tokens (Moonshot/Kimi usage format)' });
  if ('cache_creation' in raw && 'service_tier' in raw) out.push({ points: 'anthropic', text: 'usage has cache_creation and service_tier, like the current Anthropic API' });
  return out;
}

const HEADER_CLUES: [RegExp, string, string][] = [
  [/^anthropic-ratelimit-/, 'anthropic', 'Anthropic rate-limit headers are passed through'],
  [/^anthropic-organization-id$/, 'anthropic', 'anthropic-organization-id header is passed through'],
  [/^openai-(processing-ms|organization|version|project)$/, 'openai', 'OpenAI response headers are passed through'],
  [/^x-ratelimit-limit-(requests|tokens)$/, 'info', 'x-ratelimit-* headers are present'],
  [/^(x-amzn-requestid|x-amzn-bedrock-.*)$/, 'aws-bedrock', 'Amazon Bedrock headers are present'],
  [/^(apim-request-id|x-ms-region|azureml-model-session)$/, 'azure', 'Azure headers are present'],
  [/^x-oneapi-request-id$/, 'one-api/new-api', 'X-Oneapi-Request-Id header: the relay runs one-api or new-api'],
  [/^x-new-api-version$/, 'one-api/new-api', 'the relay runs new-api'],
  [/^x-litellm-/, 'litellm', 'the relay runs LiteLLM'],
  [/^x-openrouter-/, 'openrouter', 'OpenRouter headers are present'],
];

export function headerClues(h: Record<string, string>): Clue[] {
  const seen = new Set<string>();
  const out: Clue[] = [];
  for (const k of Object.keys(h)) {
    for (const [re, points, text] of HEADER_CLUES) {
      if (re.test(k) && !seen.has(text)) {
        seen.add(text);
        out.push({ points, text });
      }
    }
  }
  const rid = h['request-id'];
  if (rid && /^req_[A-Za-z0-9]{16,}$/.test(rid)) out.push({ points: 'anthropic', text: `request-id ${rid.slice(0, 10)}… has the Anthropic form` });
  return out;
}

export interface LimitLeak {
  /** Output-token limit the upstream error states. */
  maxOutput: number | null;
  /** Model name the upstream error mentions, if any. */
  model: string | null;
  points: string | null;
  message: string;
}

/** Read an error to an oversized max_tokens: upstream APIs often state the real limit and model. */
export function parseLimitError(message: string): LimitLeak {
  const m = message;
  let r = m.match(/max_tokens:\s*\d+\s*>\s*(\d+),\s*which is the maximum allowed number of output tokens for\s+([A-Za-z0-9._:@\/-]+)/i);
  if (r) return { maxOutput: Number(r[1]), model: r[2].replace(/[.,;]$/, ''), points: 'anthropic', message: m };
  r = m.match(/supports at most (\d+) completion tokens/i);
  if (r) return { maxOutput: Number(r[1]), model: null, points: 'openai', message: m };
  r = m.match(/valid range of max_tokens is \[\s*1\s*,\s*(\d+)\s*\]/i);
  if (r) return { maxOutput: Number(r[1]), model: null, points: 'deepseek', message: m };
  r = m.match(/max_tokens[^0-9]{0,40}(?:less than or equal to|<=|at most|maximum(?: value)?(?: is| of)?)\s*(\d{3,7})/i);
  if (r) return { maxOutput: Number(r[1]), model: null, points: null, message: m };
  r = m.match(/(?:range|between)[^\d]{0,20}\[?\s*1\s*,\s*(\d{3,7})\s*\]?/i);
  if (r && /max_tokens|max_new_tokens|output/i.test(m)) return { maxOutput: Number(r[1]), model: null, points: null, message: m };
  return { maxOutput: null, model: null, points: null, message: m };
}

/** Recognize the shape of an error body. */
export function errorShapeClue(json: unknown): Clue | null {
  if (!json || typeof json !== 'object') return { points: 'other', text: 'error body is not JSON' };
  const j = json as Record<string, unknown>;
  const e = j.error as Record<string, unknown> | undefined;
  const type = typeof e?.type === 'string' ? e.type : null;
  if (type && /new_api|one_api|shell_api|veloera|done_hub/i.test(type)) return { points: 'one-api/new-api', text: `error type "${type}" comes from one-api/new-api style relay software` };
  if (type === '<nil>') return { points: 'relay', text: 'error.type is "<nil>": the relay rebuilt the error body (a Go relay such as new-api)' };
  if (j.type === 'error' && e && typeof e.type === 'string') return { points: 'anthropic', text: `error body has the Anthropic shape (type "error", error.type "${e.type}")` };
  if (e && typeof e.message === 'string' && ('param' in e || 'code' in e)) return { points: 'openai', text: 'error body has the OpenAI shape (error.message/type/param/code)' };
  if (e && typeof e.message === 'string') return { points: 'other', text: 'error body has an error.message field' };
  return { points: 'other', text: 'error body has an unfamiliar shape' };
}
