import { billingCheck } from './billing.js';
import { cacheCheck } from './cache.js';
import { identityCheck } from './identity.js';
import { contextCheck, maxOutputCheck } from './limits.js';
import { logprobsCheck } from './logprobs.js';
import { protocolCheck } from './protocol.js';
import { streamingCheck } from './streaming.js';
import { thinkingCheck } from './thinking.js';
import { tokenizerCheck } from './tokenizer.js';
import { toolsCheck } from './tools.js';
import { Check } from './types.js';

/** All checks in run order. Billing must stay last: it reads the others. */
export const ALL_CHECKS: Check[] = [
  identityCheck,
  tokenizerCheck,
  protocolCheck,
  thinkingCheck,
  logprobsCheck,
  cacheCheck,
  toolsCheck,
  streamingCheck,
  maxOutputCheck,
  contextCheck,
  billingCheck,
];

export function checkById(id: string): Check | undefined {
  return ALL_CHECKS.find((c) => c.id === id);
}
