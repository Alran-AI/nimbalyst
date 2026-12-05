// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { filterModels } from '../AvailableModelsSection';

const models = [
  { id: 'alran-code:m:alran:Alran-Werk:v:thinking', name: 'Alran Werk (thinking)', provider: 'alran-code' },
  { id: 'alran-code:m:alran:Alran-Werk:v:fast', name: 'Alran Werk (fast)', provider: 'alran-code' },
  { id: 'alran-code:default', name: 'Default', provider: 'alran-code' },
] as Parameters<typeof filterModels>[0];

describe('filterModels', () => {
  it('returns every model for an empty or blank filter', () => {
    expect(filterModels(models, '')).toHaveLength(3);
    expect(filterModels(models, '   ')).toHaveLength(3);
  });

  it('matches all terms against name and id, ignoring case', () => {
    expect(filterModels(models, 'werk THINKING').map((m) => m.id)).toEqual(['alran-code:m:alran:Alran-Werk:v:thinking']);
    expect(filterModels(models, 'v:fast').map((m) => m.name)).toEqual(['Alran Werk (fast)']);
  });

  it('returns nothing when one term matches no model', () => {
    expect(filterModels(models, 'werk gpt')).toEqual([]);
  });
});
