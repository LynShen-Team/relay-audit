/** Incremental parser for text/event-stream bodies. */
export interface SseEvent {
  event: string | null;
  data: string;
  /** Milliseconds since the request started when the event was completed. */
  t: number;
}

export class SseParser {
  private buffer = '';
  private event: string | null = null;
  private data: string[] = [];
  /** Lines that are neither fields nor comments (a sign of a non-SSE body). */
  junkLines = 0;

  feed(chunk: string, t: number): SseEvent[] {
    this.buffer += chunk;
    const out: SseEvent[] = [];
    for (;;) {
      const nl = this.buffer.search(/\r\n|\r|\n/);
      if (nl < 0) break;
      const line = this.buffer.slice(0, nl);
      const sepLen = this.buffer.startsWith('\r\n', nl) ? 2 : 1;
      this.buffer = this.buffer.slice(nl + sepLen);
      const ev = this.line(line, t);
      if (ev) out.push(ev);
    }
    return out;
  }

  /** Call at end of stream; returns a trailing event that had no blank line after it. */
  end(t: number): SseEvent[] {
    const out: SseEvent[] = [];
    if (this.buffer.length > 0) {
      const ev = this.line(this.buffer, t);
      this.buffer = '';
      if (ev) out.push(ev);
    }
    const last = this.flush(t);
    if (last) out.push(last);
    return out;
  }

  private line(line: string, t: number): SseEvent | null {
    if (line === '') return this.flush(t);
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
    else if (field === 'id' || field === 'retry') {
      /* ignored */
    } else this.junkLines++;
    return null;
  }

  private flush(t: number): SseEvent | null {
    if (this.data.length === 0 && this.event === null) return null;
    const ev: SseEvent = { event: this.event, data: this.data.join('\n'), t };
    this.event = null;
    this.data = [];
    return ev;
  }
}
