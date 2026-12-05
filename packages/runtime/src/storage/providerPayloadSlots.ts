/**
 * providerPayloadSlots -- the single place that knows WHERE an agent row keeps
 * its heavy payloads.
 *
 * Two passes shrink agent messages, each with a different policy:
 *
 *   - `syncContentTruncator`   elide to a marker so a message fits the mobile
 *                              sync ceiling
 *   - `toolOutputRetention`    tombstone aged output to reclaim disk
 *
 * This module holds the shape knowledge once. Policy stays with each caller:
 * a slot says "there is a payload here", not "delete it".
 *
 * ## Mutation
 *
 * `set()` writes THROUGH to the chunk the slot was built from. Callers that
 * must not mutate their input clone first.
 *
 * ## Surgical, not broad
 *
 * Alran Code's `rawOutput` interleaves payload with forensics -- exit status,
 * timing, the command -- that must survive so the tool card can still say what
 * ran. Only named output fields are slots. Tool arguments (`rawInput`) and diff
 * blocks are never slots: the transcript renders the call from them.
 */
import { isImageBlock } from '../utils/contentBytes';

export type PayloadSlotKind =
  /** A whole image block inside a tool result's content array. */
  | 'toolResultImage'
  /**
   * `params.update.rawOutput.content[j].text`, or a named output field under
   * `params.update.rawOutput.details`, on an Alran Code tool update.
   */
  | 'alranCodeToolOutput'
  /** Top-level `result` on Alran's own tool-result envelope. */
  | 'alranToolResult';

export interface PayloadSlot {
  /** Stable dotted path, for diagnostics and test assertions. */
  readonly path: string;
  readonly kind: PayloadSlotKind;
  /** Current value at this slot. Reads through to the chunk. */
  readonly value: unknown;
  /** Replace the value. Mutates the chunk this slot was built from. */
  set(next: unknown): void;
}

function makeSlot(
  kind: PayloadSlotKind,
  path: string,
  container: Record<string | number, unknown>,
  key: string | number,
): PayloadSlot {
  return {
    kind,
    path,
    get value() {
      return container[key];
    },
    set(next: unknown) {
      container[key] = next;
    },
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

function isTextBlock(v: unknown): v is Record<string, unknown> & { text: string } {
  return isPlainObject(v) && v.type === 'text' && typeof v.text === 'string';
}

// ---------------------------------------------------------------------------
// Alran Code ACP envelope: {jsonrpc, method:'session/update', params:{update}}
// ---------------------------------------------------------------------------

/** Command output fields under `rawOutput.details`; everything else there is forensics. */
const ALRAN_CODE_DETAIL_OUTPUT_FIELDS = ['stdout', 'stderr', 'output'] as const;

function collectAlranCodeSlots(chunk: Record<string, unknown>, out: PayloadSlot[]): void {
  if (chunk.method !== 'session/update') return;
  const params = chunk.params;
  if (!isPlainObject(params)) return;
  const update = params.update;
  if (!isPlainObject(update)) return;
  const rawOutput = update.rawOutput;
  if (!isPlainObject(rawOutput)) return;

  if (Array.isArray(rawOutput.content)) {
    const content = rawOutput.content as unknown[];
    content.forEach((block, j) => {
      if (isImageBlock(block)) {
        out.push(makeSlot(
          'toolResultImage',
          `params.update.rawOutput.content[${j}]`,
          content as unknown as Record<number, unknown>,
          j,
        ));
        return;
      }
      if (isTextBlock(block)) {
        out.push(makeSlot(
          'alranCodeToolOutput',
          `params.update.rawOutput.content[${j}].text`,
          block as Record<string, unknown>,
          'text',
        ));
      }
    });
  }

  const details = rawOutput.details;
  if (!isPlainObject(details)) return;
  const processOutput = details.processOutput;
  if (isPlainObject(processOutput)) {
    for (const field of ALRAN_CODE_DETAIL_OUTPUT_FIELDS) {
      if (field in processOutput) {
        out.push(makeSlot(
          'alranCodeToolOutput',
          `params.update.rawOutput.details.processOutput.${field}`,
          processOutput,
          field,
        ));
      }
    }
  }
  if ('patch' in details) {
    out.push(makeSlot('alranCodeToolOutput', 'params.update.rawOutput.details.patch', details, 'patch'));
  }
}

// ---------------------------------------------------------------------------
// Alran's own envelope
// ---------------------------------------------------------------------------

function collectAlranSlots(chunk: Record<string, unknown>, out: PayloadSlot[]): void {
  if (chunk.type === 'alran_tool_result' && 'result' in chunk) {
    out.push(makeSlot('alranToolResult', 'result', chunk, 'result'));
  }
  // `alran_tool_use` is a tool CALL -- name and arguments. Never a slot.
}

/**
 * Every heavy-payload slot in one parsed agent row.
 *
 * Returns an empty array for a shape this module does not recognize -- callers
 * then leave the row alone rather than guessing.
 */
export function providerPayloadSlots(chunk: unknown, source: string): PayloadSlot[] {
  if (!isPlainObject(chunk)) return [];

  const out: PayloadSlot[] = [];
  collectAlranSlots(chunk, out);
  if (source === 'alran-code') {
    collectAlranCodeSlots(chunk, out);
  }
  return out;
}
