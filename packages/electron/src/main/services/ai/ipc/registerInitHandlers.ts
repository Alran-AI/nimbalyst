import { safeHandle } from '../../../utils/ipcRegistry';
import type { AIServiceContext } from './AIServiceContext';

/**
 * Provider-availability probe and one-time API key initialization.
 *
 * `ai:hasApiKey` keeps its historical name for backward compatibility — it
 * answers "is any provider usable?", which for SSO-authenticated providers has
 * nothing to do with API keys.
 */
export function registerInitHandlers(_ctx: AIServiceContext): void {
  // Whether an agent is available. Alran Code signs in as the member on its
  // own and needs no key in settings, so it always is.
  safeHandle('ai:hasApiKey', async () => true);  // Keeping the name for backward compatibility

  // Alran Code holds no host-side API key, so there is nothing to store.
  safeHandle('ai:initialize', async () => ({ success: true }));
}
