import { describe, expect, it } from 'vitest';
import { ModelIdentifier } from '@alran/runtime/ai/server/types';
import { resolveSessionModelSelection } from '../sessionModelSelection';

describe('resolveSessionModelSelection', () => {
  it('keeps a provider-qualified Alran Code model', () => {
    expect(resolveSessionModelSelection('alran-code', 'alran-code:m:alran:Alran-Werk:v:thinking')).toEqual({
      provider: 'alran-code',
      model: 'alran-code:m:alran:Alran-Werk:v:thinking',
    });
  });

  it('keeps a raw model id under the requested provider', () => {
    expect(resolveSessionModelSelection('alran-code', 'default')).toEqual({
      provider: 'alran-code',
      model: 'default',
    });
  });

  it('uses the provider default when no model is provided', () => {
    const selection = resolveSessionModelSelection('alran-code');
    expect(selection.provider).toBe('alran-code');
    expect(selection.model).toBe(ModelIdentifier.getDefaultModelId('alran-code'));
  });

  it('starts on the provider default for a model of a removed agent', () => {
    expect(resolveSessionModelSelection('alran-code', 'claude-code:sonnet')).toEqual({
      provider: 'alran-code',
      model: ModelIdentifier.getDefaultModelId('alran-code'),
    });
  });
});
