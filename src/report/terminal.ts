import type { PlanSummary, Report } from '../index.js';
import { formatMoney } from '../prices.js';
import { CheckResult } from '../types.js';
import { clip, mark, pad, paint, seconds, Style, width, safeUrl } from './style.js';

const TITLE_W = 24;

export function header(s: Style, r: Pick<Report, 'target' | 'tool'>): string {
  const t = r.target;
  const model = t.modelName && t.modelName !== t.model ? `${t.model} (${t.modelName})` : t.model;
  const proto = t.protocol === 'anthropic' ? 'Anthropic protocol' : 'OpenAI protocol';
  return [paint(s, 'bold', `${r.tool.name} ${r.tool.version}`), `${safeUrl(t.baseUrl)}  ·  ${model}  ·  ${proto}`].join('\n');
}

export function planText(s: Style, p: PlanSummary): string {
  const lines: string[] = [];
  const money = p.cost !== null && p.currency ? `≈ ${formatMoney(p.cost, p.currency)}` : p.priceSource ? 'cost unknown (model not in price list)' : 'cost unknown (no prices)';
  lines.push(
    `${paint(s, 'bold', 'Plan')}   ${p.checks.length} checks, ~${p.requests} requests, ~${p.inputTokens.toLocaleString('en-US')} input + ${p.outputTokens.toLocaleString('en-US')} output tokens, ${money}`,
  );
  if (p.priceSource) lines.push(`       prices: ${p.priceModel ? `${p.priceModel} from ` : 'no entry for this model in '}${p.priceSource}`);
  if (p.priceNote) lines.push(`       ${p.priceNote}`);
  for (const c of p.checks.filter((x) => x.deep)) {
    lines.push(`       ${paint(s, 'yellow', 'deep')}: ${c.title} (~${c.plan.inputTokens.toLocaleString('en-US')} in / ${c.plan.outputTokens.toLocaleString('en-US')} out)`);
  }
  if (p.deepOff) lines.push(paint(s, 'dim', '       Long output and long context are off; add --deep to run them.'));
  return lines.join('\n');
}

export function resultLine(s: Style, r: CheckResult, cols: number): string {
  const dur = r.status === 'skip' ? '' : seconds(r.durationMs);
  const room = Math.max(20, cols - TITLE_W - 6 - dur.length - 2);
  const summary = r.status === 'skip' ? paint(s, 'dim', clip(`skipped: ${r.summary}`, room)) : clip(r.summary, room);
  const left = `  ${mark(s, r.status)} ${pad(r.title, TITLE_W)}${summary}`;
  const gap = Math.max(2, cols - width(left) - dur.length);
  return `${left}${' '.repeat(gap)}${paint(s, 'dim', dur)}`;
}

export function detailLines(s: Style, r: CheckResult, cols: number): string {
  return r.details.map((d) => paint(s, 'dim', `      ${clip(d, cols - 6)}`)).join('\n');
}

export function verdictText(s: Style, r: Report, cols: number): string {
  const lines = [paint(s, 'bold', 'Verdict')];
  for (const v of r.verdicts) {
    lines.push(`  ${pad(v.label, 12)}${mark(s, v.status)}  ${clip(v.status === 'fail' ? paint(s, 'bold', v.headline) : v.headline, cols - 18)}`);
    if (v.topic === 'model' || v.status === 'fail' || v.status === 'warn') {
      const shown = v.topic === 'model' ? v.reasons.slice(0, 5) : v.reasons.filter((x) => x.startsWith('✗')).slice(0, 3);
      for (const reason of shown) {
        if (v.topic !== 'model' && reason.slice(2) === v.headline) continue;
        const sym = reason.startsWith('✗') ? paint(s, 'red', '✗') : paint(s, 'green', '✓');
        lines.push(`               ${sym} ${clip(reason.slice(2), cols - 18)}`);
      }
    }
  }
  return lines.join('\n');
}

export function footer(s: Style, r: Report): string {
  const n = r.requests.length;
  const cost = r.cost.expected !== null && r.cost.currency ? `, expected cost ${formatMoney(r.cost.expected, r.cost.currency)} at list prices` : '';
  return paint(s, 'dim', `${n} requests in ${seconds(r.durationMs)}${cost}`);
}

/** Whole report as terminal text (used for non-interactive output and tests). */
export function renderTerminal(r: Report, opts: { color?: boolean; columns?: number; verbose?: boolean } = {}): string {
  const s: Style = { color: opts.color ?? false };
  const cols = opts.columns ?? 100;
  const out = [header(s, r), '', planText(s, r.plan), ''];
  for (const res of r.results) {
    out.push(resultLine(s, res, cols));
    if (opts.verbose && res.details.length) out.push(detailLines(s, res, cols));
  }
  out.push('', verdictText(s, r, cols), '', footer(s, r));
  return out.join('\n');
}
