/**
 * Declared file-tracking contract per provider.
 *
 * Two decisions used to be hardcoded string comparisons against a single
 * provider id, in the middle of the streaming handler:
 *
 * ```ts
 * if (providerName !== 'openai-codex') return 'fuzzy';
 * const isOpenCodeEdit = OPENCODE_EDIT_TOOLS.includes(name) && session.provider === 'opencode';
 * const isCodexAcpEdit = CODEX_ACP_EDIT_TOOLS.includes(name) && session.provider === 'openai-codex-acp';
 * ```
 *
 * Both shapes grow one branch per provider, and both were already wrong in the
 * same way: `'disabled'` attribution reads as a Codex privilege when it is
 * simply what any provider earns by reporting authoritative structured file
 * changes. Adding a provider to `AI_PROVIDER_TYPES` now breaks these exhaustive
 * records until the provider says, in one place, what it can actually report.
 */

import type { AIProviderType } from './types';

/**
 * How well a provider reports the files it changed.
 *
 * - `'structured'`: the transport emits an authoritative change item carrying
 *   the path plus a diff (or old/new text), with moves and deletes
 *   distinguishable from writes. Filesystem-watcher attribution is redundant
 *   and must be switched off so it cannot contradict the real data.
 * - `'tool-args'`: no change item, but edits arrive as tool calls whose
 *   arguments name the path before the write lands. Good enough for a pre-edit
 *   baseline; the watcher still runs to catch edits made any other way
 *   (shell commands, sub-agents).
 * - `'none'`: nothing usable. The watcher is the only source, and every
 *   attribution is inferred.
 */
export type FileChangeFidelity = 'structured' | 'tool-args' | 'none';

/**
 * Whether filesystem-watcher events may be attributed to a session.
 *
 * `'disabled'` is not a statement about the watcher's quality — it means the
 * provider already reports the truth, so guessing on top of it can only add
 * disagreement.
 */
export type WorkspaceFileAttributionMode = 'fuzzy' | 'disabled' | 'shell-window';

export function attributionModeForFileChangeFidelity(
  fidelity: FileChangeFidelity,
): WorkspaceFileAttributionMode {
  return fidelity === 'structured' ? 'disabled' : 'fuzzy';
}

/**
 * Providers whose shell commands are bracketed by in-process pre/post hooks.
 * They use `'shell-window'`: path tools keep their exact rows, Bash edits are
 * linked only from the hook window (`claudeShellTracking.ts`), and neither the
 * fuzzy watcher matcher nor the command-text scraper writes rows for them.
 * Overlapping windows abstain instead of guessing (decided 2026-11-20).
 *
 * Empty: Alran Code runs its shell commands out of process, so the host has
 * no hooks around them and it stays on the fuzzy watcher.
 */
const SHELL_WINDOW_PROVIDERS: ReadonlySet<string> = new Set<string>();

/**
 * Attribution mode for a provider, given its fidelity. `shellWindowAvailable`
 * is false when the host has no shell tracker; the provider then keeps the
 * fuzzy watcher rather than losing Bash attribution altogether.
 */
export function attributionModeForProvider(
  providerType: string | null | undefined,
  fidelity: FileChangeFidelity,
  shellWindowAvailable: boolean,
): WorkspaceFileAttributionMode {
  const mode = attributionModeForFileChangeFidelity(fidelity);
  if (mode === 'fuzzy' && shellWindowAvailable && providerType && SHELL_WINDOW_PROVIDERS.has(providerType)) {
    return 'shell-window';
  }
  return mode;
}

/**
 * The best fidelity each provider type can reach.
 *
 * A provider whose fidelity depends on which transport is active declares its
 * *best* case here and narrows at runtime via `getFileChangeFidelity()` —
 * `OpenAICodexProvider` reports `'tool-args'` when it is running the legacy SDK
 * transport, which has no `fileChange` item.
 *
 * Chat providers have no file-editing tools of their own, so they report
 * `'none'` rather than pretending otherwise.
 */
export const BUILTIN_FILE_CHANGE_FIDELITY: Readonly<Record<AIProviderType, FileChangeFidelity>> =
  Object.freeze({
    // Alran Code's edit updates carry exact `{type:'diff', path, oldText,
    // newText}` blocks, but deletes and moves happen inside `bash`, so the
    // workspace watcher must stay on.
    'alran-code': 'tool-args',
  });

/**
 * Tool names that mean "this provider is about to write a file", keyed by
 * provider.
 *
 * These drive the pre-edit snapshot that gives a diff its baseline, so the
 * list must name the tool as the *provider* spells it — vocabularies differ
 * per agent and cross-talk between them would tag the wrong file. A provider
 * with `'none'` fidelity has no such tool to name.
 */
export const PROVIDER_EDIT_TOOL_NAMES: Readonly<Record<AIProviderType, readonly string[]>> =
  Object.freeze({
    // Host names: the record mapper turns Alran Code's `write` and `edit` into
    // `Write` and `Edit` before the call is announced.
    'alran-code': Object.freeze(['Write', 'Edit']),
  });

/**
 * Whether `toolName` is a file-writing tool for `providerType`.
 *
 * Unknown provider ids (extension-contributed agents) answer `false`: they get
 * no `HooklessAgentFileWatcher` either, so there is no baseline to snapshot.
 */
export function isProviderEditTool(
  providerType: string | null | undefined,
  toolName: string | null | undefined,
): boolean {
  if (!providerType || !toolName) return false;
  const names = (PROVIDER_EDIT_TOOL_NAMES as Record<string, readonly string[]>)[providerType];
  return names?.includes(toolName) ?? false;
}

/**
 * Declared fidelity for a provider id when no live instance is available — the
 * attribution policy is set before the provider is constructed.
 */
export function fileChangeFidelityForProviderType(
  providerType: string | null | undefined,
): FileChangeFidelity {
  if (!providerType) return 'none';
  return (BUILTIN_FILE_CHANGE_FIDELITY as Record<string, FileChangeFidelity>)[providerType]
    ?? 'none';
}
