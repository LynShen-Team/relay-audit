import { CheckResult, Signal, Status, Topic } from './types.js';

export interface Verdict {
  topic: Topic;
  label: string;
  status: Status;
  headline: string;
  reasons: string[];
}

const LABELS: Record<Topic, string> = {
  model: 'Model',
  cache: 'Caching',
  tools: 'Tool calls',
  stream: 'Streaming',
  billing: 'Billing',
  limits: 'Limits',
};

function uniq(signals: Signal[]): Signal[] {
  const seen = new Set<string>();
  return signals.filter((s) => {
    const k = `${s.topic}|${s.direction}|${s.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Combine evidence about the model into one judgement. */
export function modelVerdict(model: string, signals: Signal[]): Verdict {
  const s = uniq(signals.filter((x) => x.topic === 'model'));
  const contra = s.filter((x) => x.direction === 'contradicts');
  const support = s.filter((x) => x.direction === 'supports');
  const high = contra.filter((x) => x.strength === 'high');
  const med = contra.filter((x) => x.strength === 'medium');
  const strongYes = support.filter((x) => x.strength === 'high');
  const reasons = [...high, ...med, ...strongYes, ...contra.filter((x) => x.strength === 'low'), ...support.filter((x) => x.strength !== 'high')].map((x) =>
    `${x.direction === 'contradicts' ? '✗' : '✓'} ${x.text}`,
  );
  if (high.length > 0) {
    return { topic: 'model', label: LABELS.model, status: 'fail', headline: `Likely NOT ${model}`, reasons };
  }
  if (med.length >= 2) return { topic: 'model', label: LABELS.model, status: 'fail', headline: `Doubtful: ${med.length} signs against ${model}`, reasons };
  if (med.length === 1) return { topic: 'model', label: LABELS.model, status: 'warn', headline: `Mostly consistent with ${model}, one sign against`, reasons };
  if (strongYes.length > 0) return { topic: 'model', label: LABELS.model, status: 'pass', headline: `Consistent with ${model}`, reasons };
  if (s.length === 0) return { topic: 'model', label: LABELS.model, status: 'info', headline: 'Not tested', reasons };
  return { topic: 'model', label: LABELS.model, status: 'info', headline: 'Inconclusive: only weak evidence', reasons };
}

function topicVerdict(topic: Topic, signals: Signal[], check: CheckResult | undefined): Verdict {
  const s = uniq(signals.filter((x) => x.topic === topic));
  const contra = s.filter((x) => x.direction === 'contradicts');
  const support = s.filter((x) => x.direction === 'supports');
  const reasons = [...contra, ...support].map((x) => `${x.direction === 'contradicts' ? '✗' : '✓'} ${x.text}`);
  const v = (status: Status, headline: string): Verdict => ({ topic, label: LABELS[topic], status, headline, reasons });
  // The check's own status wins when it is worse than the evidence alone suggests.
  if (check?.status === 'fail' && !contra.some((x) => x.strength === 'high')) return v('fail', check.summary);
  if (contra.some((x) => x.strength === 'high')) return v('fail', contra.find((x) => x.strength === 'high')!.text);
  if (contra.length > 0) return v('warn', contra[0].text);
  if (check?.status === 'warn') return v('warn', check.summary);
  if (support.length > 0) return v('pass', support[0].text);
  if (check && check.status !== 'skip') return v(check.status, check.summary);
  return v('skip', 'Not tested');
}

export function verdicts(model: string, results: CheckResult[]): Verdict[] {
  const all = results.flatMap((r) => r.signals);
  const byId = new Map(results.map((r) => [r.id, r]));
  return [
    modelVerdict(model, all),
    topicVerdict('cache', all, byId.get('cache')),
    topicVerdict('tools', all, byId.get('tools')),
    topicVerdict('stream', all, byId.get('streaming')),
    topicVerdict('billing', byId.get('billing')?.signals ?? all, byId.get('billing')),
    topicVerdict('limits', all, byId.get('max-output') ?? byId.get('context')),
  ];
}
