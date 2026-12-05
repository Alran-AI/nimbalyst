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
