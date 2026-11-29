import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FAKE_CLAUDE, GENUINE_CLAUDE, MockServer } from './mock-server.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const base = { ...process.env };
    for (const k of ['RELAY_AUDIT_KEY', 'RELAY_AUDIT_BASE_URL', 'RELAY_AUDIT_MODEL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) delete base[k];
    execFile(process.execPath, [CLI, ...args], { env: { ...base, NO_COLOR: '1', RELAY_AUDIT_PRICES: 'none', ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException & { code?: number }).code as unknown as number) ?? 1 : 0;
      resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr });
    });
  });
}

test('--help and --version', async () => {
  const h = await run(['--help']);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /--base-url/);
  const v = await run(['--version']);
  assert.match(v.stdout, /^\d+\.\d+\.\d+/);
});

test('--list describes every check', async () => {
  const r = await run(['--list']);
  assert.equal(r.code, 0);
  for (const id of ['identity', 'tokenizer', 'protocol', 'thinking', 'logprobs', 'cache', 'tools', 'streaming', 'max-output', 'context', 'billing']) {
    assert.match(r.stdout, new RegExp(`^${id}`, 'm'));
  }
});

test('missing key is a usage error', async () => {
  const r = await run(['--base-url', 'https://api.example.com', '--model', 'gpt-4o']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /no API key/);
});

test('--dry-run prints the plan and sends nothing', async () => {
  const server = new MockServer(GENUINE_CLAUDE);
  const url = await server.start();
  try {
    const r = await run(['--base-url', url, '--model', 'claude-opus-5-5', '--dry-run', '--deep'], { RELAY_AUDIT_KEY: 'test-key' });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Plan/);
    assert.match(r.stdout, /deep/);
    assert.equal(server.requests.length, 0);
  } finally {
    await server.stop();
  }
});

test('deep checks without a terminal need --yes', async () => {
  const server = new MockServer(GENUINE_CLAUDE);
  const url = await server.start();
  try {
    const r = await run(['--base-url', url, '--model', 'claude-opus-5-5', '--only', 'context', '--context-tokens', '2000'], { RELAY_AUDIT_KEY: 'test-key' });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--yes/);
    assert.equal(server.requests.length, 0);
  } finally {
    await server.stop();
  }
});

test('a full run writes JSON and Markdown and exits 1 on a fake endpoint', async () => {
  const server = new MockServer(FAKE_CLAUDE);
  const url = await server.start();
  const dir = await mkdtemp(join(tmpdir(), 'relay-audit-cli-'));
  try {
    const json = join(dir, 'r.json');
    const md = join(dir, 'r.md');
    const r = await run(['--base-url', url, '--model', 'claude-opus-5-5', '--json', json, '--md', md, '--key-env', 'MY_KEY'], { MY_KEY: 'test-key' });
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stdout, /Likely NOT claude-opus-5-5/);
    const report = JSON.parse(await readFile(json, 'utf8'));
    assert.equal(report.target.model, 'claude-opus-5-5');
    assert.ok(Array.isArray(report.results));
    const text = await readFile(md, 'utf8');
    assert.match(text, /# relay-audit report/);
    assert.doesNotMatch(text + JSON.stringify(report) + r.stdout, /test-key/);
  } finally {
    await server.stop();
  }
});
