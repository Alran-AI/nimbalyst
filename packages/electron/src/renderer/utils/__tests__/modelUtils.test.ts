// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getAlranCodeModelLabel, parseModelInfo, resolveProviderFromModel } from '../modelUtils';

describe('getAlranCodeModelLabel', () => {
  it('names a model by its own name and variant', () => {
    expect(getAlranCodeModelLabel('alran-code:m:alran:anthropic%2Fclaude-sonnet-5.5:v:thinking')).toBe('claude-sonnet-5.5 · thinking');
    expect(getAlranCodeModelLabel('alran-code:m:alran:Alran-Werk:v:')).toBe('Alran-Werk');
    expect(getAlranCodeModelLabel('m:custom_provider%3Akilo-gateway:aion-labs%2Faion-3.5:v:thinking')).toBe('aion-3.5 · thinking');
  });

  it('calls the default model Default', () => {
    expect(getAlranCodeModelLabel('alran-code:default')).toBe('Default');
    expect(getAlranCodeModelLabel(undefined)).toBe('Default');
  });

  it('shows an unrecognised value as it is', () => {
    expect(getAlranCodeModelLabel('alran-code:something-new')).toBe('something-new');
  });
});

describe('parseModelInfo', () => {
  it('reports Alran Code as the provider with the readable model label', () => {
    expect(parseModelInfo('alran-code:m:alran:Alran-Werk:v:thinking')).toEqual({
      providerId: 'alran-code',
      providerName: 'Alran Code',
      modelName: 'Alran-Werk · thinking',
      shortModelName: 'Alran-Werk · thinking',
    });
  });

  it('falls back to Alran Code for a model id without a known provider', () => {
    expect(resolveProviderFromModel('claude-code:opus')).toBe('alran-code');
    expect(resolveProviderFromModel(undefined)).toBe('alran-code');
  });
});
