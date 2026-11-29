// Measure Claude reference counts on the official API (free count_tokens calls) and store them in
// data/token-reference.json under "measured". Needs an official key in ANTHROPIC_API_KEY.
// Usage: npm run build && node scripts/measure-reference.mjs claude-opus-5-5 claude-sonnet-4-6 ...
import { readFileSync, writeFileSync } from 'node:fs';
import { measureAnthropicReference } from '../dist/src/reference.js';

const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.error('Set ANTHROPIC_API_KEY to an official Anthropic API key.');
  process.exit(2);
}
const models = process.argv.slice(2);
if (models.length === 0) {
  console.error('Name at least one model.');
  process.exit(2);
}
const file = new URL('../data/token-reference.json', import.meta.url);
const ref = JSON.parse(readFileSync(file, 'utf8'));
const today = new Date().toISOString().slice(0, 10);
for (const model of models) {
  const m = await measureAnthropicReference(model, key);
  const row = { id: model, model, source: `api.anthropic.com count_tokens, ${today}`, base: m.base, deltas: m.deltas };
  ref.measured = ref.measured.filter((r) => r.model !== model).concat(row);
  console.log(`${model}: base ${m.base}, deltas ${JSON.stringify(m.deltas)}`);
}
ref.measured.sort((a, b) => a.model.localeCompare(b.model));
writeFileSync(file, `${JSON.stringify(ref, null, 2)}\n`);
