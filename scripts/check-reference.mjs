// Compare freshly computed tokenizer counts (output of tokenizer-reference.py) with data/token-reference.json.
// Usage: node scripts/check-reference.mjs fresh.json [--write]
import { readFileSync, writeFileSync } from 'node:fs';

const [freshPath, flag] = process.argv.slice(2);
const fresh = JSON.parse(readFileSync(freshPath, 'utf8'));
const file = new URL('../data/token-reference.json', import.meta.url);
const current = JSON.parse(readFileSync(file, 'utf8'));
let diffs = 0;
for (const t of fresh.tokenizers) {
  const cur = current.tokenizers.find((x) => x.id === t.id);
  const same = cur && cur.base === t.base && JSON.stringify(cur.deltas) === JSON.stringify(t.deltas);
  if (!same) {
    diffs++;
    console.log(`${t.id}: ${cur ? `${cur.base} ${JSON.stringify(cur.deltas)}` : 'missing'} -> ${t.base} ${JSON.stringify(t.deltas)}`);
  }
}
if (flag === '--write') {
  current.probes_version = fresh.probes_version;
  current.tokenizers = fresh.tokenizers;
  writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
  console.log('data/token-reference.json updated');
} else if (diffs > 0) {
  console.log(`${diffs} tokenizer(s) differ from data/token-reference.json`);
  process.exit(1);
} else console.log('All tokenizer counts match data/token-reference.json');
