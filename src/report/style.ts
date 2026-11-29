import { Status } from '../types.js';

export interface Style {
  color: boolean;
}

const CODES = {
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  magenta: [35, 39],
  dim: [2, 22],
  bold: [1, 22],
} as const;

export type Paint = keyof typeof CODES;

export function paint(s: Style, what: Paint, text: string): string {
  if (!s.color) return text;
  const [a, b] = CODES[what];
  return `\u001b[${a}m${text}\u001b[${b}m`;
}

export const MARK: Record<Status, string> = {
  pass: '✓',
  warn: '!',
  fail: '✗',
  info: '·',
  skip: '–',
  error: '?',
};

export const STATUS_PAINT: Record<Status, Paint> = {
  pass: 'green',
  warn: 'yellow',
  fail: 'red',
  info: 'dim',
  skip: 'dim',
  error: 'magenta',
};

export function mark(s: Style, status: Status): string {
  return paint(s, STATUS_PAINT[status], MARK[status]);
}

/** Visible width, ignoring ANSI codes; CJK and emoji count as two columns. */
export function width(text: string): number {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
  let w = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0)!;
    w += cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x1f300) ? 2 : 1;
  }
  return w;
}

export function pad(text: string, n: number): string {
  const w = width(text);
  return w >= n ? text : text + ' '.repeat(n - w);
}

export function clip(text: string, n: number): string {
  if (n <= 1) return '';
  if (width(text) <= n) return text;
  let out = '';
  for (const ch of text) {
    if (width(out + ch) > n - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Remove credentials from a URL before it is printed or saved. */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    for (const k of [...u.searchParams.keys()]) if (/key|token|secret|auth|sig/i.test(k)) u.searchParams.set(k, 'REDACTED');
    return u.toString().replace(/\/$/, '');
  } catch {
    return url;
  }
}
