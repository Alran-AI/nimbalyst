import { safeHandle } from '../../../utils/ipcRegistry';
import { getAgentWorkflowService } from '../../AgentWorkflowService';
import { safeSend } from '.././aiServiceUtils';
import { isModelEnabled } from '.././modelEnablementFilter';
import { type AIServiceContext } from './AIServiceContext';
import { ModelRegistry, ProviderFactory } from '@alran/runtime/ai/server';
import { type AIProviderType } from '@alran/runtime/ai/server/types';

/**
 * Model catalog and per-provider capability listings.
 *
 * `ai:getAllModels` is the configuration UI's view (everything Alran Code
 * offers); `ai:getModels` is the subset the pickers actually show.
 */
export function registerModelHandlers(ctx: AIServiceContext): void {
  // Every model Alran Code offers, for the configuration UI.
  safeHandle('ai:getAllModels', async () => {
    ModelRegistry.clearCache();
    const allModels = await ModelRegistry.getAllModels({}, undefined, new Set<AIProviderType>(['alran-code']));
    return { success: true, models: allModels, grouped: groupByProvider(allModels) };
  });

  // Clear model cache
  safeHandle('ai:clearModelCache', async () => {
    ModelRegistry.clearCache();
    return { success: true };
  });

  safeHandle('ai:refreshSessionProvider', async (_event, sessionId: string) => {
    ProviderFactory.destroyProvider(sessionId);
    return { success: true };
  });

  safeHandle('ai:getAgentWorkflows', async (
    _event,
    payload?: {
      workspacePath?: string;
      sessionId?: string;
      provider?: string | null;
    }
  ) => {
    try {
      const request = payload ?? {};
      if (!request.workspacePath) {
        throw new Error('ai:getAgentWorkflows requires workspacePath');
      }

      const resolvedProvider = request.provider ?? 'alran-code';
      const nativeCatalog = ctx.getProviderWorkflowCatalog({
        sessionId: request.sessionId,
        provider: resolvedProvider,
      });

      const workflows = await getAgentWorkflowService(request.workspacePath).listEntries({
        provider: resolvedProvider,
        nativeCommands: nativeCatalog.commands,
        nativeSkills: nativeCatalog.skills,
      });

      return { success: true, workflows };
    } catch (error) {
      console.error('[AIService] Error getting agent workflows:', error);
      return {
        success: false,
        workflows: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  safeHandle('ai:getSlashCommands', async (
    _event,
    payload?: string | { sessionId?: string; provider?: string | null }
  ) => {
    try {
      const request = typeof payload === 'string'
        ? { sessionId: payload, provider: undefined }
        : payload ?? {};
      const { commands, skills } = ctx.getProviderWorkflowCatalog(request);
      return { success: true, commands, skills };
    } catch (error) {
      console.error('[AIService] Error getting slash commands:', error);
      return { success: false, commands: [], skills: [], error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // The models the pickers offer: Alran Code's catalog minus the ones hidden in
  // Settings. Alran Code is the only harness, so it is always enabled.
  safeHandle('ai:getModels', async () => {
    const providerSettings = ctx.getNormalizedProviderSettings() as Record<string, any>;
    const alranCode = providerSettings['alran-code'] ?? {};
    const enabledProviders: Record<AIProviderType, { enabled: boolean; models?: string[]; hiddenModels?: string[] }> = {
      'alran-code': { enabled: true, models: alranCode.models, hiddenModels: alranCode.hiddenModels },
    };
    const allModels = await ModelRegistry.getAllModels({}, undefined, new Set<AIProviderType>(['alran-code']));
    const enabledModels = allModels.filter((model) =>
      isModelEnabled(model, enabledProviders[model.provider as AIProviderType]),
    );
    return {
      success: true,
      models: enabledModels.map((m) => ({
        id: m.id,
        display_name: m.name,
        provider: m.provider,
        maxTokens: m.maxTokens,
      })),
      grouped: groupByProvider(enabledModels),
      providers: enabledProviders,
      providerLabels: { 'alran-code': 'Alran Code' },
      providerIcons: {},
    };
  });

  // MCP integration for applyDiff results
  safeHandle('mcp:applyDiff:result', async (event, resultChannel: string, result: any) => {
    // Forward result back through the result channel
    safeSend(event, resultChannel, result);
  });
}

function groupByProvider<T extends { provider: string }>(models: T[]): Record<string, T[]> {
  const grouped: Record<string, T[]> = {};
  for (const model of models) {
    (grouped[model.provider] ??= []).push(model);
  }
  return grouped;
}
