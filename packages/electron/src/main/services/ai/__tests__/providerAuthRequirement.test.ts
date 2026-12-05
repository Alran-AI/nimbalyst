// @vitest-environment node
/**
 * `SessionData.provider` is `AIProviderType | string`, so TypeScript cannot
 * catch a provider missing from the auth switch at the call site; this test
 * covers what the cast hides.
 */

import { describe, it, expect } from 'vitest';
import { AI_PROVIDER_TYPES } from '@alran/runtime/ai/server/types';
import { resolveProviderAuthRequirement } from '../providerAuthRequirement';

describe('resolveProviderAuthRequirement', () => {
  it('resolves every built-in provider type', () => {
    const unresolved = AI_PROVIDER_TYPES.filter(
      (provider) => resolveProviderAuthRequirement(provider) === null
    );
    expect(unresolved).toEqual([]);
  });

  it('does not require a host API key for Alran Code, which signs in on its own', () => {
    expect(resolveProviderAuthRequirement('alran-code')?.requiresApiKey).toBe(false);
  });

  it('returns null for a provider id that is not built in', () => {
    expect(resolveProviderAuthRequirement('not-a-provider' as never)).toBeNull();
  });
});
