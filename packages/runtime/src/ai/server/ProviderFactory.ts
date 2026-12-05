/**
 * Factory for creating AI provider instances
 */

import { AIProvider } from './AIProvider';
import { AlranCodeProvider } from './providers/AlranCodeProvider';
import { ExtensionAgentProvider } from './providers/ExtensionAgentProvider';
import { ProviderConfig, AIProviderType, assertExhaustiveProvider } from './types';

export class ProviderFactory {
  private static providers: Map<string, AIProvider> = new Map();
  private static providerOwners: Map<string, string> = new Map();

  /**
   * Get an existing AI provider instance
   * Returns null if provider doesn't exist
   */
  static getProvider(
    type: AIProviderType,
    sessionId: string
  ): AIProvider | null {
    const key = `${type}-${sessionId}`;
    const provider = this.providers.get(key) || null;
    return provider;
  }
  
  /**
   * Create a new AI provider instance
   * Always creates a new provider, doesn't check cache
   */
  static createProvider(
    type: AIProviderType,
    sessionId: string
  ): AIProvider {
    const key = `${type}-${sessionId}`;
    // console.log(`[ProviderFactory] Creating new ${type} provider for session ${sessionId}`);

    // Create new provider based on type
    let provider: AIProvider;
    switch (type) {
      case 'alran-code':
        provider = new AlranCodeProvider();
        break;
      default:
        assertExhaustiveProvider(type);
    }
    
    // Cache the provider
    this.providers.set(key, provider);
    this.providerOwners.set(key, sessionId);

    return provider;
  }

  /**
   * Create a new extension-contributed agent provider.
   *
   * This is the 'extension-agent' branch of the factory: instead of a
   * built-in provider class, the implementation lives in a privileged
   * backend module spawned by `PrivilegedExtensionHost`. The returned
   * `ExtensionAgentProvider` is a thin wrapper that delegates every call
   * across the host-installed `ExtensionAgentBridge`.
   *
   * The wrapper does NOT eagerly start the backend module. The first
   * `initialize` call routes through the bridge, which looks up the
   * AgentProviderRegistry entry: if status is `registered`, the bridge
   * raises the first-use consent prompt and then calls
   * `PrivilegedExtensionHost.startModule(...)`; once `active`, the bridge
   * dispatches subsequent calls through the broker. This matches the
   * Phase 4 design's "lazy spawn on first use" requirement.
   *
   * Cache key is namespaced by `extension-agent:${extensionId}/${contributionId}-${sessionId}`
   * so it never collides with the built-in providers (whose keys start with
   * the AIProviderType string).
   */
  static createExtensionAgentProvider(args: {
    extensionId: string;
    contributionId: string;
    sessionId: string;
    model?: string;
  }): ExtensionAgentProvider {
    const key = `extension-agent:${args.extensionId}/${args.contributionId}-${args.sessionId}`;
    const provider = new ExtensionAgentProvider({
      extensionId: args.extensionId,
      contributionId: args.contributionId,
      sessionId: args.sessionId,
      model: args.model,
    });
    this.providers.set(key, provider);
    this.providerOwners.set(key, args.sessionId);
    return provider;
  }

  /**
   * Look up a previously created extension-agent provider. Mirrors
   * `getProvider` for the built-in branch so callers can resolve a turn
   * to its provider instance.
   */
  static getExtensionAgentProvider(args: {
    extensionId: string;
    contributionId: string;
    sessionId: string;
  }): ExtensionAgentProvider | null {
    const key = `extension-agent:${args.extensionId}/${args.contributionId}-${args.sessionId}`;
    const provider = this.providers.get(key);
    return (provider as ExtensionAgentProvider | undefined) ?? null;
  }

  /**
   * Clean up a provider instance
   */
  static destroyProvider(sessionId: string, type?: AIProviderType): void {
    if (type) {
      const key = `${type}-${sessionId}`;
      const provider = this.providers.get(key);
      if (provider) {
        this.destroyProviderEntry(key, provider);
      }
    } else {
      // Destroy all providers for this session
      for (const [key, provider] of [...this.providers.entries()]) {
        if (this.providerOwners.get(key) === sessionId) {
          this.destroyProviderEntry(key, provider);
        }
      }
    }
  }

  private static destroyProviderEntry(key: string, provider: AIProvider): void {
    try {
      provider.destroy();
    } catch (error) {
      console.error(`[ProviderFactory] Error destroying provider ${key}:`, error);
    } finally {
      // Never retain a failed provider handle. Reusing a half-destroyed
      // instance is more dangerous than recreating it on the next turn.
      this.providers.delete(key);
      this.providerOwners.delete(key);
    }
  }

  /**
   * Clean up all provider instances
   */
  static destroyAll(): void {
    // console.log(`[ProviderFactory] Destroying ${this.providers.size} providers`);

    // Try to destroy each provider individually with error handling
    for (const [key, provider] of [...this.providers.entries()]) {
      // console.log(`[ProviderFactory] Destroying provider: ${key}`);
      this.destroyProviderEntry(key, provider);
    }
    
    // Clear the map even if some providers failed to destroy
    try {
      this.providers.clear();
      this.providerOwners.clear();
    } catch (error) {
      console.error('[ProviderFactory] Error clearing providers map:', error);
    }
  }
}
