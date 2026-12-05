import { getProviderCredentials } from '../../credentials/providerCredentials';
import { safeHandle } from '../../../utils/ipcRegistry';
import { logger } from '../../../utils/logger';
import { getSettingsService } from '../../SettingsService';
import { scheduleMobileSettingsSync } from '.././mobileSettingsSync';
import { type AIServiceContext } from './AIServiceContext';
import { AlranCodeProvider, ModelRegistry } from '@alran/runtime/ai/server';

/**
 * Global AI settings read/write and provider connection testing.
 *
 * `ai:saveSettings` must invalidate the memoized normalized-provider-settings
 * snapshot, or a provider toggled off keeps being served as enabled until
 * restart.
 */
export function registerSettingsHandlers(ctx: AIServiceContext): void {
  // Settings handlers
  safeHandle('ai:getSettings', async () => {
    const apiKeys = { ...getProviderCredentials().availableKeys() };
    const providerSettings = ctx.getNormalizedProviderSettings();
    const showToolCalls = ctx.getSettingsStore().get('showToolCalls', false) as boolean;
    const chatShowToolCalls = ctx.getSettingsStore().get('chatShowToolCalls', true) as boolean;
    const transcriptVerboseMode = ctx.getSettingsStore().get('transcriptVerboseMode', false) as boolean;
    const aiDebugLogging = ctx.getSettingsStore().get('aiDebugLogging', false) as boolean;
    const showPromptAdditions = ctx.getSettingsStore().get('showPromptAdditions', false) as boolean;
    const showUsageIndicator = ctx.getSettingsStore().get('showUsageIndicator', true) as boolean;
    const autoCommitEnabled = ctx.getSettingsStore().get('autoCommitEnabled', false) as boolean;
    const trackerAutomation = ctx.getSettingsStore().get('trackerAutomation', {
      enabled: false,
      autoCloseOnCommit: true,
    }) as {
      enabled: boolean;
      autoCloseOnCommit: boolean;
    };
    const diffPeekSize = ctx.getSettingsStore().get('diffPeekSize', null) as
      | { width: number; height: number }
      | null;

    return {
      defaultProvider: 'alran-code',
      apiKeys: ctx.maskApiKeys(apiKeys),
      providerSettings,
      showToolCalls,
      chatShowToolCalls,
      transcriptVerboseMode,
      aiDebugLogging,
      showPromptAdditions,
      showUsageIndicator,
      autoCommitEnabled,
      trackerAutomation,
      diffPeekSize,
    };
  });

  safeHandle('ai:saveSettings', async (event, settings: any) => {
    // Legacy compat shim: this used to spread the incoming blob over the
    // stored blob (`{...currentProviderSettings, ...settings.providerSettings}`),
    // which silently dropped fields whenever the renderer's view was stale
    // (NIM-801, codex-lost). Now every field is routed through the per-key
    // SettingsService -- one validated write per key, broadcast to every
    // window, no blob in the wire payload to lose anything from.
    //
    // Renderer code that wants to be safe should call `window.electronAPI.settingsSet`
    // directly; this handler stays only for callers that haven't been
    // migrated yet (and as the implementation behind the convenience helpers
    // like `scheduleAIDebugPersist` until those are removed too).
    const svc = getSettingsService();

    const safeSet = (key: string, value: unknown): void => {
      try {
        svc.set(key as any, value as any);
      } catch (err) {
        logger.main.error(`[ai:saveSettings] svc.set(${key}) rejected:`, err);
      }
    };

    if (settings.providerSettings && typeof settings.providerSettings === 'object') {
      // Each incoming slice replaces the stored slice wholesale -- the
      // renderer owns the full config for any provider it sends. By writing
      // per provider id we never touch providers the caller didn't name.
      //
      // normalizeProviderSettings runs per-slice so transient/UI-only fields
      // (testStatus: 'testing', etc.) don't reach disk.
      const normalizedAll = ctx.normalizeProviderSettings(
        settings.providerSettings as Record<string, unknown>,
      ) as Record<string, unknown>;
      for (const [providerId, config] of Object.entries(normalizedAll)) {
        if (config === undefined) continue;
        safeSet(`ai.provider.${providerId}`, config);
      }
      // Provider cache must be invalidated after writes so the next read
      // returns the new value rather than the pre-save snapshot.
      ctx.invalidateNormalizedProviderSettingsCache();
      // Enabling/disabling a provider changes the model list mobile can pick
      // from (e.g. openai-codex). Push a refreshed list so the iOS picker
      // updates without waiting for a restart/reconnect (NIM-976).
      scheduleMobileSettingsSync();
    }

    if (settings.showToolCalls !== undefined)        safeSet('ai.showToolCalls', settings.showToolCalls);
    if (settings.chatShowToolCalls !== undefined)    safeSet('ai.chatShowToolCalls', settings.chatShowToolCalls);
    if (settings.transcriptVerboseMode !== undefined) safeSet('ai.transcriptVerboseMode', settings.transcriptVerboseMode);
    if (settings.aiDebugLogging !== undefined)       safeSet('ai.aiDebugLogging', settings.aiDebugLogging);
    if (settings.showPromptAdditions !== undefined)  safeSet('ai.showPromptAdditions', settings.showPromptAdditions);
    if (settings.autoCommitEnabled !== undefined)    safeSet('ai.autoCommitEnabled', settings.autoCommitEnabled);

    if (settings.showUsageIndicator !== undefined)       safeSet('ai.showUsageIndicator', settings.showUsageIndicator);

    if (settings.trackerAutomation !== undefined && typeof settings.trackerAutomation === 'object') {
      // Merge with current for partial updates (callers may send just the
      // toggled field). Whole-object write through SettingsService below.
      const current = (ctx.getSettingsStore().get('trackerAutomation', {
        enabled: false,
        autoCloseOnCommit: true,
      }) as Record<string, unknown>) ?? {};
      safeSet('ai.trackerAutomation', { ...current, ...settings.trackerAutomation });
    }

    if (settings.diffPeekSize !== undefined) {
      // null clears, otherwise expect { width, height }. SettingsService's
      // Zod schema validates the structure too -- safeSet is just additional
      // input shaping.
      if (
        settings.diffPeekSize === null ||
        (typeof settings.diffPeekSize === 'object' &&
          typeof settings.diffPeekSize.width === 'number' &&
          typeof settings.diffPeekSize.height === 'number')
      ) {
        safeSet('ai.diffPeekSize', settings.diffPeekSize);
      }
    }

    return { success: true };
  });

  // Connection test for Alran Code: read its model catalog through a short
  // ACP session, which succeeds only when Alran Code starts and answers.
  safeHandle('ai:testConnection', async (_event, provider: string) => {
    if (provider !== 'alran-code') {
      return { success: false, error: `Unknown provider: ${provider}` };
    }
    ModelRegistry.clearCache('alran-code');
    const models = await ModelRegistry.getModelsForProvider('alran-code', undefined);
    const offered = models.filter((model) => model.id !== AlranCodeProvider.getDefaultModel());
    return offered.length > 0
      ? { success: true, provider, modelCount: offered.length }
      : { success: false, error: 'Alran Code did not answer. Check that it is installed and signed in.' };
  });
}
