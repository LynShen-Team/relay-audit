// Show the CLI output against the bundled mock endpoint (no key or network needed).
// Usage: npm run build && node scripts/demo.mjs [genuine-claude|fake-claude|genuine-gpt|deepseek-as-gpt] [extra CLI args]
import { spawn } from 'node:child_process';
import { MockServer, GENUINE_CLAUDE, FAKE_CLAUDE, GENUINE_GPT, DEEPSEEK_AS_GPT } from '../dist/test/mock-server.js';

const profiles = {
  'genuine-claude': [GENUINE_CLAUDE, 'claude-opus-5-5'],
  'fake-claude': [FAKE_CLAUDE, 'claude-opus-5-5'],
  'genuine-gpt': [GENUINE_GPT, 'gpt-4o'],
  'deepseek-as-gpt': [DEEPSEEK_AS_GPT, 'gpt-4o'],
};
const [name = 'fake-claude', ...extra] = process.argv.slice(2);
const [profile, model] = profiles[name] ?? profiles['fake-claude'];
const server = new MockServer(profile);
const url = await server.start();
const child = spawn(process.execPath, ['dist/src/cli.js', '--base-url', url, '--model', model, ...extra], {
  stdio: 'inherit',
  env: { ...process.env, RELAY_AUDIT_KEY: 'test-key' },
});
child.on('exit', async (code) => {
  await server.stop();
  process.exit(code ?? 1);
});
