import { Tiktoken } from 'js-tiktoken/lite';
import { probeSet, referenceFile, registry, TokenizerReference } from './data.js';

type EncodingName = 'o200k_base' | 'cl100k_base';
const encoders = new Map<EncodingName, Tiktoken>();

async function encoder(name: EncodingName): Promise<Tiktoken> {
  let enc = encoders.get(name);
  if (!enc) {
    const ranks =
      name === 'o200k_base'
        ? (await import('js-tiktoken/ranks/o200k_base')).default
        : (await import('js-tiktoken/ranks/cl100k_base')).default;
    enc = new Tiktoken(ranks);
    encoders.set(name, enc);
  }
  return enc;
}

/** Load o200k_base once so later calls to `countSync` work. */
export async function loadTokenizers(): Promise<void> {
  await encoder('o200k_base');
  await encoder('cl100k_base');
}

export function countSync(text: string, name: EncodingName = 'o200k_base'): number {
  const enc = encoders.get(name);
  if (!enc) throw new Error(`tokenizer ${name} not loaded`);
  return enc.encode(text, [], []).length;
}

/** Token pieces of `text` as strings (for comparing with logprob tokens). */
export function piecesSync(text: string, name: EncodingName = 'o200k_base'): string[] {
  const enc = encoders.get(name);
  if (!enc) throw new Error(`tokenizer ${name} not loaded`);
  return enc.encode(text, [], []).map((id) => enc.decode([id]));
}

/** Rough count for estimates: o200k, scaled for tokenizers known to use more tokens. */
export function estimateTokens(text: string, factor = 1): number {
  return Math.ceil(countSync(text) * factor);
}

export interface Candidate {
  id: string;
  /** Tokenizer ids this candidate stands for: identical tokenizers are merged (e.g. DeepSeek-V3 and V4). */
  ids: string[];
  label: string;
  vendor: string | null;
  source: string;
  /** Measured references name the model they were measured on. */
  model: string | null;
  base: number;
  deltas: Record<string, number>;
}

/** All tokenizers the fingerprint can recognize: open ones plus measured references. */
export function candidates(): Candidate[] {
  const reg = registry();
  const ref = referenceFile();
  const probes = probeSet();
  if (ref.probes_version !== probes.version) {
    throw new Error('data/token-reference.json does not match data/probes.json; regenerate it');
  }
  const fromRef = (t: TokenizerReference, measured: boolean): Candidate => ({
    id: measured ? `measured:${t.model ?? t.id}` : t.id,
    ids: [measured ? `measured:${t.model ?? t.id}` : t.id],
    label: measured ? `${t.model ?? t.id} (measured)` : reg.tokenizers[t.id]?.label ?? t.id,
    vendor: measured ? (t.model?.startsWith('claude') ? 'anthropic' : null) : reg.tokenizers[t.id]?.vendor ?? null,
    source: t.source,
    model: measured ? t.model ?? null : null,
    base: t.base,
    deltas: t.deltas,
  });
  // Tokenizers that give identical counts on every probe cannot be told apart: merge them into one candidate.
  const merged: Candidate[] = [];
  for (const c of ref.tokenizers.map((t) => fromRef(t, false))) {
    const twin = merged.find((m) => m.vendor === c.vendor && m.base === c.base && JSON.stringify(m.deltas) === JSON.stringify(c.deltas));
    if (twin) {
      twin.ids.push(c.id);
      twin.label = `${twin.label} / ${c.label}`;
    } else merged.push(c);
  }
  return [...merged, ...ref.measured.map((t) => fromRef(t, true))];
}

/** Probe prompts in a fixed order: index 0 is the baseline (no probe). */
export function probePrompts(): { id: string; content: string }[] {
  const p = probeSet();
  return [
    { id: 'base', content: p.prefix + p.suffix },
    ...p.probes.map((x) => ({ id: x.id, content: p.prefix + x.text + p.suffix })),
  ];
}
