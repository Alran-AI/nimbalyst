import React, { useMemo, useState } from 'react';
import type { Model } from '../../Settings/SettingsView';

/** Above this many models the list gets a filter field. */
const FILTER_THRESHOLD = 20;

/** Models whose name or id contains every whitespace-separated term, case-insensitive. */
export function filterModels(models: Model[], filter: string): Model[] {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return models;
  return models.filter((model) => {
    const haystack = `${model.name} ${model.id}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Checkbox list that trims which of a provider's models reach the session picker.
 * A model is checked when it is visible (i.e. NOT in the provider's `hiddenModels`
 * denylist). Unchecking hides it; future new variants appear checked by default.
 */
export function AvailableModelsSection({
  models,
  hiddenModels,
  loading,
  onVisibilityToggle,
  onSetVisibilityForModels,
}: {
  models: Model[];
  hiddenModels: string[];
  loading: boolean;
  onVisibilityToggle: (modelId: string, visible: boolean) => void;
  /** Show or hide exactly the listed models (the rows the filter leaves). */
  onSetVisibilityForModels: (modelIds: string[], visible: boolean) => void;
}) {
  const [filter, setFilter] = useState('');
  const shownModels = useMemo(() => filterModels(models, filter), [models, filter]);
  const shownIds = shownModels.map((model) => model.id);
  return (
    <div className="provider-panel-section py-4 mb-4 border-b border-[var(--nim-border)] last:border-b-0 last:mb-0 last:pb-0">
      <h4 className="provider-panel-section-title text-base font-semibold mb-3 text-[var(--nim-text)]">Available models</h4>
      {loading && (
        <div className="models-loading text-sm text-[var(--nim-text-muted)] py-2">Loading models...</div>
      )}
      {!loading && models.length > 0 && (
        <div className="models-section">
          <div className="models-header flex items-center justify-between mb-3">
            <span className="text-sm text-[var(--nim-text-muted)]">Uncheck models to hide them from the picker:</span>
            <div className="models-actions flex gap-2">
              <button
                className="models-action-btn text-xs py-1 px-2 rounded bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] text-[var(--nim-text-muted)] hover:text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] cursor-pointer transition-all"
                onClick={() => onSetVisibilityForModels(shownIds, true)}
              >
                {filter.trim() ? 'Show these' : 'Show all'}
              </button>
              <button
                className="models-action-btn text-xs py-1 px-2 rounded bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] text-[var(--nim-text-muted)] hover:text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] cursor-pointer transition-all"
                onClick={() => onSetVisibilityForModels(shownIds, false)}
              >
                {filter.trim() ? 'Hide these' : 'Hide all'}
              </button>
            </div>
          </div>
          {models.length > FILTER_THRESHOLD && (
            <input
              type="search"
              className="models-filter w-full mb-3 py-1.5 px-2.5 rounded-md text-sm bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] text-[var(--nim-text)] placeholder:text-[var(--nim-text-faint)]"
              placeholder={`Filter ${models.length} models`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          <div className="models-grid flex flex-col gap-2">
            {shownModels.length === 0 && (
              <div className="text-sm text-[var(--nim-text-muted)] py-2">No model matches the filter.</div>
            )}
            {shownModels.map(model => (
              <label key={model.id} className="model-checkbox flex items-center gap-3 py-2 px-3 rounded-md bg-[var(--nim-bg-secondary)] border border-[var(--nim-border)] cursor-pointer hover:bg-[var(--nim-bg-hover)]">
                <input
                  type="checkbox"
                  checked={!hiddenModels.includes(model.id)}
                  onChange={(e) => onVisibilityToggle(model.id, e.target.checked)}
                  className="w-4 h-4 cursor-pointer accent-[var(--nim-primary)]"
                />
                <span className="text-sm text-[var(--nim-text)]">{model.name}</span>
              </label>
            ))}
          </div>
          <p className="text-[11px] text-[var(--nim-text-faint)] leading-relaxed mt-3">
            Unchecked models are hidden from the session model picker. New models appear automatically.
          </p>
        </div>
      )}
      {!loading && models.length === 0 && (
        <div className="models-loading text-sm text-[var(--nim-text-muted)] py-2">No models available.</div>
      )}
    </div>
  );
}
