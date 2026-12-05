import { describe, it, expect } from 'vitest';
import { isModelEnabled } from '../modelEnablementFilter';

/**
 * The gate that once hid a newly shipped model from the picker (NIM-1486):
 * an empty or missing allow-list shows every model Alran Code offers.
 */
describe('isModelEnabled', () => {
  const model = (id: string) => ({ id: `alran-code:${id}`, provider: 'alran-code' });

  it('disabled provider hides everything', () => {
    expect(isModelEnabled(model('default'), { enabled: false })).toBe(false);
    expect(isModelEnabled(model('default'), undefined)).toBe(false);
  });

  it('an empty or missing allow-list shows every offered model', () => {
    for (const id of ['default', 'm:alran:Alran-Werk:v:thinking', 'a-model-shipped-later']) {
      expect(isModelEnabled(model(id), { enabled: true })).toBe(true);
      expect(isModelEnabled(model(id), { enabled: true, models: [] })).toBe(true);
    }
  });

  it('a non-empty list restricts to the listed ids', () => {
    const entry = { enabled: true, models: ['alran-code:default'] };
    expect(isModelEnabled(model('default'), entry)).toBe(true);
    expect(isModelEnabled(model('m:alran:Alran-Werk:v:thinking'), entry)).toBe(false);
  });

  describe('hiddenModels (denylist)', () => {
    it('hides exactly the listed ids and shows everything else', () => {
      const entry = { enabled: true, hiddenModels: ['alran-code:default'] };
      expect(isModelEnabled(model('default'), entry)).toBe(false);
      expect(isModelEnabled(model('m:alran:Alran-Werk:v:thinking'), entry)).toBe(true);
    });

    it('an empty hidden set shows everything', () => {
      expect(isModelEnabled(model('default'), { enabled: true, hiddenModels: [] })).toBe(true);
    });

    it('hidden wins over the allow-list', () => {
      const entry = { enabled: true, models: ['alran-code:default'], hiddenModels: ['alran-code:default'] };
      expect(isModelEnabled(model('default'), entry)).toBe(false);
    });
  });
});
