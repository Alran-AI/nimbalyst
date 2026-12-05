import {
  ModelIdentifier,
  type AIProviderType,
} from '@alran/runtime/ai/server/types';

export interface SessionModelSelection {
  provider: AIProviderType;
  model: string;
}

/**
 * Keep the persisted session provider aligned with a provider-qualified model.
 * The model is authoritative when it carries a valid provider prefix; otherwise
 * the requested provider is preserved for legacy/raw model selections.
 */
export function resolveSessionModelSelection(
  requestedProvider: AIProviderType,
  requestedModel?: string | null,
): SessionModelSelection {
  if (!requestedModel) {
    return {
      provider: requestedProvider,
      model: ModelIdentifier.getDefaultModelId(requestedProvider),
    };
  }

  const parsedModel = ModelIdentifier.tryParse(requestedModel);
  if (!parsedModel && requestedModel.includes(':')) {
    // Qualified by a provider this app no longer runs (a stored `claude-code:sonnet`): never hand
    // that id to the requested provider, which would reject it; start on its default instead.
    return {
      provider: requestedProvider,
      model: ModelIdentifier.getDefaultModelId(requestedProvider),
    };
  }
  return {
    provider: parsedModel?.provider ?? requestedProvider,
    model: requestedModel,
  };
}
