import { ModelIdentifier } from '@alran/runtime/ai/server/ModelIdentifier';

/**
 * A stored `provider:model` id, or undefined when its provider no longer exists. Settings written
 * before Alran Code became the only harness can still name `claude-code:...` or
 * `openai-codex:...`; those are dropped so every reader falls back to the Alran Code default
 * instead of offering a provider that cannot run.
 */
export function usableModelId(stored: string | undefined | null): string | undefined {
  if (!stored) return undefined;
  return ModelIdentifier.tryParse(stored) ? stored : undefined;
}
