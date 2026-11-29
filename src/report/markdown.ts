import { checkById } from '../checks/index.js';
import type { Report } from '../index.js';
import { formatMoney } from '../prices.js';
import { MARK, safeUrl } from './style.js';

const WORD = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', info: 'INFO', skip: 'SKIP', error: 'ERROR' } as const;

function esc(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function n(v: number | null | undefined): string {
  return v === null || v === undefined ? '' : v.toLocaleString('en-US');
}

export function renderMarkdown(r: Report): string {
  const t = r.target;
  const out: string[] = [];
  out.push('# relay-audit report', '');
  out.push(`- Endpoint: \`${safeUrl(t.baseUrl)}\` (${t.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'} protocol, auth ${t.auth})`);
  out.push(`- Claimed model: \`${t.model}\`${t.modelName ? ` (${t.modelName})` : ''}`);
  out.push(`- Run: ${r.startedAt} · ${(r.durationMs / 1000).toFixed(1)}s · ${r.requests.length} requests · ${r.tool.name} ${r.tool.version}`);
  if (r.cost.expected !== null && r.cost.currency) out.push(`- Expected cost of this run at list prices: ${formatMoney(r.cost.expected, r.cost.currency)} (prices: ${r.cost.priceSource})`);
  if (r.aborted) out.push(`- Aborted: ${r.aborted}`);
  out.push('', '## Verdict', '', '| Topic | Result | Evidence |', '|---|---|---|');
  for (const v of r.verdicts) {
    out.push(`| ${v.label} | ${MARK[v.status]} ${esc(v.headline)} | ${esc(v.reasons.slice(0, 6).join('<br>'))} |`);
  }
  out.push('', '## Checks', '', '| Check | Result | Confidence | Finding |', '|---|---|---|---|');
  for (const c of r.results) {
    out.push(`| ${c.title} | ${MARK[c.status]} ${WORD[c.status]} | ${c.status === 'skip' ? '' : c.confidence} | ${esc(c.summary)} |`);
  }
  for (const c of r.results) {
    const def = checkById(c.id);
    out.push('', `### ${c.title}: ${WORD[c.status]}`, '');
    if (c.status !== 'skip') out.push(`${esc(c.summary)} (confidence: ${c.confidence})`, '');
    else out.push(`Skipped: ${esc(c.summary)}`, '');
    for (const d of c.details) out.push(`- ${d.replace(/\r?\n/g, ' ')}`);
    if (c.details.length) out.push('');
    if (def) {
      out.push(`**What it shows.** ${def.proves}`, '');
      out.push(`**Limits.** ${def.limits}`);
    }
  }
  out.push('', '## Requests', '', '| # | Check | Request | HTTP | ms | Input | Cache write | Cache read | Output | Cost |', '|---|---|---|---|---|---|---|---|---|---|');
  r.requests.forEach((q, i) => {
    const cost = q.cost !== null && r.cost.currency ? formatMoney(q.cost, r.cost.currency) : '';
    out.push(
      `| ${i + 1} | ${q.check} | ${esc(q.label)} | ${q.status || 'net'} | ${q.ms} | ${n(q.usage?.input)} | ${n(q.usage?.cacheWrite)} | ${n(q.usage?.cacheRead)} | ${n(q.usage?.output)} | ${cost} |`,
    );
  });
  out.push('');
  return out.join('\n');
}
