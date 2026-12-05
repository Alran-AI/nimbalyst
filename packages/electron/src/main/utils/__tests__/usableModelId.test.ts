// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { usableModelId } from '../usableModelId';

describe('usableModelId', () => {
  it('keeps an Alran Code model id', () => {
    expect(usableModelId('alran-code:default')).toBe('alran-code:default');
  });

  it('drops a model id of a removed provider so callers fall back to Alran Code', () => {
    expect(usableModelId('claude-code:haiku')).toBeUndefined();
    expect(usableModelId('openai-codex:gpt-5')).toBeUndefined();
  });

  it('treats nothing stored as nothing', () => {
    expect(usableModelId(undefined)).toBeUndefined();
    expect(usableModelId('')).toBeUndefined();
  });
});
