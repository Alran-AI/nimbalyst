/**
 * Model display utilities for renderer components.
 *
 * Alran Code is the only provider. Its model ids are `alran-code:<value>`, where
 * `<value>` is Alran Code's own config value: `default`, or
 * `m:<source>:<model>:v:<variant>` with URL-encoded segments, for example
 * `m:alran:anthropic%2Fclaude-sonnet-5.5:v:thinking`. The picker shows the
 * names Alran Code reports; these helpers produce a readable label from the id
 * alone for places that have no catalog at hand (session chips, history).
 */

import { ModelIdentifier } from '@alran/runtime/ai/server/types';

export {
  type EffortLevel,
  type ThinkingMode,
  EFFORT_LEVELS,
  DEFAULT_EFFORT_LEVEL,
  DEFAULT_THINKING_MODE,
  parseEffortLevel,
  parseThinkingMode,
  resolveThinkingMode,
  clampEffortLevel,
  getAvailableEffortLevels,
  resolveEffortCeiling,
} from '@alran/runtime/ai/server/effortLevels';

interface ModelInfo {
  providerId: string;
  providerName: string;
  modelName: string;
  shortModelName: string;
}

/** The provider that owns a model id; Alran Code when the id is absent or unparseable. */
export function resolveProviderFromModel(modelId?: string | null): string {
  return (modelId ? ModelIdentifier.tryParse(modelId) : null)?.provider || 'alran-code';
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * A readable label for an Alran Code model id: the model's own name (the last
 * path part, without its vendor prefix) and its variant.
 * `alran-code:m:alran:anthropic%2Fclaude-sonnet-5.5:v:thinking` -> `claude-sonnet-5.5 · thinking`.
 */
export function getAlranCodeModelLabel(modelId?: string): string {
  if (!modelId) return 'Default';
  const value = modelId.startsWith('alran-code:') ? modelId.slice('alran-code:'.length) : modelId;
  if (value === '' || value === 'default') return 'Default';
  const match = /^m:[^:]*:([^:]+):v:(.*)$/.exec(value);
  if (!match) return value;
  const model = decodeSegment(match[1]).split('/').pop() || decodeSegment(match[1]);
  const variant = decodeSegment(match[2]);
  return variant ? `${model} · ${variant}` : model;
}

/** Parse and format model information for display. */
export function parseModelInfo(modelId?: string): ModelInfo | null {
  if (!modelId) return null;
  const provider = resolveProviderFromModel(modelId);
  const modelName = provider === 'alran-code' ? getAlranCodeModelLabel(modelId) : modelId;
  return {
    providerId: provider,
    providerName: getProviderDisplayName(provider),
    modelName,
    shortModelName: modelName,
  };
}

/** Provider display name. */
export function getProviderDisplayName(provider: string): string {
  return provider === 'alran-code' ? 'Alran Code' : provider;
}

/** Provider short label for dropdowns. */
export function getProviderLabel(provider: string): string {
  return provider === 'alran-code' ? 'CODE' : provider.toUpperCase();
}

/**
 * Alran Code takes no separate effort level: reasoning is chosen with the
 * model's variant (`· thinking`), so the effort control is not offered.
 */
export function supportsEffortLevel(_modelId?: string): boolean {
  return false;
}

/** Thinking is part of the Alran Code model variant, not a separate toggle. */
export function supportsThinkingToggle(_modelId?: string): boolean {
  return false;
}
