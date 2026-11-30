export type Lang = 'en' | 'zh';

export const T = {
  en: {
    nav: { how: 'How it works', checks: 'Checks', run: 'Run it', github: 'GitHub' },
    eyebrow: 'Open-source audit for API relays',
    h1: 'Is it really Claude?',
    lead: 'relay-audit sends about 25 probes to any OpenAI- or Anthropic-compatible endpoint and reads the evidence a swapped model cannot hide: the token counts, the signed thinking, the bill.',
    copy: 'Copy',
    copied: 'Copied',
    source: 'View on GitHub',
    facts: ['Node 18+', 'MIT', 'about 25 requests', 'a few cents a run'],
    scan: {
      claims: 'claims',
      probing: 'Billing 8 known strings',
      comparing: 'Matching 9 known tokenizers',
      verdict: 'Likely NOT Claude',
      match: 'OpenAI o200k · 8 of 8 exact',
    },
    fp: {
      kicker: '01 · Tokenizer fingerprint',
      title: 'Every tokenizer leaves a fingerprint.',
      body: 'Eight short strings in eight scripts. A tokenizer splits each one its own way, so the input tokens billed for them form a shape. A swapped model brings its own shape.',
      endpoint: 'The endpoint',
      against: 'against',
      exact: 'exact',
      found: 'Match: this endpoint counts tokens like',
    },
    sig: {
      kicker: '02 · Thinking signature',
      title: 'Change 8 characters. Watch who notices.',
      body: 'Claude signs every thinking block. Replay one with a few bytes changed: Anthropic, Bedrock and Vertex refuse it. A converter in front of another model lets it through.',
      block: 'thinking block',
      genuine: "Anthropic's API",
      fake: 'Converter relay',
      rejected: '400 · Invalid signature',
      accepted: '200 OK · accepted',
      gTag: 'genuine',
      fTag: 'not verified',
    },
    bill: {
      kicker: '03 · Billing',
      title: 'A 15-token prompt. Billed as',
      unit: 'tokens',
      yours: 'your prompt',
      hidden: 'added by the relay, on every request',
      quoteLabel: 'Asked what it was told before your message, the model said:',
      quote: 'You are a Claude agent, built on Anthropic’s Claude Agent…',
      note: 'Found on a real relay during testing. relay-audit also prices every request at official list prices.',
    },
    stream: {
      kicker: '04 · Streaming',
      title: 'Real streaming, or a replay?',
      body: 'A real stream arrives token by token. A buffered one waits for the whole answer, then dumps it at once. relay-audit times every event.',
      real: 'Real stream',
      fake: 'Buffered',
      ttft: 'first token',
    },
    checks: {
      kicker: '05 · Everything it checks',
      title: 'Eleven checks. Each with a confidence.',
      items: [
        ['Tokenizer fingerprint', 'Exact token deltas against 9 known tokenizers, DeepSeek-V4 and GLM-5.3 included.', 'strong'],
        ['Thinking signature', 'A changed signature must be refused upstream.', 'strong'],
        ['Upstream errors', 'An impossible max_tokens reveals the real limit and model.', 'strong'],
        ['Prompt caching', 'Fresh 5k-token prompt twice: the repeat must read cache.', 'format'],
        ['Tool calls', 'Single, round trip, parallel and streamed.', 'format'],
        ['Streaming', 'Event order, time to first token, buffered bursts.', 'format'],
        ['Billing', 'Hidden prompts, inflated output, unasked cache writes.', 'billing'],
        ['Logprobs', 'Tokens must belong to the claimed tokenizer.', 'format'],
        ['Self-reported identity', 'Who trained you. Weak alone, useful beside the rest.', 'weak'],
        ['Long output', 'Runs to the claimed max_tokens. Opt in with ‑‑deep.', 'deep'],
        ['Long context', 'Codes hidden at 10, 50 and 90% of the window.', 'deep'],
      ] as [string, string, string][],
    },
    run: {
      kicker: '06 · Run it',
      title: 'One line. The key goes only where you point it.',
      body: 'The plan and the expected cost print before anything is sent. Costly checks wait for --deep. Reports save as JSON or Markdown.',
    },
    foot: { made: 'Made by LynShen-Team', credits: 'Effects from React Bits · animation by GSAP · MIT licence' },
  },
  zh: {
    nav: { how: '原理', checks: '检查项', run: '运行', github: 'GitHub' },
    eyebrow: '开源的中转站检测工具',
    h1: '真的是 Claude 吗？',
    lead: 'relay-audit 向任何 OpenAI 或 Anthropic 兼容的地址发约 25 个探测请求，读出掉包模型藏不住的证据：token 计数、带签名的思考块、账单。',
    copy: '复制',
    copied: '已复制',
    source: '在 GitHub 查看',
    facts: ['Node 18+', 'MIT 开源', '约 25 个请求', '一次几美分'],
    scan: {
      claims: '声称是',
      probing: '计费 8 段已知文字',
      comparing: '比对 9 种已知分词器',
      verdict: '很可能不是 Claude',
      match: 'OpenAI o200k · 8/8 完全一致',
    },
    fp: {
      kicker: '01 · 分词指纹',
      title: '每种分词器都有自己的指纹。',
      body: '八段不同文字的短句。每种分词器切法不同，按每段计费的输入 token 数连起来就是一个形状。换了模型，形状就跟着换。',
      endpoint: '被测地址',
      against: '对比',
      exact: '一致',
      found: '结论：这个地址的计数方式和它一样：',
    },
    sig: {
      kicker: '02 · 思考签名',
      title: '改 8 个字符，看谁能发现。',
      body: 'Claude 给每个思考块签名。把签名改几个字节再发回去：Anthropic、Bedrock、Vertex 都会拒绝；背后换成别的模型的转换中转，会照单全收。',
      block: '思考块',
      genuine: 'Anthropic 官方 API',
      fake: '转换型中转',
      rejected: '400 · 签名无效',
      accepted: '200 OK · 照收',
      gTag: '真',
      fTag: '没有校验',
    },
    bill: {
      kicker: '03 · 账单',
      title: '15 个 token 的提示词，被计成',
      unit: 'token',
      yours: '你的提示词',
      hidden: '中转偷偷加的，每个请求都有',
      quoteLabel: '问模型在你的消息前面看到了什么，它说：',
      quote: 'You are a Claude agent, built on Anthropic’s Claude Agent…',
      note: '这是测试时在一个真实中转上查到的。relay-audit 还会按官方标价算出每个请求该花多少钱。',
    },
    stream: {
      kicker: '04 · 流式输出',
      title: '真流式，还是回放？',
      body: '真流式是一个 token 一个 token 到的。假流式先等整段答案生成完，再一口气倒出来。relay-audit 给每个事件计时。',
      real: '真流式',
      fake: '假流式',
      ttft: '首个 token',
    },
    checks: {
      kicker: '05 · 全部检查项',
      title: '11 项检查，每项都标可信度。',
      items: [
        ['分词指纹', '与 9 种已知分词器逐项精确比对，含 DeepSeek-V4、GLM-5.3。', 'strong'],
        ['思考签名', '改过的签名必须被上游拒绝。', 'strong'],
        ['上游报错', '一个不可能的 max_tokens，报错会说出真实上限和模型。', 'strong'],
        ['提示词缓存', '同一个 5k token 提示词发两次，第二次必须读缓存。', 'format'],
        ['工具调用', '单个、往返、并行、流式。', 'format'],
        ['流式输出', '事件顺序、首 token 时间、假流式。', 'format'],
        ['计费核对', '隐藏提示词、虚报输出、没要求的缓存写入。', 'billing'],
        ['Logprobs', '返回的 token 必须属于声称的分词器。', 'format'],
        ['自报身份', '问它是谁训练的。单独看很弱，配合其他项有用。', 'weak'],
        ['长输出', '真的能写到声称的 max_tokens。加 ‑‑deep 才跑。', 'deep'],
        ['长上下文', '在窗口 10%、50%、90% 处各藏一个编码。', 'deep'],
      ] as [string, string, string][],
    },
    run: {
      kicker: '06 · 运行',
      title: '一行命令。key 只发给你指定的地址。',
      body: '发请求之前先打印计划和预计花费；贵的检查要加 --deep 才跑；报告可存成 JSON 或 Markdown。',
    },
    foot: { made: 'Made by LynShen-Team', credits: '特效来自 React Bits · 动画用 GSAP · MIT 许可' },
  },
};

export type Dict = (typeof T)['en'];

export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem('lang');
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    /* storage may be blocked */
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
