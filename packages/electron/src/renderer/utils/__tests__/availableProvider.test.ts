// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isAvailableAgentProvider, resolveNewSessionModel } from '../availableProvider';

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

describe('resolveNewSessionModel', () => {
  it('keeps an Alran Code model and its provider', () => {
    expect(resolveNewSessionModel('alran-code:anthropic/claude-opus-5')).toEqual({
      provider: 'alran-code',
      model: 'alran-code:anthropic/claude-opus-5',
    });
  });

  it('starts on the Alran Code default for a removed agent model or none', () => {
    const fallback = { provider: 'alran-code', model: 'alran-code:default' };
    expect(resolveNewSessionModel('claude-code:sonnet')).toEqual(fallback);
    expect(resolveNewSessionModel(null)).toEqual(fallback);
    expect(resolveNewSessionModel(undefined)).toEqual(fallback);
  });
});
