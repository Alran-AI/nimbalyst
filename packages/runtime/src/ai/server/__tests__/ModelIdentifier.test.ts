// @vitest-environment node
import { afterEach, describe, it, expect } from 'vitest';
import { ModelIdentifier } from '../ModelIdentifier';

const WERK = 'alran-code:m:alran:Alran-Werk:v:thinking';

describe('ModelIdentifier', () => {
  afterEach(() => {
    ModelIdentifier.setExtensionProviders([]);
  });

  describe('parse', () => {
    it('splits on the first colon only, keeping Alran Code\'s own colons in the model', () => {
      const id = ModelIdentifier.parse(WERK);
      expect(id.provider).toBe('alran-code');
      expect(id.model).toBe('m:alran:Alran-Werk:v:thinking');
      expect(id.modelForProvider).toBe('m:alran:Alran-Werk:v:thinking');
      expect(id.combined).toBe(WERK);
    });

    it.each([
      ['', /Invalid model identifier/],
      ['alran-code', /"provider:model" format/],
      ['alran-code:', /missing model part/],
      ['claude-code:opus', /Invalid provider: claude-code/],
    ])('rejects %j', (input, message) => {
      expect(() => ModelIdentifier.parse(input)).toThrow(message);
    });

    it('returns null from tryParse for a removed provider', () => {
      expect(ModelIdentifier.tryParse('openai-codex:gpt-5')).toBeNull();
      expect(ModelIdentifier.tryParse(WERK)?.combined).toBe(WERK);
    });

    it('accepts a provider only while an extension has registered it', () => {
      expect(ModelIdentifier.tryParse('my-agent:model-a')).toBeNull();
      ModelIdentifier.setExtensionProviders(['my-agent']);
      expect(ModelIdentifier.parse('my-agent:model-a').provider).toBe('my-agent');
    });
  });

  describe('create', () => {
    it('requires a model', () => {
      expect(() => ModelIdentifier.create('alran-code', '')).toThrow(/Model is required/);
    });
  });

  it('treats Alran Code as an agent provider', () => {
    expect(ModelIdentifier.parse(WERK).isAgentProvider()).toBe(true);
  });

  it('compares by provider and model', () => {
    expect(ModelIdentifier.parse(WERK).equals(ModelIdentifier.parse(WERK))).toBe(true);
    expect(ModelIdentifier.parse(WERK).equals(ModelIdentifier.parse('alran-code:default'))).toBe(false);
  });

  it('serializes to the combined form and is frozen', () => {
    const id = ModelIdentifier.parse(WERK);
    expect(JSON.stringify({ model: id })).toBe(`{"model":"${WERK}"}`);
    expect(String(id)).toBe(WERK);
    expect(Object.isFrozen(id)).toBe(true);
  });

  it('defaults Alran Code to the member\'s own configured model', () => {
    expect(ModelIdentifier.getDefaultModelId('alran-code')).toBe('alran-code:default');
  });
});
