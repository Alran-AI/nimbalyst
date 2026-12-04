/**
 * A `text/event-stream` reader over fetch (EventSource cannot send headers and cannot be told
 * where to resume except through its own retry). Frames follow the WHATWG grammar: fields until a
 * blank line, `data:` lines joined with "\n", `:` comments ignored.
 */
export interface SseFrame {
  id: string | null;
  event: string | null;
  data: string;
  retry: number | null;
}

export class SseParser {
  private buffer = '';
  private id: string | null = null;
  private event: string | null = null;
  private data: string[] = [];
  private retry: number | null = null;

  /** Feed decoded text; returns the frames completed by it. */
  push(chunk: string): SseFrame[] {
    this.buffer += chunk;
    const frames: SseFrame[] = [];
    let newline: number;
    while ((newline = this.buffer.search(/\r\n|\r|\n/)) !== -1) {
      const line = this.buffer.slice(0, newline);
      const width = this.buffer.startsWith('\r\n', newline) ? 2 : 1;
      this.buffer = this.buffer.slice(newline + width);
      if (line === '') {
        if (this.data.length > 0) {
          frames.push({ id: this.id, event: this.event, data: this.data.join('\n'), retry: this.retry });
        }
        this.event = null;
        this.data = [];
        this.retry = null;
        continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') this.data.push(value);
      else if (field === 'event') this.event = value;
      else if (field === 'id' && !value.includes('\0')) this.id = value;
      else if (field === 'retry' && /^\d+$/.test(value)) this.retry = Number(value);
    }
    return frames;
  }
}

export async function* readSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const frame of parser.push(decoder.decode(value, { stream: true }))) yield frame;
    }
  } finally {
    reader.releaseLock();
  }
}
