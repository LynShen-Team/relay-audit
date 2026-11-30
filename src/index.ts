import { ALL_CHECKS } from './checks/index.js';
import { Check, RunContext } from './checks/types.js';
import { lookupModel } from './data.js';
import { Endpoint } from './endpoint.js';
import { costOf, DEFAULT_PRICES_URL, findPrice, loadPrices, PriceFormat, PriceTable } from './prices.js';
import { loadTokenizers } from './tokens.js';
import { CheckResult, ModelPrice, Plan, Protocol, RequestLog } from './types.js';
import { Verdict, verdicts } from './verdict.js';

export const VERSION = '0.1.1';

export interface AuditOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol?: Protocol | 'auto';
  /** Run only these checks (deep ones included when named). */
  only?: string[];
  skip?: string[];
  /** Also run the checks that cost real money (long output, long context). */
  deep?: boolean;
  /** Price table: a file path or an http(s) URL. */
  prices?: string | null;
  pricesFormat?: PriceFormat;
  priceScale?: number;
  contextTokens?: number | null;
  maxOutputTokens?: number | null;
  /** Official Anthropic key, used only for free count_tokens calls to get reference counts. */
  referenceKey?: string | null;
  referenceBaseUrl?: string;
  timeoutMs?: number;
  anthropicVersion?: string;
  auth?: 'auto' | 'x-api-key' | 'bearer';
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
  onProgress?: (e: ProgressEvent) => void;
  /** Called with the plan before any billed request; return false to stop. */
  confirm?: (plan: PlanSummary) => Promise<boolean>;
}

export type ProgressEvent =
  | { type: 'start'; check: Check }
  | { type: 'done'; check: Check; result: CheckResult }
  | { type: 'skip'; check: Check; reason: string };

export interface PlanSummary {
  checks: { id: string; title: string; deep: boolean; plan: Plan }[];
  skipped: { id: string; title: string; reason: string }[];
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Rough expected cost in `currency`, or null without a price. */
  cost: number | null;
  currency: string | null;
  priceSource: string | null;
  priceModel: string | null;
  /** Why there is no price, when the default price list could not be loaded. */
  priceNote: string | null;
  deepOff: boolean;
}

export interface Report {
  tool: { name: string; version: string };
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  target: {
    baseUrl: string;
    protocol: Protocol;
    model: string;
    modelName: string | null;
    vendor: string | null;
    auth: string;
  };
  plan: PlanSummary;
  results: CheckResult[];
  verdicts: Verdict[];
  requests: RequestLog[];
  cost: { expected: number | null; currency: string | null; priceSource: string | null };
  aborted: string | null;
}

export class AuditError extends Error {}

export function detectProtocol(model: string, baseUrl: string): Protocol {
  if (/\/anthropic(\/|$)/i.test(baseUrl)) return 'anthropic';
  return /^(.*\/)?claude-/i.test(model.trim()) ? 'anthropic' : 'openai';
}

export function selectChecks(o: Pick<AuditOptions, 'only' | 'skip' | 'deep'>): Check[] {
  const known = new Set(ALL_CHECKS.map((c) => c.id));
  for (const id of [...(o.only ?? []), ...(o.skip ?? [])]) {
    if (!known.has(id)) throw new AuditError(`unknown check "${id}"; known: ${[...known].join(', ')}`);
  }
  return ALL_CHECKS.filter((c) => {
    if (o.skip?.includes(c.id)) return false;
    if (o.only && o.only.length > 0) return o.only.includes(c.id) || (c.id === 'billing' && !o.skip?.includes('billing'));
    return !c.deep || o.deep === true;
  });
}

export function estimate(ctx: RunContext, checks: Check[], deepOff: boolean): PlanSummary {
  const sum: PlanSummary = {
    checks: [],
    skipped: [],
    requests: 1,
    inputTokens: 20,
    outputTokens: 20,
    cost: null,
    currency: null,
    priceSource: ctx.prices?.source ?? null,
    priceModel: ctx.price?.model ?? null,
    priceNote: null,
    deepOff,
  };
  for (const c of checks) {
    const why = c.applies(ctx);
    if (why) {
      sum.skipped.push({ id: c.id, title: c.title, reason: why });
      continue;
    }
    const p = c.plan(ctx);
    sum.checks.push({ id: c.id, title: c.title, deep: c.deep, plan: p });
    sum.requests += p.requests;
    sum.inputTokens += p.inputTokens;
    sum.outputTokens += p.outputTokens;
  }
  if (ctx.price) {
    sum.cost = costOf(ctx.price, { promptTotal: sum.inputTokens, input: sum.inputTokens, cacheRead: 0, cacheWrite: 0, output: sum.outputTokens, reasoning: null }, ctx.priceScale);
    sum.currency = ctx.price.rows[0]?.currency ?? 'USD';
  }
  return sum;
}

function hint(status: number, error: string): string {
  if (status === 401 || status === 403) return 'The key was rejected. Check the key, and --auth x-api-key|bearer for Anthropic-style endpoints.';
  if (status === 404) return 'Endpoint not found. Check --base-url (usually ends in /v1 or nothing) and --protocol.';
  if (/model/i.test(error)) return 'The model name may be wrong for this endpoint.';
  return '';
}

export async function runAudit(o: AuditOptions): Promise<Report> {
  const started = Date.now();
  await loadTokenizers();
  const protocol = !o.protocol || o.protocol === 'auto' ? detectProtocol(o.model, o.baseUrl) : o.protocol;
  const info = lookupModel(o.model);
  const ep = new Endpoint({
    baseUrl: o.baseUrl,
    apiKey: o.apiKey,
    model: o.model,
    protocol,
    info,
    timeoutMs: o.timeoutMs ?? 120_000,
    anthropicVersion: o.anthropicVersion ?? '2023-06-01',
    auth: o.auth ?? 'auto',
    fetchImpl: o.fetchImpl,
    retryDelayMs: o.retryDelayMs,
  });

  let prices: PriceTable | null = null;
  let priceNote: string | null = null;
  const priceWhere = o.prices === undefined ? DEFAULT_PRICES_URL : o.prices;
  if (priceWhere) {
    try {
      prices = await loadPrices(priceWhere, o.pricesFormat ?? 'auto', o.fetchImpl);
    } catch (e) {
      // An explicit --prices must work; the default list is a convenience and may be unreachable.
      if (o.prices !== undefined) throw new AuditError((e as Error).message);
      priceNote = `default price list unavailable (${(e as Error).message}); pass --prices <file>`;
    }
  }
  const price: ModelPrice | null = prices ? findPrice(prices, o.model) : null;

  const ctx: RunContext = {
    ep,
    prices,
    price,
    priceScale: o.priceScale ?? 1,
    limits: { context: price?.context ?? info.context, maxOutput: price?.maxOutput ?? info.maxOutput },
    options: {
      contextTokens: o.contextTokens ?? null,
      maxOutputTokens: o.maxOutputTokens ?? null,
      referenceKey: o.referenceKey ?? null,
      referenceBaseUrl: o.referenceBaseUrl ?? 'https://api.anthropic.com',
    },
    results: new Map(),
    facts: new Map(),
    log: () => {},
  };

  const checks = selectChecks(o);
  const deepOff = !o.deep && !(o.only ?? []).some((id) => ALL_CHECKS.find((c) => c.id === id)?.deep);
  const plan = estimate(ctx, checks, deepOff);
  plan.priceNote = priceNote;
  const report: Report = {
    tool: { name: 'relay-audit', version: VERSION },
    startedAt: new Date(started).toISOString(),
    finishedAt: '',
    durationMs: 0,
    target: { baseUrl: o.baseUrl, protocol, model: o.model, modelName: info.name, vendor: info.vendor, auth: ep.authScheme },
    plan,
    results: [],
    verdicts: [],
    requests: ep.logs,
    cost: { expected: null, currency: null, priceSource: prices?.source ?? null },
    aborted: null,
  };
  const finish = (): Report => {
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - started;
    report.target.auth = ep.authScheme;
    report.verdicts = verdicts(o.model, report.results.filter((r) => r.status !== 'skip'));
    const billing = report.results.find((r) => r.id === 'billing');
    report.cost = {
      expected: (billing?.data.expectedCost as number | null | undefined) ?? null,
      currency: (billing?.data.currency as string | null | undefined) ?? null,
      priceSource: prices?.source ?? null,
    };
    return report;
  };

  if (o.confirm && !(await o.confirm(plan))) {
    report.aborted = 'cancelled before any request';
    return finish();
  }

  const pre = await ep.ask({ check: 'preflight', label: 'connection', messages: [{ role: 'user', content: 'Reply with OK.' }], maxTokens: info.thinking === 'always' ? 256 : 16, lowEffort: true });
  if (!pre.ok) {
    const h = hint(pre.status, pre.error ?? '');
    throw new AuditError(`First request to ${ep.url(protocol === 'anthropic' ? '/messages' : '/chat/completions')} failed: ${pre.error}${h ? `\n${h}` : ''}`);
  }
  report.target.auth = ep.authScheme;

  for (const check of checks) {
    const why = check.applies(ctx);
    if (why) {
      const skipped: CheckResult = { id: check.id, title: check.title, status: 'skip', confidence: 'low', summary: why, details: [], signals: [], data: {}, durationMs: 0 };
      report.results.push(skipped);
      ctx.results.set(check.id, skipped);
      o.onProgress?.({ type: 'skip', check, reason: why });
      continue;
    }
    o.onProgress?.({ type: 'start', check });
    const t0 = Date.now();
    let result: CheckResult;
    try {
      const r = await check.run(ctx);
      result = { id: check.id, title: check.title, ...r, durationMs: Date.now() - t0 };
    } catch (e) {
      result = { id: check.id, title: check.title, status: 'error', confidence: 'low', summary: (e as Error).message, details: [], signals: [], data: {}, durationMs: Date.now() - t0 };
    }
    report.results.push(result);
    ctx.results.set(check.id, result);
    o.onProgress?.({ type: 'done', check, result });
  }
  return finish();
}

export { ALL_CHECKS } from './checks/index.js';
export { lookupModel, normalizeModelId } from './data.js';
export { loadPrices, parsePrices, findPrice, costOf } from './prices.js';
export { renderMarkdown } from './report/markdown.js';
export { renderTerminal } from './report/terminal.js';
export type { CheckResult, Signal, Status, Usage } from './types.js';
export type { Verdict } from './verdict.js';
