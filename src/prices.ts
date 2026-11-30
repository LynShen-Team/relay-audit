import { readFile } from 'node:fs/promises';
import { normalizeModelId } from './data.js';
import { ModelPrice, PriceRow, Usage } from './types.js';

/** Where prices come from when --prices is not given: the open ai-almanac price dataset (official list prices). */
export const DEFAULT_PRICES_URL: string | null = 'https://lynshen-team.github.io/ai-almanac/prices/v1/models.json';

export type PriceFormat = 'auto' | 'simple' | 'pricebook' | 'litellm';

export interface PriceTable {
  source: string;
  format: Exclude<PriceFormat, 'auto'>;
  models: Map<string, ModelPrice>;
}

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function n(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function detectFormat(doc: unknown): Exclude<PriceFormat, 'auto'> {
  if (Array.isArray(doc)) return 'pricebook';
  if (!isObj(doc)) throw new Error('price file must be a JSON object or array');
  if (Array.isArray(doc.models) || Array.isArray(doc.providers)) return 'pricebook';
  if (isObj(doc.models)) return 'simple';
  const sample = Object.values(doc).find((v) => isObj(v) && ('input_cost_per_token' in v || 'output_cost_per_token' in v));
  if (sample) return 'litellm';
  throw new Error('unrecognized price format; use --prices-format simple|pricebook|litellm');
}

function add(map: Map<string, ModelPrice>, keys: string[], p: ModelPrice): void {
  for (const k of keys) {
    for (const key of [k, k.toLowerCase(), normalizeModelId(k)]) if (!map.has(key)) map.set(key, p);
  }
}

function parseSimple(doc: Json, source: string): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>();
  const currency = typeof doc.currency === 'string' ? doc.currency : 'USD';
  for (const [id, raw] of Object.entries(doc.models as Json)) {
    if (!isObj(raw)) continue;
    const input = n(raw.input);
    const output = n(raw.output);
    if (input === null || output === null) continue;
    const row: PriceRow = {
      currency: typeof raw.currency === 'string' ? raw.currency : currency,
      input,
      output,
      cacheRead: n(raw.cache_read),
      cacheWrite: n(raw.cache_write),
      cacheWrite1h: n(raw.cache_write_1h),
      inputLte: null,
      inputGt: null,
    };
    const aliases = Array.isArray(raw.aliases) ? raw.aliases.filter((a): a is string => typeof a === 'string') : [];
    add(map, [id, ...aliases], { model: id, rows: [row], context: n(raw.context_window), maxOutput: n(raw.max_output), source });
  }
  return map;
}

function parsePricebook(doc: unknown, source: string): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>();
  const models: Json[] = [];
  const collect = (v: unknown) => {
    if (isObj(v) && Array.isArray(v.models)) for (const m of v.models) if (isObj(m)) models.push(m);
  };
  if (Array.isArray(doc)) doc.forEach(collect);
  else if (isObj(doc)) {
    collect(doc);
    if (Array.isArray(doc.providers)) doc.providers.forEach(collect);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const m of models) {
    const id = typeof m.id === 'string' ? m.id : null;
    if (!id || !Array.isArray(m.prices)) continue;
    const rows: (PriceRow & { timed: boolean })[] = [];
    for (const p of m.prices) {
      if (!isObj(p)) continue;
      const tier = typeof p.tier === 'string' ? p.tier : 'standard';
      if (tier !== 'standard' || typeof p.region === 'string') continue;
      if (typeof p.from === 'string' && p.from > today) continue;
      if (typeof p.until === 'string' && p.until < today) continue;
      const input = n(p.input);
      const output = n(p.output);
      if (input === null || output === null) continue;
      const when = isObj(p.when) ? p.when : {};
      rows.push({
        currency: typeof p.currency === 'string' ? p.currency : 'USD',
        input,
        output,
        cacheRead: n(p.cache_read),
        cacheWrite: n(p.cache_write),
        cacheWrite1h: n(p.cache_write_1h) ?? n(p.cache_write_long),
        inputLte: n(when.input_tokens_lte),
        inputGt: n(when.input_tokens_gt),
        // Rows tied to a time of day, a thinking mode or an output band rank after unconditional ones.
        timed: ['time', 'mode', 'output_tokens_gt', 'output_tokens_lte'].some((k) => when[k] !== undefined && when[k] !== null),
      });
    }
    // Rows limited to a time of day (peak/off-peak) come after the unconditional ones.
    rows.sort((a, b) => Number(a.timed) - Number(b.timed));
    if (rows.length === 0) continue;
    const aliases = Array.isArray(m.aliases) ? m.aliases.filter((a): a is string => typeof a === 'string') : [];
    const keys = [id, ...aliases, ...(typeof m.key === 'string' ? [m.key] : [])];
    add(map, keys, { model: id, rows: rows.map(({ timed, ...r }) => (void timed, r)), context: n(m.context_window), maxOutput: n(m.max_output), source });
  }
  return map;
}

function parseLitellm(doc: Json, source: string): Map<string, ModelPrice> {
  const map = new Map<string, ModelPrice>();
  for (const [key, raw] of Object.entries(doc)) {
    if (!isObj(raw) || key === 'sample_spec') continue;
    const inTok = n(raw.input_cost_per_token);
    const outTok = n(raw.output_cost_per_token);
    if (inTok === null || outTok === null) continue;
    const perM = (v: number | null) => (v === null ? null : Math.round(v * 1e6 * 1e6) / 1e6);
    const row: PriceRow = {
      currency: 'USD',
      input: perM(inTok) as number,
      output: perM(outTok) as number,
      cacheRead: perM(n(raw.cache_read_input_token_cost)),
      cacheWrite: perM(n(raw.cache_creation_input_token_cost)),
      cacheWrite1h: perM(n(raw.cache_creation_input_token_cost_above_1hr)),
      inputLte: null,
      inputGt: null,
    };
    const p: ModelPrice = {
      model: key,
      rows: [row],
      context: n(raw.max_input_tokens),
      maxOutput: n(raw.max_output_tokens),
      source,
    };
    add(map, [key], p);
  }
  return map;
}

export function parsePrices(doc: unknown, source: string, format: PriceFormat = 'auto'): PriceTable {
  const f = format === 'auto' ? detectFormat(doc) : format;
  let models: Map<string, ModelPrice>;
  if (f === 'simple') {
    if (!isObj(doc) || !isObj(doc.models)) throw new Error('simple price format needs {"models": {...}}');
    models = parseSimple(doc, source);
  } else if (f === 'pricebook') models = parsePricebook(doc, source);
  else {
    if (!isObj(doc)) throw new Error('litellm price format must be an object');
    models = parseLitellm(doc, source);
  }
  return { source, format: f, models };
}

export async function loadPrices(where: string, format: PriceFormat = 'auto', fetchImpl: typeof fetch = fetch): Promise<PriceTable> {
  let text: string;
  if (/^https?:\/\//i.test(where)) {
    const res = await fetchImpl(where, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`could not fetch prices from ${where}: HTTP ${res.status}`);
    text = await res.text();
  } else {
    text = await readFile(where, 'utf8');
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`price file ${where} is not valid JSON: ${(e as Error).message}`);
  }
  return parsePrices(doc, where, format);
}

export function findPrice(table: PriceTable, model: string): ModelPrice | null {
  const tries = [model, model.toLowerCase(), normalizeModelId(model)];
  const norm = normalizeModelId(model);
  tries.push(norm.replace(/-\d{8}$/, ''), `anthropic/${norm}`, `openai/${norm}`, `deepseek/${norm}`);
  for (const t of tries) {
    const p = table.models.get(t);
    if (p) return p;
  }
  return null;
}

export function pickRow(price: ModelPrice, promptTokens: number): PriceRow {
  const fits = price.rows.filter(
    (r) => (r.inputLte === null || promptTokens <= r.inputLte) && (r.inputGt === null || promptTokens > r.inputGt),
  );
  return fits[0] ?? price.rows[0];
}

/** Expected cost of one request. Missing cache prices fall back to the input price. */
export function costOf(price: ModelPrice, usage: Usage, scale = 1): number | null {
  if (usage.output === null && usage.input === null) return null;
  const prompt = usage.promptTotal ?? usage.input ?? 0;
  const row = pickRow(price, prompt);
  const input = usage.input ?? 0;
  const cost =
    input * row.input +
    (usage.cacheRead ?? 0) * (row.cacheRead ?? row.input) +
    (usage.cacheWrite ?? 0) * (row.cacheWrite ?? row.input) +
    (usage.output ?? 0) * row.output;
  return (cost / 1e6) * scale;
}

export function formatMoney(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return 'n/a';
  const sym = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency === 'EUR' ? '€' : `${currency} `;
  const digits = amount < 0.01 ? 5 : amount < 1 ? 4 : 2;
  return `${sym}${amount.toFixed(digits)}`;
}
