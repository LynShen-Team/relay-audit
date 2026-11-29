import { randomBytes } from 'node:crypto';
import { countSync } from './tokens.js';

const WORDS = (
  'river stone window garden morning paper engine harbor signal winter market lantern bridge orchard ' +
  'compass ladder kitchen meadow pocket thunder candle valley mirror basket cotton silver village ' +
  'station theory pattern chapter canvas copper fabric island journal lemon marble needle ocean ' +
  'pepper rabbit saddle tunnel violin wagon yellow anchor blanket cabin desert feather granite ' +
  'helmet ivory jacket kettle lumber magnet nectar oyster pillow quartz ribbon shadow timber ' +
  'velvet walnut zipper archive barley cellar dolphin ember falcon glacier hollow inkwell juniper ' +
  'keystone lattice monsoon nutmeg outpost prairie quiver rafter sparrow trellis umbrella vessel ' +
  'willow quietly slowly carefully gently rarely briefly nearly openly simply calmly ' +
  'carries follows gathers measures records repairs shapes sorts traces turns watches writes ' +
  'bright quiet narrow heavy gentle steady hollow rapid distant patient curious ordinary ' +
  'before after during beyond within around across under above beside between'
).split(' ');

/** Small seeded PRNG (mulberry32) so filler text is reproducible from a seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sentence(r: () => number): string {
  const len = 8 + Math.floor(r() * 9);
  const words: string[] = [];
  for (let i = 0; i < len; i++) words.push(WORDS[Math.floor(r() * WORDS.length)]);
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return `${words.join(' ')}.`;
}

function paragraph(r: () => number): string {
  const n = 4 + Math.floor(r() * 4);
  const s: string[] = [];
  for (let i = 0; i < n; i++) s.push(sentence(r));
  return s.join(' ');
}

/** Paragraphs of neutral filler totalling about `tokens` o200k tokens. */
export function fillerParagraphs(tokens: number, seed: number): string[] {
  const r = rng(seed);
  const out: string[] = [];
  let total = 0;
  while (total < tokens) {
    const p = paragraph(r);
    out.push(p);
    total += countSync(p) + 1;
  }
  return out;
}

export function filler(tokens: number, seed: number): string {
  return fillerParagraphs(tokens, seed).join('\n\n');
}

/** A short random code that no model can guess, e.g. "K7Q-4M2-ZP9". */
export function randomCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(9);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 3).join('')}-${chars.slice(3, 6).join('')}-${chars.slice(6, 9).join('')}`;
}

export function randomSeed(): number {
  return randomBytes(4).readUInt32LE(0);
}

/**
 * Filler of about `tokens` tokens with needles inserted at the given fractions of its length.
 * Each needle is a sentence naming a vault label and its code.
 */
export function haystack(tokens: number, seed: number, needles: { at: number; label: string; code: string }[]): string {
  const paras = fillerParagraphs(tokens, seed);
  const sorted = [...needles].sort((a, b) => b.at - a.at);
  for (const nd of sorted) {
    const idx = Math.min(paras.length, Math.max(0, Math.round(paras.length * nd.at)));
    paras.splice(idx, 0, `The code for vault ${nd.label} is ${nd.code}.`);
  }
  return paras.join('\n\n');
}
