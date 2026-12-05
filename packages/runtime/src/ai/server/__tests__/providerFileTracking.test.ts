// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { AI_PROVIDER_TYPES } from '../types';
import {
  BUILTIN_FILE_CHANGE_FIDELITY,
  PROVIDER_EDIT_TOOL_NAMES,
  attributionModeForFileChangeFidelity,
  attributionModeForProvider,
  fileChangeFidelityForProviderType,
  isProviderEditTool,
} from '../providerFileTracking';

describe('providerFileTracking', () => {
  it('declares fidelity and edit tools for every provider type', () => {
    // The records are exhaustive by type, but a provider added with a
    // placeholder value would still compile. Assert the values are real.
    for (const provider of AI_PROVIDER_TYPES) {
      expect(BUILTIN_FILE_CHANGE_FIDELITY[provider]).toMatch(/^(structured|tool-args|none)$/);
      expect(Array.isArray(PROVIDER_EDIT_TOOL_NAMES[provider])).toBe(true);
    }
  });

  it('only disables watcher attribution for structured file changes', () => {
    expect(attributionModeForFileChangeFidelity('structured')).toBe('disabled');
    expect(attributionModeForFileChangeFidelity('tool-args')).toBe('fuzzy');
    expect(attributionModeForFileChangeFidelity('none')).toBe('fuzzy');
  });

  it('keeps the workspace watcher on for Alran Code, whose deletes and moves run inside bash', () => {
    expect(fileChangeFidelityForProviderType('alran-code')).toBe('tool-args');
    expect(attributionModeForProvider('alran-code', 'tool-args', true)).toBe('fuzzy');
  });

  it('snapshots before Alran Code\'s write and edit tools, named as the host announces them', () => {
    expect(isProviderEditTool('alran-code', 'Write')).toBe(true);
    expect(isProviderEditTool('alran-code', 'Edit')).toBe(true);
    expect(isProviderEditTool('alran-code', 'Bash')).toBe(false);
    // The native names never reach this check: the mapper renames them first.
    expect(isProviderEditTool('alran-code', 'write')).toBe(false);
  });

  it('fails closed for providers and tools it does not know', () => {
    expect(isProviderEditTool('some-extension-agent', 'Write')).toBe(false);
    expect(isProviderEditTool(null, 'Write')).toBe(false);
    expect(isProviderEditTool('alran-code', undefined)).toBe(false);
    expect(fileChangeFidelityForProviderType('some-extension-agent')).toBe('none');
    expect(fileChangeFidelityForProviderType(null)).toBe('none');
  });
});
