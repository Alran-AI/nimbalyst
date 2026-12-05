// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  capToolResultContent,
  capToolResultText,
  STORAGE_TOOL_RESULT_BUDGET_BYTES,
} from '../toolOutputBudget';

const OVER_BUDGET = 'x'.repeat(STORAGE_TOOL_RESULT_BUDGET_BYTES * 3);

describe('capToolResultText', () => {
  it('leaves output within budget byte-identical', () => {
    const small = 'ok\n'.repeat(100);
    expect(capToolResultText(small)).toBe(small);
  });

  it('keeps both the head and the tail of oversized output', () => {
    // The failure this guards: a head-only cap discards the error at the end of
    // a long log, which is the one line anyone scrolls back for.
    const text = `START-OF-LOG\n${'filler line\n'.repeat(200_000)}FATAL: the actual error`;
    const capped = capToolResultText(text);

    expect(capped.length).toBeLessThan(text.length);
    expect(capped).toContain('START-OF-LOG');
    expect(capped).toContain('FATAL: the actual error');
    expect(capped).toContain('elided to bound local storage');
  });

  it('collapses the SDK persisted-output stub regardless of budget', () => {
    const stub = `<persisted-output>\nOutput too large (5.6MB). Full output saved to: /tmp/out.txt\n${'z'.repeat(6_000_000)}`;
    const capped = capToolResultText(stub);

    expect(capped).toContain('/tmp/out.txt');
    expect(capped.length).toBeLessThan(10_000);
  });
});

describe('capToolResultContent', () => {
  it('never elides image blocks, and does not let them consume the text budget', () => {
    const image = { type: 'image', source: { type: 'base64', data: 'A'.repeat(300_000) } };
    const content = [{ type: 'text', text: OVER_BUDGET }, image];

    const out = capToolResultContent(content) as unknown[];

    expect(out[1]).toBe(image);
    expect(JSON.stringify(out[0]).length).toBeLessThan(OVER_BUDGET.length);
  });

  it('returns the input by reference when nothing exceeds budget', () => {
    const content = [{ type: 'text', text: 'short' }];
    expect(capToolResultContent(content)).toBe(content);
  });
});
