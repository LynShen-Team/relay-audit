import { readFileSync } from 'node:fs';
import { ModelInfo } from './types.js';

const DATA_DIR = new URL('../../data/', import.meta.url);

export function readData<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, DATA_DIR), 'utf8')) as T;
}

export interface ProbeSet {
  version: number;
  prefix: string;
  suffix: string;
  probes: { id: string; text: string }[];
}

export interface TokenizerReference {
  id: string;
  source: string;
  base: number;
  deltas: Record<string, number>;
  /** For measured references: the model the counts were taken from. */
  model?: string;
}

export interface ReferenceFile {
  probes_version: number;
  tokenizers: TokenizerReference[];
  measured: TokenizerReference[];
}

interface RegistryRow {
  match: string;
  vendor: string;
  name: string;
  tokenizer: string | null;
  context: number | null;
  max_output: number | null;
  thinking?: 'always' | 'adaptive' | 'budget' | null;
  logprobs?: boolean | null;
  reasoning?: boolean | null;
}

export interface Registry {
  vendors: Record<string, { name: string; self_names: string[] }>;
  tokenizers: Record<string, { label: string; vendor: string }>;
  models: RegistryRow[];
}

let registryCache: Registry | null = null;
export function registry(): Registry {
  registryCache ??= readData<Registry>('models.json');
  return registryCache;
}

let probesCache: ProbeSet | null = null;
export function probeSet(): ProbeSet {
  probesCache ??= readData<ProbeSet>('probes.json');
  return probesCache;
}

let refCache: ReferenceFile | null = null;
export function referenceFile(): ReferenceFile {
  refCache ??= readData<ReferenceFile>('token-reference.json');
  return refCache;
}

/**
 * Normalize a model id for registry lookup: lowercase, drop routing prefixes such as
 * "anthropic/" or "us.anthropic.", and drop decorations relays add ("[1m]", "-thinking").
 */
export function normalizeModelId(id: string): string {
  let m = id.trim().toLowerCase();
  m = m.replace(/^.*\//, '');
  m = m.replace(/^(us|eu|apac|global)\.anthropic\./, '').replace(/^anthropic\./, '');
  m = m.replace(/\[[^\]]*\]$/, '');
  m = m.replace(/@\d{8}$/, '');
  m = m.replace(/-v\d+:\d+$/, '');
  return m;
}

export function lookupModel(id: string): ModelInfo {
  const reg = registry();
  const normalized = normalizeModelId(id);
  for (const row of reg.models) {
    if (new RegExp(row.match).test(normalized)) {
      return {
        id,
        normalized,
        vendor: row.vendor,
        vendorName: reg.vendors[row.vendor]?.name ?? row.vendor,
        name: row.name,
        tokenizer: row.tokenizer,
        context: row.context,
        maxOutput: row.max_output,
        thinking: row.thinking ?? null,
        logprobs: row.logprobs ?? null,
        reasoning: row.reasoning ?? null,
      };
    }
  }
  return {
    id,
    normalized,
    vendor: null,
    vendorName: null,
    name: null,
    tokenizer: null,
    context: null,
    maxOutput: null,
    thinking: null,
    logprobs: null,
    reasoning: null,
  };
}

/** Which vendor a free-text self-description names, if exactly one. */
export function vendorFromText(text: string): string | null {
  const t = text.toLowerCase();
  const hits = new Set<string>();
  for (const [id, v] of Object.entries(registry().vendors)) {
    if (v.self_names.some((n) => t.includes(n.toLowerCase()))) hits.add(id);
  }
  return hits.size === 1 ? [...hits][0] : null;
}
