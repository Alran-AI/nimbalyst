// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isAvailableAgentProvider } from '../availableProvider';

describe('isAvailableAgentProvider', () => {
  it('accepts Alran Code', () => {
    expect(isAvailableAgentProvider('alran-code')).toBe(true);
  });

  it('refuses removed agents and missing providers', () => {
    expect(isAvailableAgentProvider('claude-code')).toBe(false);
    expect(isAvailableAgentProvider('openai-codex')).toBe(false);
    expect(isAvailableAgentProvider(undefined)).toBe(false);
  });
});
