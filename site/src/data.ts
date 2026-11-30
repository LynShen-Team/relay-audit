import probes from '../../data/probes.json';
import ref from '../../data/token-reference.json';

export const PROBE_IDS = probes.probes.map((p) => p.id);

export const PROBE_LABELS: Record<string, string> = {
  english: 'English',
  chinese: '中文',
  code: 'Code',
  numbers: 'Numbers',
  symbols: 'Emoji',
  repeats: 'Repeats',
  multilingual: 'Scripts',
  url: 'URL',
};

const NAMES: Record<string, string> = {
  o200k_base: 'OpenAI o200k',
  cl100k_base: 'OpenAI cl100k',
  'deepseek-v4': 'DeepSeek-V4',
  'deepseek-v3': 'V3',
  'qwen3.8': 'Qwen3.8',
  qwen3: 'Qwen3',
  'glm-5.3': 'GLM-5.3',
  'glm-4.6': 'GLM-4.6',
  'kimi-k3': 'Kimi K3',
  'kimi-k2': 'K2',
  'minimax-m3': 'MiniMax-M3',
  'minimax-m2': 'M2',
};

export interface TokenizerRow {
  id: string;
  name: string;
  deltas: Record<string, number>;
}

// Tokenizers with identical counts on every probe are one fingerprint (e.g. DeepSeek-V4 and V3): merge them.
export const TOKENIZERS: TokenizerRow[] = [];
for (const t of ref.tokenizers) {
  const deltas = t.deltas as Record<string, number>;
  const twin = TOKENIZERS.find((x) => JSON.stringify(x.deltas) === JSON.stringify(deltas));
  if (twin) twin.name += ` / ${NAMES[t.id] ?? t.id}`;
  else TOKENIZERS.push({ id: t.id, name: NAMES[t.id] ?? t.id, deltas });
}

/** The relay simulated in the test suite: sold as Claude, billing exactly like OpenAI o200k. */
export const ENDPOINT = TOKENIZERS[0].deltas;

export const MAX_DELTA = Math.max(...TOKENIZERS.flatMap((t) => PROBE_IDS.map((id) => t.deltas[id])));

export const REPO = 'https://github.com/LynShen-Team/relay-audit';
export const COMMAND = 'npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-opus-5-5';
