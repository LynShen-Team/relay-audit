export type Protocol = 'anthropic' | 'openai';

/** Outcome of one check. `info` = nothing to judge, `skip` = not run, `error` = could not run. */
export type Status = 'pass' | 'warn' | 'fail' | 'info' | 'skip' | 'error';

export type Strength = 'high' | 'medium' | 'low';

export type Topic = 'model' | 'cache' | 'tools' | 'stream' | 'billing' | 'limits';

/** One piece of evidence about a topic, e.g. "token counts match the DeepSeek tokenizer". */
export interface Signal {
  topic: Topic;
  /** Does it support the endpoint's claim, contradict it, or neither? */
  direction: 'supports' | 'contradicts' | 'neutral';
  strength: Strength;
  text: string;
}

/** Token usage as reported by the endpoint, normalized across protocols. null = field absent. */
export interface Usage {
  /** All prompt tokens: uncached + cache read + cache write. */
  promptTotal: number | null;
  /** Prompt tokens billed at the normal input price (not read from or written to cache). */
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  /** Part of `output` spent on reasoning, when the endpoint reports it. */
  reasoning: number | null;
}

export interface RequestLog {
  check: string;
  label: string;
  status: number;
  ms: number;
  ttftMs: number | null;
  usage: Usage | null;
  requestId: string | null;
  /** Expected cost of this request from the price table, in the table's currency. */
  cost: number | null;
  /** The request asked for prompt caching (Anthropic cache_control). */
  cacheRequested: boolean;
  error: string | null;
}

export interface CheckResult {
  id: string;
  title: string;
  status: Status;
  /** How much the status can be trusted. */
  confidence: Strength;
  summary: string;
  details: string[];
  signals: Signal[];
  data: Record<string, unknown>;
  durationMs: number;
}

export interface Plan {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelInfo {
  id: string;
  normalized: string;
  vendor: string | null;
  vendorName: string | null;
  name: string | null;
  tokenizer: string | null;
  context: number | null;
  maxOutput: number | null;
  thinking: 'always' | 'adaptive' | 'budget' | null;
  logprobs: boolean | null;
  reasoning: boolean | null;
}

export interface PriceRow {
  currency: string;
  input: number;
  output: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  cacheWrite1h: number | null;
  /** Row applies when prompt tokens <= this. */
  inputLte: number | null;
  /** Row applies when prompt tokens > this. */
  inputGt: number | null;
}

export interface ModelPrice {
  model: string;
  rows: PriceRow[];
  context: number | null;
  maxOutput: number | null;
  source: string;
}
