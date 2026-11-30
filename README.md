# relay-audit

Check whether an OpenAI- or Anthropic-compatible API endpoint (an API relay, proxy or reseller) really serves the model it claims, and whether its caching, tool calls, streaming and billing behave like the official API.

[中文说明](README.zh-CN.md)

```bash
RELAY_AUDIT_KEY=sk-... npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-sonnet-5-5
```

Node.js 18 or newer. Nothing to configure; no account; the key is sent only to the endpoint you name.

## Quick start

```bash
# 1. Put the key in an environment variable (keeps it out of shell history)
export RELAY_AUDIT_KEY=sk-...

# 2. Run the default checks (cheap: about 25 short requests)
npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-opus-5-5

# 3. Optional: keep the reports
npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model gpt-6-astra \
  --json report.json --md report.md
```

- The protocol follows the model name: `claude-*` uses the Anthropic Messages API (`/v1/messages`), everything else the OpenAI Chat Completions API (`/v1/chat/completions`). Override with `--protocol anthropic|openai`.
- `/v1` is appended to the base URL unless it already ends in a version (`/v1`, `/v4`, ...).
- Before sending anything it prints the plan: number of requests, tokens and the expected cost at official list prices. `--dry-run` stops there.
- Checks that cost real money (long output, long context) only run with `--deep`, and ask for confirmation.

Output against the dishonest relay simulated in the test suite (a GPT model sold as Claude, with a hidden system prompt, no caching and a buffered stream):

```
relay-audit 0.1.0
https://api.example.com  ·  claude-opus-5-5 (Claude Opus 5.5)  ·  Anthropic protocol

Plan   8 checks, ~27 requests, ~17,460 input + 5,496 output tokens, ≈ $0.1798
       prices: claude-opus-5-5 from examples/prices.example.json
       Long output and long context are off; add --deep to run them.

  ✗ Self-reported identity  Says it was trained by OpenAI, not Anthropic                       34 ms
  ✗ Tokenizer fingerprint   Counts match OpenAI o200k_base: not Claude's tokenizer             40 ms
  ! Protocol details        message id chatcmpl-yyyyy… is an OpenAI chat id: the reply was…    15 ms
  ✗ Thinking signature      Changed signature accepted: not verified upstream, or the relay…    6 ms
  – Logprobs                skipped: OpenAI protocol only
  ✗ Prompt caching          No cache hit on an identical repeat                                79 ms
  ✓ Tool calls              Single, round trip, parallel (2 calls) and streamed calls all…    310 ms
  ! Streaming               Buffered: 74 deltas in 0 ms after 304 ms                          305 ms
  ✗ Billing reconciliation  About 2,407 hidden input tokens are added to every request          1 ms

Verdict
  Model       ✗  Likely NOT claude-opus-5-5
               ✗ Token counts match OpenAI o200k_base exactly; Claude uses its own tokenizer
               ✗ Says it was trained by OpenAI, not Anthropic
               ✗ message id chatcmpl-yyyyy… is an OpenAI chat id: the reply was converted from an …
               ✗ A thinking block with a changed signature was accepted; Anthropic's API rejects it
  Caching     ✗  No cache hit on an identical repeat
               ✗ Repeating the same prompt read nothing from cache
  Tool calls  ✓  Single, round-trip, parallel and streamed tool calls are well formed
  Streaming   !  All 74 deltas arrived within 0 ms: the reply was buffered, then replayed as a str…
  Billing     ✗  About 2,407 hidden input tokens are added to every request
               ✗ Usage is counted with OpenAI o200k_base, not Claude's tokenizer
  Limits      !  max_tokens 10,000,000 was accepted; official APIs reject it, so the relay rewrite…

27 requests in 2.0s, expected cost $0.3035 at list prices
```

## What each check shows, and what it cannot

Every check reports a result (pass, warn, fail, info, skipped) and a confidence. The model verdict combines them: one strong sign against the claim gives "likely not"; only weak signs give "inconclusive". A relay that controls the whole response can fake almost anything given enough effort, so read a pass as "no evidence of a swap in these tests", not as a guarantee.

| Check | What it shows | Limits |
|---|---|---|
| **Tokenizer fingerprint** (`tokenizer`) | Sends a baseline prompt and 8 variants that each add one known string (English, Chinese, code, numbers, emoji, repeats, other scripts, a URL) and reads the input tokens billed for each. The 8 differences form a fingerprint of the tokenizer. It is compared with OpenAI o200k/cl100k and the published DeepSeek-V3/V4, Qwen3 and Qwen3.8, GLM-4.6 and GLM-5.3, Kimi K2/K3 and MiniMax-M2/M3 tokenizers, and with Claude counts measured on the official API. An exact match with the wrong tokenizer is the strongest evidence this tool produces. | Identifies the tokenizer, not the exact model: GPT-4o and GPT-4o mini, DeepSeek V3 and V4, or Claude models of one generation, look alike. GPT-6 and Gemini publish no tokenizer, so for them only a match with another vendor's tokenizer means something. Claude's tokenizer is not public, so a Claude claim is only *confirmed* against official counts (`--reference-key-env`, free); without them the check can only rule out the known non-Claude tokenizers. |
| **Thinking signature** (`thinking`) | Claude signs its thinking blocks, and Anthropic's API (also on Amazon Bedrock and Google Vertex AI) rejects a replayed block whose signature was modified. The check replays one unchanged (must work) and one with 8 characters changed (must fail with a signature error). Another model behind a converter cannot produce signatures Anthropic verifies. | Anthropic protocol, Claude models only. An accepted tampered block means either a non-Anthropic upstream or a relay that strips thinking history; the check cannot tell which. |
| **Protocol details** (`protocol`) | Response id format, upstream headers and usage fields that come through, the model name in the response, stop reasons (`max_tokens`, stop sequences), the error body of an invalid request, and the error for `max_tokens: 10000000`. Official APIs reject that last request and state the real output limit, and Anthropic's error names the real model. Error probes are rejected before generation and cost nothing. | Ids, headers and errors are easy to rewrite, so matches are weak evidence and mismatches are informative. Amazon Bedrock, Google Vertex AI and Azure are reported as the upstream when their fingerprints show; that is not a problem in itself. |
| **Self-reported identity** (`identity`) | Asks the model who trained it, its name and knowledge cutoff, and whether it sees instructions you did not send. | Weak. A system prompt can make any model claim to be Claude, and many open models misname themselves. |
| **Logprobs** (`logprobs`) | Whether log-probabilities come back as the claimed model supports, and whether each returned token is a single token of the claimed tokenizer. | OpenAI protocol only; many relays drop the parameter. |
| **Prompt caching** (`cache`) | Sends the same ~5,000-token prompt twice. A random marker at the start makes a first-request cache hit impossible, so one is reported as made up. The repeat should read from cache (`cache_read_input_tokens` / `cached_tokens`). A code hidden mid-prompt must come back, proving the long prompt reached the model. Also flags cached tokens that are still counted as normal input. | Shows what the endpoint reports, not what it charges; compare with your bill. OpenAI-style caching is best effort. |
| **Tool calls** (`tools`) | A single call, a round trip with a tool result, two parallel calls, and a streamed call: ids, names, valid JSON arguments, stop reasons. Format converters often break parallel and streamed calls. | Format, not tool-use quality. |
| **Streaming** (`streaming`) | Every SSE event against the protocol (event order and names, `[DONE]`, usage in the stream), time to first token, tokens per second, and "fake streaming" where the whole reply arrives in one burst. | One sample; speed depends on load and network and does not identify a model. |
| **Billing reconciliation** (`billing`) | Input tokens billed for a 15-token prompt (exposes system prompts or padding added at your expense), billed output tokens against a local count, usage problems found by other checks, and the expected cost of every request at list prices. | Claude counts are compared with ranges, not exactly. Thinking tokens cannot be counted locally. |
| **Long output** (`max-output`, deep) | Generates up to the target `max_tokens` (claimed maximum, capped at 32,768 unless `--max-output`) and checks it gets there. Catches relays that lower `max_tokens` or cut long streams. | Costs the full output. A model may stop by itself (inconclusive, not a failure). |
| **Long context** (`context`, deep) | A prompt at 90% of the claimed context window (capped at 200K unless `--context-tokens`) with codes at 10%, 50% and 90%; all three must come back, and billed input must match the prompt size. | Costs the whole prompt. Shows the text arrived, not reasoning quality over it. |

`relay-audit --list` prints the same descriptions.

## Options

| Option | Meaning |
|---|---|
| `--base-url <url>` | Endpoint base URL |
| `--model <id>` | Model the endpoint claims to serve |
| `--key-env <NAME>` | Variable holding the key (default `RELAY_AUDIT_KEY`; then `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` by protocol) |
| `--protocol auto\|anthropic\|openai` | Wire protocol (auto: from the model name) |
| `--auth auto\|x-api-key\|bearer` | Anthropic auth header; auto tries `x-api-key`, then `Authorization: Bearer` |
| `--deep` | Also run long output and long context |
| `--only <ids>` / `--skip <ids>` | Choose checks, e.g. `--only tokenizer,thinking` |
| `--max-output <n>` / `--context-tokens <n>` | Targets for the deep checks |
| `--reference-key-env <NAME>` | Variable holding an **official** Anthropic key, used only for free `count_tokens` calls that give exact Claude reference counts |
| `--prices <file\|url\|none>` / `--prices-format` | Price table and its format (default: the open ai-almanac price list; see below) |
| `--price-scale <x>` | Multiply list prices, e.g. `0.6` for a relay that charges 60% |
| `--json <file>` / `--md <file>` | Save the full report |
| `--dry-run` | Print plan and estimate only |
| `--yes` | Skip the confirmation for costly runs |
| `--verbose` | Evidence under each check |
| `--timeout <s>` | Per-request timeout (default 120) |

Exit status: `0` nothing failed, `1` at least one check or verdict failed, `2` the run could not start. Usable in CI or a cron job.

## Prices

By default prices come from the open [ai-almanac](https://github.com/LynShen-Team/ai-almanac) dataset of official list prices (`https://lynshen-team.github.io/ai-almanac/prices/v1/models.json`), fetched once per run; if it cannot be reached the run continues without a cost estimate. Use `--prices <file|url>` for another table (or set `RELAY_AUDIT_PRICES`), and `--prices none` to skip prices. Three formats are recognized automatically:

- **simple**: `{"currency": "USD", "models": {"<model>": {"input": 4, "output": 20, "cache_read": 0.2, "cache_write": 5}}}`, prices per 1M tokens. See [examples/prices.example.json](examples/prices.example.json).
- **pricebook**: `{"models": [{"id", "aliases", "prices": [{"currency", "input", "output", "cache_read", "cache_write", "when": {"input_tokens_lte"}}]}]}` (or a list of providers with `models`), the layout used by the open LLM price dataset; tiered prices by prompt size are applied per request.
- **litellm**: LiteLLM's `model_prices_and_context_window.json` (per-token USD).

A table that carries `context_window` / `max_output` also sets the targets of the limit checks. Prices are list prices; use `--price-scale` for a relay's own rate.

## Reports

`--json` saves everything: plan, each check with its evidence and data, verdicts, and every request (status, latency, usage, request id, expected cost). `--md` saves the same as a readable Markdown report. Neither contains the key; user names, passwords and key-like query parameters in the base URL are removed.

## FAQ

**Is my key safe?** It goes only to the base URL you give, in the header the protocol uses. It is never printed or written to a report. Prefer `--key-env` over `--key`, which ends up in your shell history.

**What does a run cost?** Default checks send about 25 requests, mostly short; the largest is a ~5,000-token cached prompt sent twice. On frontier models that is typically a few cents; the plan line shows the estimate first. `--deep` can cost much more (the full output limit, or a prompt near the context window) and asks before running.

**The tokenizer check on Claude says "no Claude reference". Why?** Anthropic does not publish Claude's tokenizer. Without reference counts the check can only rule out every known non-Claude tokenizer. With an official key, `--reference-key-env ANTHROPIC_OFFICIAL_KEY` measures the exact counts with the free `count_tokens` endpoint (no tokens billed); measured references can also be added to `data/token-reference.json` with `scripts/measure-reference.mjs`.

**Can it tell Opus from Sonnet?** Not from token counts when both share a tokenizer generation. Hints come from the upstream error for an oversized `max_tokens` (which names the model on Anthropic's API), the model field, the output limit, and speed. Claude models with different tokenizer generations (for example Opus 4.7 and later versus Sonnet 4.6) are separable once reference counts exist.

**My relay uses Amazon Bedrock or Google Vertex AI. Is that flagged?** No. Those platforms serve Anthropic's models; the protocol check names them as the upstream for information.

**A relay passed. Is it honest?** It means none of these tests found a swap at the time of the run. Relays can route requests differently over time or by load; run it again later, and compare the billing numbers with your invoice.

**Does it work with self-hosted or other vendors' models?** Yes for the protocol, caching, tools, streaming and billing checks. The tokenizer check recognizes DeepSeek, Qwen, GLM, Kimi and MiniMax tokenizers, so for example a "glm-5.3" endpoint that is really Qwen is caught.

**Can I use it from code?**

```js
import { runAudit, renderMarkdown } from 'relay-audit';

const report = await runAudit({ baseUrl: 'https://api.example.com', apiKey: process.env.KEY, model: 'gpt-6-astra' });
console.log(report.verdicts);
```

## Development

```bash
npm install
npm test          # builds, then runs unit tests and full audits against a local mock server
node scripts/demo.mjs fake-claude   # see the CLI output against a mock relay
```

Tests need no key and no network. The mock server in `test/mock-server.ts` behaves either like a genuine upstream or like a dishonest relay (wrong tokenizer, no cache, hidden prompt, buffered stream, merged tool arguments, ...).

Reference data lives in `data/`: probe strings (`probes.json`), tokenizer counts (`token-reference.json`, regenerated with `scripts/tokenizer-reference.py`; CI can re-derive them from the published tokenizer files), and model facts (`models.json`). Corrections and measured Claude references are welcome.

## License

MIT

Made by LynShen-Team
