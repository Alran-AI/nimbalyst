import { ModelIdentifier } from '@alran/runtime/ai/server/ModelIdentifier';

/**
 * Whether sessions of this provider can still run. Sessions created before Alran Code became the
 * only harness keep their provider (`claude-code`, `openai-codex`, ...) as history; they are not
 * picked to continue a conversation.
 */
export function isAvailableAgentProvider(provider: string | null | undefined): boolean {
  if (!provider) return false;
  return ModelIdentifier.tryParse(`${provider}:default`) !== null;
}

/**
 * The provider and model a new session starts with. A stored default that no longer parses (a
 * model of a removed agent such as `claude-code:sonnet`) starts on Alran Code's default instead of
 * pairing that model with the Alran Code provider, which the agent would reject.
 */
export function resolveNewSessionModel(model: string | null | undefined): { provider: string; model: string } {
  const parsed = model ? ModelIdentifier.tryParse(model) : null;
  if (parsed && model) return { provider: parsed.provider, model };
  return { provider: 'alran-code', model: ModelIdentifier.getDefaultModelId('alran-code') };
}
