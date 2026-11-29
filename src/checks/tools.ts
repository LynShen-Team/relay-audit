import { Msg, Reply, ToolDef } from '../endpoint.js';
import { Signal } from '../types.js';
import { Check, outcome } from './types.js';

const WEATHER: ToolDef = {
  name: 'get_weather',
  description: 'Get the current weather for one city.',
  parameters: {
    type: 'object',
    properties: {
      city: { type: 'string', description: 'City name, e.g. Paris' },
      unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
    },
    required: ['city'],
  },
};

function cityOf(parsed: unknown): string | null {
  if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).city === 'string') {
    return (parsed as Record<string, unknown>).city as string;
  }
  return null;
}

export const toolsCheck: Check = {
  id: 'tools',
  title: 'Tool calls',
  deep: false,
  proves:
    'Runs four tool-calling cases with a get_weather tool: a single call, a round trip that returns a tool result and expects the answer to use it, two parallel calls in one response, and a single call while streaming. ' +
    'Each call must have an id, the right name, arguments that parse as JSON with the requested city, and the right stop reason. Relays that convert between formats often break parallel calls (merged or lost arguments) and streamed arguments.',
  limits:
    'Checks the format, not tool-use quality. Whether the model makes both calls at once is partly its own choice, so a single call in the parallel case is a warning, not a failure.',
  applies: () => null,
  plan: () => ({ requests: 4, inputTokens: 4 * 600, outputTokens: 4 * 250 }),
  async run(ctx) {
    const { ep } = ctx;
    const isA = ep.protocol === 'anthropic';
    const details: string[] = [];
    const signals: Signal[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    const maxTokens = ep.info.thinking === 'always' ? 2048 : 400;
    const stopTool = isA ? 'tool_use' : 'tool_calls';

    const validate = (r: Reply, label: string, cities: string[]): void => {
      if (!r.ok) {
        errors.push(`${label}: request failed: ${r.error}`);
        return;
      }
      if (r.toolCalls.length === 0) {
        errors.push(`${label}: no tool call (stop reason "${r.stopReason}")`);
        return;
      }
      if (r.stopReason !== stopTool) errors.push(`${label}: stop reason "${r.stopReason}", expected "${stopTool}"`);
      for (const c of r.toolCalls) {
        if (!c.id) errors.push(`${label}: tool call without id`);
        else if (isA && !/^toolu_/.test(c.id)) warnings.push(`${label}: tool id "${c.id.slice(0, 16)}" lacks the toolu_ prefix`);
        if (c.name !== WEATHER.name) errors.push(`${label}: tool name "${c.name}"`);
        if (c.parseError) errors.push(`${label}: arguments are not valid JSON: ${c.args.slice(0, 80)}`);
      }
      const got = r.toolCalls.map((c) => (cityOf(c.parsed) ?? '').toLowerCase());
      for (const city of cities) {
        if (!got.some((g) => g.includes(city.toLowerCase()))) errors.push(`${label}: no call for ${city} (got ${JSON.stringify(got)})`);
      }
      const ids = r.toolCalls.map((c) => c.id).filter(Boolean);
      if (new Set(ids).size !== ids.length) errors.push(`${label}: duplicate tool call ids`);
    };

    // 1. Single call.
    const q1 = 'What is the weather in Paris right now? Use the get_weather tool.';
    const single = await ep.ask({ check: 'tools', label: 'single call', messages: [{ role: 'user', content: q1 }], tools: [WEATHER], maxTokens, lowEffort: true });
    validate(single, 'single', ['Paris']);
    details.push(`Single: ${single.toolCalls.map((c) => `${c.name}(${c.args})`).join(', ') || 'no call'}`);

    // 2. Round trip with the tool result.
    if (single.ok && single.toolCalls.length > 0 && !single.toolCalls[0].parseError) {
      const call = single.toolCalls[0];
      const messages: Msg[] = [
        { role: 'user', content: q1 },
        isA ? { role: 'assistant', anthropicContent: single.content } : { role: 'assistant', content: single.text || undefined, toolCalls: single.toolCalls },
        { role: 'user', toolResults: single.toolCalls.map((c) => ({ id: c.id ?? '', name: c.name, content: c === call ? '{"city":"Paris","temperature_c":17,"conditions":"light rain"}' : '{"error":"not requested"}' })) },
      ];
      const after = await ep.ask({ check: 'tools', label: 'tool result', messages, tools: [WEATHER], maxTokens, lowEffort: true });
      if (!after.ok) errors.push(`round trip: request failed: ${after.error}`);
      else if (!/17/.test(after.text)) warnings.push(`round trip: answer does not use the tool result ("${after.text.slice(0, 80)}")`);
      details.push(`Round trip: ${after.ok ? after.text.replace(/\s+/g, ' ').slice(0, 100) : after.error}`);
    }

    // 3. Parallel calls.
    const par = await ep.ask({
      check: 'tools',
      label: 'parallel calls',
      messages: [{ role: 'user', content: 'What is the weather in Paris and in Tokyo? Call get_weather for both cities at the same time, in one response.' }],
      tools: [WEATHER],
      maxTokens,
      lowEffort: true,
    });
    if (par.ok && par.toolCalls.length === 1 && !par.toolCalls[0].parseError) {
      warnings.push('parallel: the model made one call instead of two');
      validate(par, 'parallel', []);
    } else validate(par, 'parallel', ['Paris', 'Tokyo']);
    details.push(`Parallel: ${par.toolCalls.length} calls ${par.toolCalls.map((c) => c.args).join(' | ')}`);

    // 4. Streaming call.
    const st = await ep.ask({ check: 'tools', label: 'streamed call', messages: [{ role: 'user', content: 'What is the weather in Berlin? Use the get_weather tool.' }], tools: [WEATHER], maxTokens, stream: true, lowEffort: true });
    validate(st, 'streamed', ['Berlin']);
    if (st.stream && st.stream.problems.length > 0) errors.push(`streamed: ${st.stream.problems.slice(0, 3).join('; ')}`);
    details.push(`Streamed: ${st.toolCalls.map((c) => `${c.name}(${c.args})`).join(', ') || 'no call'}`);

    for (const e of errors) details.push(`Error: ${e}`);
    for (const w of warnings) details.push(`Warning: ${w}`);
    const data = { errors, warnings, parallelCalls: par.toolCalls.length };
    if (errors.length > 0) {
      signals.push({ topic: 'tools', direction: 'contradicts', strength: 'high', text: errors[0] });
      return outcome('fail', 'high', errors[0], details, signals, data);
    }
    signals.push({ topic: 'tools', direction: 'supports', strength: 'high', text: 'Single, round-trip, parallel and streamed tool calls are well formed' });
    if (warnings.length > 0) return outcome('warn', 'medium', warnings[0], details, signals, data);
    return outcome('pass', 'high', 'Single, round trip, parallel (2 calls) and streamed calls all well formed', details, signals, data);
  },
};
