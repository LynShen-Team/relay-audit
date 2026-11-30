#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ALL_CHECKS } from './checks/index.js';
import { lookupModel } from './data.js';
import { AuditError, AuditOptions, detectProtocol, PlanSummary, Report, runAudit, VERSION } from './index.js';
import { PriceFormat } from './prices.js';
import { renderMarkdown } from './report/markdown.js';
import { safeUrl, Style } from './report/style.js';
import { detailLines, footer, header, planText, resultLine, verdictText } from './report/terminal.js';

const HELP = `relay-audit ${VERSION}
Check whether an OpenAI- or Anthropic-compatible endpoint serves the model it claims.

Usage
  relay-audit --base-url <url> --model <id> [options]

  The key is read from RELAY_AUDIT_KEY, or the variable named by --key-env.
  Example:
    RELAY_AUDIT_KEY=sk-... npx relay-audit --base-url https://api.example.com --model claude-sonnet-5-5

Target
  --base-url <url>        Endpoint base URL; /v1 is added unless the URL ends in a version
  --model <id>            Model name the endpoint claims to serve
  --key-env <NAME>        Environment variable that holds the API key (default RELAY_AUDIT_KEY)
  --key <key>             API key as an argument (ends up in shell history; prefer --key-env)
  --protocol <p>          auto | anthropic | openai   (auto: claude-* uses anthropic)
  --auth <mode>           auto | x-api-key | bearer   (Anthropic protocol header; auto tries both)

Checks
  --deep                  Also run the costly checks: long output and long context
  --only <ids>            Run only these checks, comma-separated (see --list)
  --skip <ids>            Skip these checks
  --max-output <n>        Token target for the long-output check
  --context-tokens <n>    Token target for the long-context check
  --reference-key-env <NAME>
                          Variable holding an official Anthropic key; used only for free
                          count_tokens calls that give exact Claude reference counts
  --list                  List the checks and what each one shows

Cost
  --prices <file|url>     Price table (JSON: simple, pricebook or litellm format);
                          default: the open ai-almanac price list; "none" to skip
  --prices-format <f>     auto | simple | pricebook | litellm
  --price-scale <x>       Multiply list prices, e.g. 0.6 for a relay that charges 60%
  --dry-run               Print the plan and estimated cost, send nothing
  --yes                   Do not ask for confirmation

Output
  --json <file>           Save the full report as JSON
  --md <file>             Save the report as Markdown
  --verbose               Show the evidence under each check
  --no-color              Plain output
  --timeout <seconds>     Per-request timeout (default 120)
  -h, --help              This help
  -v, --version           Version

Exit status: 0 no check failed, 1 at least one failed, 2 the run could not start.
`;

function fail(msg: string): never {
  process.stderr.write(`relay-audit: ${msg}\n`);
  process.exit(2);
}

function intOpt(v: string | undefined, name: string): number | null {
  if (v === undefined) return null;
  const n = Number(v.replace(/[_,]/g, '').replace(/k$/i, '000'));
  if (!Number.isInteger(n) || n <= 0) fail(`${name} must be a positive integer`);
  return n;
}

function list(v: string | undefined): string[] | undefined {
  return v === undefined ? undefined : v.split(',').map((x) => x.trim()).filter(Boolean);
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const a = (await rl.question(question)).trim().toLowerCase();
    return a === 'y' || a === 'yes';
  } finally {
    rl.close();
  }
}

function listChecks(): void {
  for (const c of ALL_CHECKS) {
    process.stdout.write(`${c.id}${c.deep ? ' (deep)' : ''}: ${c.title}\n  ${c.proves}\n  Limits: ${c.limits}\n\n`);
  }
}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: false,
      options: {
        'base-url': { type: 'string' },
        model: { type: 'string' },
        key: { type: 'string' },
        'key-env': { type: 'string' },
        protocol: { type: 'string' },
        auth: { type: 'string' },
        deep: { type: 'boolean' },
        only: { type: 'string' },
        skip: { type: 'string' },
        'max-output': { type: 'string' },
        'context-tokens': { type: 'string' },
        'reference-key-env': { type: 'string' },
        'reference-base-url': { type: 'string' },
        list: { type: 'boolean' },
        prices: { type: 'string' },
        'prices-format': { type: 'string' },
        'price-scale': { type: 'string' },
        'dry-run': { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        json: { type: 'string' },
        md: { type: 'string' },
        verbose: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        timeout: { type: 'string' },
        'anthropic-version': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    fail(`${(e as Error).message}\nRun relay-audit --help for usage.`);
  }
  const a = parsed.values;
  if (a.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (a.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (a.list) {
    listChecks();
    return 0;
  }
  const baseUrl = a['base-url'] ?? process.env.RELAY_AUDIT_BASE_URL;
  const model = a.model ?? process.env.RELAY_AUDIT_MODEL;
  if (!baseUrl || !model) fail('--base-url and --model are required. Run relay-audit --help for usage.');
  try {
    new URL(baseUrl);
  } catch {
    fail(`--base-url "${baseUrl}" is not a URL`);
  }
  const protocolArg = (a.protocol ?? 'auto') as AuditOptions['protocol'];
  if (!['auto', 'anthropic', 'openai'].includes(protocolArg as string)) fail('--protocol must be auto, anthropic or openai');
  const protocol = protocolArg === 'auto' ? detectProtocol(model, baseUrl) : protocolArg!;
  const keyEnv = a['key-env'];
  let apiKey = a.key ?? (keyEnv ? process.env[keyEnv] : undefined) ?? process.env.RELAY_AUDIT_KEY;
  if (!apiKey && !keyEnv) apiKey = protocol === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY;
  if (!apiKey && !a['dry-run']) {
    fail(keyEnv ? `environment variable ${keyEnv} is empty` : 'no API key: set RELAY_AUDIT_KEY (or pass --key-env NAME)');
  }
  const auth = (a.auth ?? 'auto') as AuditOptions['auth'];
  if (!['auto', 'x-api-key', 'bearer'].includes(auth as string)) fail('--auth must be auto, x-api-key or bearer');
  const pricesFormat = (a['prices-format'] ?? 'auto') as PriceFormat;
  if (!['auto', 'simple', 'pricebook', 'litellm'].includes(pricesFormat)) fail('--prices-format must be auto, simple, pricebook or litellm');
  const priceScale = a['price-scale'] === undefined ? 1 : Number(a['price-scale']);
  if (!Number.isFinite(priceScale) || priceScale <= 0) fail('--price-scale must be a positive number');
  const refEnv = a['reference-key-env'];
  const referenceKey = refEnv ? process.env[refEnv] : undefined;
  if (refEnv && !referenceKey) fail(`environment variable ${refEnv} is empty`);
  const timeoutS = intOpt(a.timeout, '--timeout') ?? 120;

  const tty = process.stdout.isTTY === true;
  const style: Style = { color: tty && !a['no-color'] && !process.env.NO_COLOR };
  const cols = Math.min(process.stdout.columns || 100, 120);
  const out = (s: string) => process.stdout.write(`${s}\n`);
  let pending = false;

  const opts: AuditOptions = {
    baseUrl,
    apiKey: apiKey ?? 'dry-run',
    model,
    protocol,
    auth,
    deep: a.deep === true,
    only: list(a.only),
    skip: list(a.skip),
    prices: ((p) => (p === undefined ? undefined : p === 'none' ? null : p))(a.prices ?? process.env.RELAY_AUDIT_PRICES),
    pricesFormat,
    priceScale,
    contextTokens: intOpt(a['context-tokens'], '--context-tokens'),
    maxOutputTokens: intOpt(a['max-output'], '--max-output'),
    referenceKey: referenceKey ?? null,
    referenceBaseUrl: a['reference-base-url'],
    timeoutMs: timeoutS * 1000,
    anthropicVersion: a['anthropic-version'],
    confirm: async (plan: PlanSummary) => {
      out(header(style, { tool: { name: 'relay-audit', version: VERSION }, target: { baseUrl: safeUrl(baseUrl), protocol, model, modelName: lookupModel(model).name, vendor: null, auth: '' } }));
      out('');
      out(planText(style, plan));
      out('');
      if (a['dry-run']) return false;
      const deep = plan.checks.some((c) => c.deep);
      const costly = plan.cost !== null && plan.currency === 'USD' && plan.cost > 0.5;
      if ((deep || costly) && !a.yes) {
        if (!process.stdin.isTTY) {
          process.stderr.write('relay-audit: this run includes costly checks; add --yes to run without a prompt\n');
          return false;
        }
        return ask('Run these checks? [y/N] ');
      }
      return true;
    },
    onProgress: (e) => {
      if (e.type === 'start') {
        if (tty) {
          process.stdout.write(`  ⋯ ${e.check.title}`);
          pending = true;
        }
        return;
      }
      const res =
        e.type === 'done'
          ? e.result
          : { id: e.check.id, title: e.check.title, status: 'skip' as const, confidence: 'low' as const, summary: e.reason, details: [], signals: [], data: {}, durationMs: 0 };
      if (pending) process.stdout.write('\r\u001b[2K');
      pending = false;
      out(resultLine(style, res, cols));
      if (a.verbose && res.details.length) out(detailLines(style, res, cols));
    },
  };

  let report: Report;
  try {
    report = await runAudit(opts);
  } catch (e) {
    if (pending) process.stdout.write('\n');
    if (e instanceof AuditError) fail(e.message);
    fail(`${(e as Error).message}`);
  }
  if (report.aborted) {
    out(a['dry-run'] ? 'Dry run: nothing was sent.' : `Stopped: ${report.aborted}.`);
    return a['dry-run'] ? 0 : 2;
  }
  out('');
  out(verdictText(style, report, cols));
  out('');
  out(footer(style, report));
  const saved: string[] = [];
  if (a.json) {
    await writeFile(a.json, `${JSON.stringify({ ...report, target: { ...report.target, baseUrl: safeUrl(report.target.baseUrl) } }, null, 2)}\n`);
    saved.push(a.json);
  }
  if (a.md) {
    await writeFile(a.md, renderMarkdown(report));
    saved.push(a.md);
  }
  if (saved.length) out(`Saved ${saved.join(', ')}`);
  const anyFail = report.results.some((r) => r.status === 'fail') || report.verdicts.some((v) => v.status === 'fail');
  return anyFail ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => fail((e as Error).stack ?? String(e)),
);
