/**
 * Declared agent-capability contract.
 *
 * Before this existed, host-surface capabilities were optional duck-typed
 * methods on `AIProvider` (`getSlashCommands?()`, `getSkills?()`) and callers
 * asked `typeof provider.getSkills === 'function'`. That made "this provider
 * never implemented it" indistinguishable from "this provider has none right
 * now": both produced an empty list, no error, and no compile failure. A
 * transport migration could silently drop a capability and nothing in the
 * system would ever say so — which is how #1251-#1254 shipped.
 *
 * Two properties make that class of bug loud instead of silent:
 *
 * 1. `AgentCapabilities` has no optional members, and
 *    `BUILTIN_AGENT_CAPABILITIES` is an exhaustive `Record<AIProviderType, …>`.
 *    Adding a capability breaks every provider entry until it says yes or no;
 *    adding a provider to `AI_PROVIDER_TYPES` breaks the record until it
 *    declares. There is no partial-with-defaults helper on purpose — a
 *    permissive default is exactly the hole this closes.
 * 2. Support is declared separately from the data. `slashCommands: false` with
 *    an empty list means "there is no mechanism, hide the affordance";
 *    `slashCommands: true` with an empty list means "supported, nothing to
 *    show yet" (e.g. the catalog arrives with the SDK init payload).
 *
 * Context reporting follows the same rule. Its three states were added only
 * after every built-in provider path was measured: cumulative token counts are
 * not a current-context snapshot, and no usage signal must hide the indicator
 * rather than render a lying 0% (#914).
 */

import type { AIProviderType } from './types';

/**
 * How the host compacts a session's context.
 *
 * - `'rpc'`: the provider implements `compactSession(sessionId)` against a real
 *   protocol call.
 * - `'slash-command'`: the agent itself interprets a `/compact` user turn.
 * - `'unsupported'`: neither. Sending `/compact` as prompt text reaches the
 *   model as literal words and silently does nothing (#1252), so the caller
 *   must hide the action rather than offer a no-op.
 */
export type CompactionSupport = 'rpc' | 'slash-command' | 'unsupported';

/**
 * How much context-usage information the provider can report honestly.
 *
 * - `'none'`: no measured usage signal; hide the indicator.
 * - `'token-counts'`: cumulative input/output counts only. These are useful in
 *   the tooltip, but cannot produce a current-context percentage.
 * - `'context-window'`: both the current context fill and its model-specific
 *   denominator are available, so a percentage is meaningful.
 */
export type ContextReportingSupport = 'none' | 'token-counts' | 'context-window';

export interface AgentCapabilities {
  /**
   * The provider can enumerate slash commands it will genuinely service, via
   * `getSlashCommands()`. This is about provider-*native* commands only —
   * workspace `.claude/commands` files are the AgentWorkflowService's business
   * and are surfaced regardless.
   */
  slashCommands: boolean;

  /** The provider can enumerate skills it can resolve, via `getSkills()`. */
  skills: boolean;

  compaction: CompactionSupport;

  contextReporting: ContextReportingSupport;
}

/**
 * Fail-closed declaration for any provider whose support is unknown (for
 * example, an extension contribution whose manifest says nothing).
 */
export const NO_AGENT_CAPABILITIES: AgentCapabilities = Object.freeze({
  slashCommands: false,
  skills: false,
  compaction: 'unsupported',
  contextReporting: 'none',
});

/**
 * Per-provider-type declarations for everything built in to Alran.
 */
export const BUILTIN_AGENT_CAPABILITIES: Readonly<Record<AIProviderType, AgentCapabilities>> = Object.freeze({
  // Alran Code sends `usage_update` with the current fill (`used`) and the
  // model's window (`size`), so a percentage is honest. Its `/`-commands are
  // advertised over ACP, but whether a prompt-text command is serviced has not
  // been verified, so no slash-command catalog or `/compact` is offered.
  'alran-code': {
    slashCommands: false,
    skills: false,
    compaction: 'unsupported',
    contextReporting: 'context-window',
  },
});

/**
 * Declaration for a provider id when no live instance is available (the `/`
 * typeahead runs before a session has started, and the compact affordance is
 * decided in the renderer). Unknown ids — extension-contributed agents, which
 * declare from their manifest via the extension bridge — fail closed.
 */
export function agentCapabilitiesForProviderType(providerType?: string | null): AgentCapabilities {
  if (!providerType) {
    return NO_AGENT_CAPABILITIES;
  }
  return (BUILTIN_AGENT_CAPABILITIES as Record<string, AgentCapabilities>)[providerType]
    ?? NO_AGENT_CAPABILITIES;
}

/**
 * Whether the provider's turns read `metadata.sessionDirective` (the frozen
 * system-prompt addition an extension sets when it creates a session, see
 * `providers/sessionDirective.ts`). Exhaustive for the same reason as
 * `BUILTIN_AGENT_CAPABILITIES`: a directive stored on a session whose provider
 * ignores it is silently lost.
 */
const BUILTIN_SESSION_DIRECTIVE_SUPPORT: Readonly<Record<AIProviderType, boolean>> = Object.freeze({
  'alran-code': true,
});

/** Unknown ids (extension-contributed agents) fail closed, like `agentCapabilitiesForProviderType`. */
export function providerAppliesSessionDirective(providerType?: string | null): boolean {
  if (!providerType) return false;
  return (BUILTIN_SESSION_DIRECTIVE_SUPPORT as Record<string, boolean>)[providerType] ?? false;
}
