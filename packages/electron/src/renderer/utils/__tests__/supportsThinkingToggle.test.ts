// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { supportsThinkingToggle, supportsEffortLevel } from '../modelUtils';

// Alran Code picks thinking and effort through the model variant it offers, so
// the input shows neither a thinking toggle nor an effort picker for any model.
describe('supportsThinkingToggle', () => {
  it.each(['alran-code:default', 'alran-code:anthropic/claude-opus-5', undefined])(
    'offers no separate thinking toggle or effort level for %s',
    (model) => {
      expect(supportsThinkingToggle(model)).toBe(false);
      expect(supportsEffortLevel(model)).toBe(false);
    },
  );

  it('offers neither for a stored model of a removed agent', () => {
    expect(supportsThinkingToggle('claude-code:opus-4-7')).toBe(false);
    expect(supportsEffortLevel('claude-code:opus-5')).toBe(false);
  });
});
