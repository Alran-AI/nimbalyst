/**
 * Registry of available AI models with dynamic fetching
 */

import {
  AIModel,
  AIProviderType,
  AI_PROVIDER_TYPES,
  ModelIdentifier,
  assertExhaustiveProvider,
} from './types';

interface ModelCatalogCacheEntry {
  provider: AIProviderType;
  apiKey: string | undefined;
  models: AIModel[];
  refreshedAt: number;
}

interface ModelCatalogRefresh {
  apiKey: string | undefined;
  promise: Promise<AIModel[]>;
}

/**
 * Which `apiKeys` entry (if any) a provider's catalog fetch needs. `null` means
 * the provider authenticates through its own login and Alran holds no key.
 * Exhaustive on purpose: this table is what makes `getAllModels` total.
 */
const PROVIDER_API_KEY_SOURCE: Readonly<Record<AIProviderType, string | null>> = Object.freeze({
  'alran-code': null,
});

export class ModelRegistry {
  /** Latest successful catalog by provider, for synchronous display-name reads. */
  private static cachedModels: Map<AIProviderType, AIModel[]> = new Map();
  /** Request-scoped catalogs. */
  private static catalogCache: Map<string, ModelCatalogCacheEntry> = new Map();
  private static inFlightRefreshes: Map<string, ModelCatalogRefresh> = new Map();
  private static latestRequestIds: Map<string, number> = new Map();
  private static nextRequestId = 0;
  private static readonly CACHE_DURATION = 60 * 60 * 1000;

  /**
   * Get models for a specific provider (with caching).
   *
   * `workspacePath` is required but accepts `undefined`, so a caller has to
   * write down that it has no project here (#1382).
   */
  static async getModelsForProvider(
    provider: AIProviderType,
    workspacePath: string | undefined,
    apiKey?: string,
    baseUrl?: string
  ): Promise<AIModel[]> {
    const cacheScope = this.getCacheScope(provider, workspacePath, baseUrl);
    const cached = this.catalogCache.get(cacheScope);
    const cacheMatchesRequest = cached?.apiKey === apiKey;

    if (cached && cacheMatchesRequest) {
      if (Date.now() - cached.refreshedAt >= this.CACHE_DURATION) {
        // Stale-while-revalidate: the picker gets a complete known-good catalog
        // now, while one shared refresh updates the next read in the background.
        void this.refreshModelsForProvider(
          cacheScope,
          provider,
          workspacePath,
          apiKey,
          baseUrl,
          cached.models,
        );
      }
      return cached.models;
    }

    // A changed credential is not allowed to read the previous credential's
    // catalog as stale. The first request for the new identity is a cold read.
    return this.refreshModelsForProvider(
      cacheScope,
      provider,
      workspacePath,
      apiKey,
      baseUrl,
      undefined,
    );
  }

  private static refreshModelsForProvider(
    cacheScope: string,
    provider: AIProviderType,
    workspacePath: string | undefined,
    apiKey: string | undefined,
    baseUrl: string | undefined,
    staleModels: AIModel[] | undefined,
  ): Promise<AIModel[]> {
    const inFlight = this.inFlightRefreshes.get(cacheScope);
    if (inFlight && inFlight.apiKey === apiKey) {
      return inFlight.promise;
    }

    const requestId = ++this.nextRequestId;
    this.latestRequestIds.set(cacheScope, requestId);

    let promise: Promise<AIModel[]>;
    promise = this.fetchFreshModels(provider, workspacePath, apiKey, baseUrl)
      .then((models) => {
        // A settings change or explicit clear may supersede this refresh while
        // the network/CLI request is in flight. Never let the old answer win.
        if (this.latestRequestIds.get(cacheScope) === requestId) {
          this.catalogCache.set(cacheScope, {
            provider,
            apiKey,
            models,
            refreshedAt: Date.now(),
          });
          this.cachedModels.set(provider, models);
        }
        return models;
      })
      .catch((error) => {
        console.error(`Failed to fetch models for ${provider}:`, error);
        return staleModels ?? [];
      })
      .finally(() => {
        if (this.inFlightRefreshes.get(cacheScope)?.promise === promise) {
          this.inFlightRefreshes.delete(cacheScope);
        }
      });

    this.inFlightRefreshes.set(cacheScope, { apiKey, promise });
    return promise;
  }

  private static async fetchFreshModels(
    provider: AIProviderType,
    workspacePath: string | undefined,
    apiKey: string | undefined,
    baseUrl: string | undefined,
  ): Promise<AIModel[]> {
    // Extension-contributed agent providers supply their models via the
    // AgentProviderRegistry (surfaced in AIService.ai:getModels), not this
    // built-in registry. Short-circuit so the exhaustive switch below does not
    // log a spurious "Unhandled provider" error for them.
    if (ModelIdentifier.isExtensionProvider(provider)) {
      return [];
    }

    switch (provider) {
      case 'alran-code': {
        const { AlranCodeProvider } = await import('./providers/AlranCodeProvider');
        return AlranCodeProvider.getModels();
      }
      default:
        return assertExhaustiveProvider(provider);
    }
  }

  private static getCacheScope(
    provider: AIProviderType,
    workspacePath: string | undefined,
    baseUrl: string | undefined,
  ): string {
    return JSON.stringify([provider]);
  }

  /**
   * Get all available models across all providers.
   * @param apiKeys - API keys and config (e.g., anthropic, openai, lmstudio_url)
   * @param workspacePath - The project this listing is for, or `undefined` for a
   *   host with no project context. Required positionally; see
   *   getModelsForProvider() for why (#1382).
   * @param enabledProviders - Optional set of enabled provider types. If provided, only these providers are fetched.
   */
  static async getAllModels(
    apiKeys: Record<string, string>,
    workspacePath: string | undefined,
    enabledProviders?: Set<AIProviderType>
  ): Promise<AIModel[]> {
    const allModels: AIModel[] = [];

    // Iterating AI_PROVIDER_TYPES against an exhaustive key table makes a
    // provider without a catalog source a compile error.
    const promises = AI_PROVIDER_TYPES
      .filter((provider) => !enabledProviders || enabledProviders.has(provider))
      .map((provider) => {
        const key = PROVIDER_API_KEY_SOURCE[provider];
        return this.getModelsForProvider(
          provider,
          workspacePath,
          key ? apiKeys[key] : undefined,
          undefined,
        );
      });

    const results = await Promise.allSettled(promises);

    for (const result of results) {
      if (result.status === 'fulfilled') {
        allModels.push(...result.value);
      }
    }

    return allModels;
  }

  /**
   * Get the default model for a provider
   */
  static async getDefaultModel(provider: AIProviderType): Promise<string> {
    if (ModelIdentifier.isExtensionProvider(provider)) {
      // Extension providers have no built-in default; the picker uses the
      // provider's own model list from ai:getModels.
      return '';
    }
    switch (provider) {
      case 'alran-code': {
        const { AlranCodeProvider } = await import('./providers/AlranCodeProvider');
        return AlranCodeProvider.getDefaultModel();
      }
      default:
        return assertExhaustiveProvider(provider);
    }
  }

  /**
   * Already-fetched catalog for a provider, or undefined if nothing has been
   * fetched yet.
   *
   * Read-only and synchronous on purpose: callers on a hot path (the per-turn
   * system prompt wants a model's display name) must not trigger a network call
   * or a CLI spawn just to prettify a string. An empty cache means "not known
   * yet", and the caller degrades rather than waits.
   */
  static getCachedModels(provider: AIProviderType): AIModel[] | undefined {
    return this.cachedModels.get(provider);
  }

  /**
   * Clear the cache to force fresh fetch
   */
  static clearCache(provider?: AIProviderType): void {
    if (provider) {
      this.cachedModels.delete(provider);
      this.invalidateScopes(entry => entry.provider === provider);
    } else {
      this.cachedModels.clear();
      this.invalidateScopes(() => true);
    }
  }

  private static invalidateScopes(matches: (entry: ModelCatalogCacheEntry) => boolean): void {
    const scopes = new Set([
      ...this.catalogCache.keys(),
      ...this.inFlightRefreshes.keys(),
    ]);
    for (const scope of scopes) {
      const entry = this.catalogCache.get(scope);
      const provider = entry?.provider ?? this.providerFromCacheScope(scope);
      if (!provider || !matches(entry ?? {
        provider,
        apiKey: undefined,
        models: [],
        refreshedAt: 0,
      })) continue;

      this.catalogCache.delete(scope);
      this.inFlightRefreshes.delete(scope);
      this.latestRequestIds.set(scope, ++this.nextRequestId);
    }
  }

  private static providerFromCacheScope(scope: string): AIProviderType | undefined {
    try {
      const [provider] = JSON.parse(scope) as [AIProviderType];
      return provider;
    } catch {
      return undefined;
    }
  }
}
