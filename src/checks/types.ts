import { Endpoint } from '../endpoint.js';
import { PriceTable } from '../prices.js';
import { CheckResult, ModelPrice, Plan, Signal, Status, Strength } from '../types.js';

export interface RunContext {
  ep: Endpoint;
  prices: PriceTable | null;
  price: ModelPrice | null;
  /** Multiplier applied to list prices (a relay's discount or markup). */
  priceScale: number;
  /** Context window and max output to test against: price file, then --flags, then registry. */
  limits: { context: number | null; maxOutput: number | null };
  options: {
    contextTokens: number | null;
    maxOutputTokens: number | null;
    referenceKey: string | null;
    referenceBaseUrl: string;
  };
  /** Results of checks that already ran, by id (billing reads the others). */
  results: Map<string, CheckResult>;
  /** Shared facts collected during the run (e.g. the overhead measured by the tokenizer check). */
  facts: Map<string, unknown>;
  log: (line: string) => void;
}

export interface Check {
  id: string;
  title: string;
  /** Deep checks cost real money and only run with --deep or when named in --only. */
  deep: boolean;
  /** What the check can show, and what it cannot (printed in --explain and the Markdown report). */
  proves: string;
  limits: string;
  applies(ctx: RunContext): string | null;
  plan(ctx: RunContext): Plan;
  run(ctx: RunContext): Promise<Omit<CheckResult, 'id' | 'title' | 'durationMs'>>;
}

export function outcome(
  status: Status,
  confidence: Strength,
  summary: string,
  details: string[] = [],
  signals: Signal[] = [],
  data: Record<string, unknown> = {},
): Omit<CheckResult, 'id' | 'title' | 'durationMs'> {
  return { status, confidence, summary, details, signals, data };
}

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
  return Math.round(n).toLocaleString('en-US');
}
