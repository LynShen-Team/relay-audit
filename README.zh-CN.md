# relay-audit

检查一个 OpenAI 兼容或 Anthropic 兼容的 API 地址（中转站、代理、转售商）给的模型是不是它声称的那个，以及提示词缓存、工具调用、流式输出和计费是否和官方 API 一致。

[English](README.md)

```bash
RELAY_AUDIT_KEY=sk-... npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-sonnet-5-5
```

需要 Node.js 18 或更新版本。不用配置，不用注册；key 只发给你指定的地址。

## 快速上手

```bash
# 1. 把 key 放进环境变量（不会留在命令历史里）
export RELAY_AUDIT_KEY=sk-...

# 2. 跑默认检查（便宜：大约 25 个短请求）
npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model claude-opus-5-5

# 3. 可选：保存报告
npx github:LynShen-Team/relay-audit --base-url https://api.example.com --model gpt-6-astra \
  --json report.json --md report.md
```

- 协议按模型名判断：`claude-*` 走 Anthropic Messages API（`/v1/messages`），其他走 OpenAI Chat Completions（`/v1/chat/completions`）。可以用 `--protocol anthropic|openai` 指定。
- base URL 结尾没有版本号（`/v1`、`/v4` 等）时会自动补 `/v1`。
- 发出任何请求之前，先打印计划：请求数、token 数，以及按官方标价算的预计花费。`--dry-run` 只打印计划。
- 要花钱的检查（长输出、长上下文）只在加 `--deep` 时运行，而且会先问你。

下面是对测试里模拟的「不老实中转」跑出来的结果（拿 GPT 冒充 Claude，偷偷加了系统提示词，没有缓存，流式是假的）：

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

## 每项检查证明了什么，不能证明什么

每项检查给出结果（通过、警告、不通过、信息、跳过）和可信度。模型结论把它们合起来：只要有一条强证据和声称不符，就判「很可能不是」；只有弱证据时判「无法确定」。能完全控制响应的中转，只要肯花功夫几乎什么都能伪造，所以「通过」的意思是「这些测试里没发现掉包」，不是保证。

| 检查 | 证明什么 | 局限 |
|---|---|---|
| **分词指纹**（`tokenizer`） | 发一个基准提示词，再发 8 个各多加一段已知文字的版本（英文、中文、代码、数字、表情、重复字符、其他文字、网址），读出每次计费的输入 token 数。这 8 个差值就是分词器的指纹，拿去和 OpenAI o200k/cl100k、公开的 DeepSeek-V3/V4、Qwen3 和 Qwen3.8、GLM-4.6 和 GLM-5.3、Kimi K2/K3、MiniMax-M2/M3 分词器，以及在官方 API 上实测的 Claude 计数比对。和另一个分词器完全吻合，是本工具能给出的最强证据。 | 只能认出分词器，认不出具体型号：GPT-4o 和 GPT-4o mini、DeepSeek V3 和 V4、同一代的 Claude 模型看起来一样。GPT-6 和 Gemini 没有公开分词器，对它们只有「和别家分词器吻合」才说明问题。Claude 的分词器没有公开，所以只有拿到官方计数时才能「确认」是 Claude（`--reference-key-env`，免费）；没有的话只能排除所有已知的非 Claude 分词器。 |
| **思考签名**（`thinking`） | Claude 给每个思考块签名，Anthropic 的 API（Amazon Bedrock、Google Vertex AI 上也一样）会拒绝签名被改过的回放。检查先原样回放一次（应当成功），再改掉签名里 8 个字符回放一次（应当报签名错误）。格式转换器后面换成别的模型，造不出 Anthropic 认可的签名。 | 只适用于 Anthropic 协议的 Claude 模型。改过的签名被接受，说明上游不是 Anthropic，或者中转把历史里的思考块删掉了；本检查分不清是哪一种。 |
| **协议细节**（`protocol`） | 响应 id 的格式、透传的上游响应头和 usage 字段、响应里的模型名、停止原因（`max_tokens`、停止序列）、非法请求的错误体，以及 `max_tokens: 10000000` 的报错。官方 API 会拒绝这个请求并说出真实的输出上限，Anthropic 的报错还会写出真实的模型名。这些错误请求在生成之前就被拒绝，不花钱。 | id、响应头、报错都容易改写，所以「一致」只是弱证据，「不一致」才有说服力。识别出上游是 Amazon Bedrock、Google Vertex AI 或 Azure 时会写出来，这本身不是问题。 |
| **自报身份**（`identity`） | 问模型是谁训练的、叫什么、知识截止时间，以及它有没有看到你没发过的指令。 | 弱证据。系统提示词能让任何模型自称 Claude，很多开源模型也会认错自己。 |
| **Logprobs**（`logprobs`） | 是否返回 logprobs 应该和声称的模型一致；返回的每个 token 应该是声称模型分词器里的单个 token。 | 只适用于 OpenAI 协议；很多中转会丢掉这个参数。 |
| **提示词缓存**（`cache`） | 同一个约 5000 token 的提示词发两次。开头有随机标记，第一次不可能命中缓存，命中就说明数字是编的。第二次应该读到缓存（`cache_read_input_tokens` / `cached_tokens`）。藏在中间的编码必须被答出来，说明长提示词真的送到了模型。还会发现「缓存的 token 仍按普通输入计费」。 | 只能看到接口报告的数字，看不到实际扣费，需要和账单对照。OpenAI 式的缓存是尽力而为。 |
| **工具调用**（`tools`） | 单个调用、带工具结果的往返、一次两个并行调用、流式调用：检查 id、名称、参数是不是合法 JSON、停止原因。格式转换常把并行和流式调用弄坏。 | 只看格式，不看工具使用的好坏。 |
| **流式输出**（`streaming`） | 每个 SSE 事件是否符合协议（顺序和名称、`[DONE]`、流里的 usage），首 token 时间、每秒 token 数，以及「假流式」：整段回复一次性涌出来。 | 只有一个样本；速度受负载和网络影响，不能用来认模型。 |
| **计费核对**（`billing`） | 一个 15 token 的提示词被计了多少输入 token（能看出中转偷偷加的系统提示词或填充，这些都算你的钱），计费的输出 token 和本地计数比，汇总其他检查发现的用量问题，并按标价算出每个请求的预期花费。 | Claude 只能按范围比，不能精确比。思考 token 本地数不了。 |
| **长输出**（`max-output`，deep） | 按目标 `max_tokens` 生成（声称的最大输出，默认最多 32768，可用 `--max-output` 改），检查能不能真的到达。能抓到偷偷调低 `max_tokens` 或截断长流的中转。 | 要付完整输出的钱。模型也可能自己停下（结论为「无法确定」，不算失败）。 |
| **长上下文**（`context`，deep） | 发一个占声称上下文窗口 90% 的提示词（默认最多 20 万，可用 `--context-tokens` 改），在 10%、50%、90% 处各藏一个编码，三个都要答出来，计费的输入也要和提示词大小一致。 | 要付整个提示词的钱。只能证明文字送到了，不能证明模型在长文里推理得好。 |

`relay-audit --list` 会打印同样的说明。

## 参数

| 参数 | 含义 |
|---|---|
| `--base-url <url>` | 接口地址 |
| `--model <id>` | 声称提供的模型 |
| `--key-env <NAME>` | 存 key 的环境变量（默认 `RELAY_AUDIT_KEY`，其次按协议用 `ANTHROPIC_API_KEY` 或 `OPENAI_API_KEY`） |
| `--protocol auto\|anthropic\|openai` | 协议（auto：按模型名） |
| `--auth auto\|x-api-key\|bearer` | Anthropic 的鉴权头；auto 先试 `x-api-key`，再试 `Authorization: Bearer` |
| `--deep` | 同时跑长输出和长上下文 |
| `--only <ids>` / `--skip <ids>` | 选择检查项，例如 `--only tokenizer,thinking` |
| `--max-output <n>` / `--context-tokens <n>` | deep 检查的目标 |
| `--reference-key-env <NAME>` | 存 Anthropic **官方** key 的环境变量，只用来调免费的 `count_tokens` 拿 Claude 的标准计数 |
| `--prices <file\|url\|none>` / `--prices-format` | 单价表和格式（默认用开源 llm-pricebook 价格表，见下文） |
| `--price-scale <x>` | 标价乘以一个系数，例如中转按六折收费就填 `0.6` |
| `--json <file>` / `--md <file>` | 保存完整报告 |
| `--dry-run` | 只打印计划和估价 |
| `--yes` | 费用较高时不再询问 |
| `--verbose` | 在每项检查下面列出证据 |
| `--timeout <s>` | 单个请求的超时（默认 120 秒） |

退出码：`0` 没有不通过项，`1` 至少一项检查或结论不通过，`2` 没能开始运行。可以放进 CI 或定时任务。

## 单价

默认单价来自开源的 [llm-pricebook](https://github.com/LynShen-Team/llm-pricebook) 官方标价数据集（`https://lynshen-team.github.io/llm-pricebook/v1/models.json`），每次运行取一次；取不到时照常运行，只是没有费用估算。要用别的单价表，传 `--prices <文件或网址>`（或设置 `RELAY_AUDIT_PRICES`）；`--prices none` 不用单价。自动识别三种格式：

- **simple**：`{"currency": "USD", "models": {"<模型>": {"input": 4, "output": 20, "cache_read": 0.2, "cache_write": 5}}}`，单位是每百万 token。示例见 [examples/prices.example.json](examples/prices.example.json)。
- **pricebook**：`{"models": [{"id", "aliases", "prices": [{"currency", "input", "output", "cache_read", "cache_write", "when": {"input_tokens_lte"}}]}]}`（或按厂商分组、每组带 `models` 的列表），即开源大模型价格数据集的结构；按提示词长度分档的价格会逐个请求套用。
- **litellm**：LiteLLM 的 `model_prices_and_context_window.json`（按 token 计的美元价）。

表里带 `context_window` / `max_output` 时，也会作为上限检查的目标。单价是标价；中转自己的价格用 `--price-scale` 换算。

## 报告

`--json` 保存全部内容：计划、每项检查的证据和数据、结论，以及每个请求（状态、延迟、用量、请求 id、预期花费）。`--md` 保存同样内容的 Markdown 版。两者都不含 key；base URL 里的用户名、密码和像 key 的查询参数会被去掉。

## 常见问题

**key 安全吗？** 只会按协议规定的请求头发给你给的 base URL，不会打印，也不会写进报告。请用 `--key-env`，`--key` 会留在命令历史里。

**跑一次花多少钱？** 默认检查约 25 个请求，大多很短，最大的是一个约 5000 token 的缓存提示词发两次。顶级模型上一般是几美分，计划行会先显示估价。`--deep` 可能贵得多（完整输出上限，或接近上下文窗口的提示词），运行前会询问。

**Claude 的分词检查说「no Claude reference」，为什么？** Anthropic 没有公开 Claude 的分词器。没有标准计数时，只能排除所有已知的非 Claude 分词器。有官方 key 的话，`--reference-key-env ANTHROPIC_OFFICIAL_KEY` 会用免费的 `count_tokens` 接口实测精确计数（不消耗 token）；实测结果也可以用 `scripts/measure-reference.mjs` 加进 `data/token-reference.json`。

**能分出 Opus 和 Sonnet 吗？** 两者分词器同代时，靠 token 计数分不出。线索来自超大 `max_tokens` 的上游报错（Anthropic 的报错会写出模型名）、响应里的模型字段、输出上限和速度。分词器不同代的 Claude 模型（例如 Opus 4.7 及以后和 Sonnet 4.6），有了标准计数就能分开。

**我的中转用的是 Amazon Bedrock 或 Google Vertex AI，会被判有问题吗？** 不会。这些平台提供的就是 Anthropic 的模型，协议检查只是把它们标为上游。

**中转通过了，就说明它老实吗？** 只说明运行那一刻，这些测试没有发现掉包。中转可能按时间或负载换线路；隔一段时间再跑，并把计费数字和账单对一对。

**自部署或其他厂商的模型能测吗？** 协议、缓存、工具、流式和计费检查都能用。分词检查认得 DeepSeek、Qwen、GLM、Kimi 和 MiniMax 的分词器，比如号称「glm-5.3」其实是 Qwen 的接口会被抓出来。

**能在代码里调用吗？**

```js
import { runAudit, renderMarkdown } from 'relay-audit';

const report = await runAudit({ baseUrl: 'https://api.example.com', apiKey: process.env.KEY, model: 'gpt-6-astra' });
console.log(report.verdicts);
```

## 开发

```bash
npm install
npm test          # 先编译，再跑单元测试和针对本地模拟服务器的完整检查
node scripts/demo.mjs fake-claude   # 看看对着模拟中转时命令行的输出
```

测试不需要 key，也不需要联网。`test/mock-server.ts` 里的模拟服务器可以扮演老实的上游，也可以扮演不老实的中转（分词器不对、没有缓存、偷加提示词、假流式、并行工具参数被拼在一起等）。

参考数据在 `data/`：探针文字（`probes.json`）、分词计数（`token-reference.json`，用 `scripts/tokenizer-reference.py` 生成，CI 可以从公开的分词器文件重新算一遍）、模型资料（`models.json`）。欢迎提交更正和实测的 Claude 标准计数。

## 许可证

MIT

Made by LynShen-Team
