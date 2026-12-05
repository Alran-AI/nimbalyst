/**
 * Per-session registry of `alran_tool_result` tool_use_ids already persisted
 * for an interactive prompt (AskUserQuestion, PromptForUserInput).
 *
 * An Alran Code prompt result can have two writers: the MCP interactive-prompt
 * settle (synthetic write when the member answers) and a supersede that closes
 * the question when a newer turn starts. The writers mark the id the instant
 * they write, so the other can skip it instead of giving the question two
 * results, independent of DB commit timing.
 *
 * Dependency-free so the MCP-tools layer and the AI service layer can both
 * import it without a cycle.
 */

const seenToolResultIdsBySession = new Map<string, Set<string>>();

/** The session's seen-set, created on first access. */
export function getSeenToolResultIds(sessionId: string): Set<string> {
  let set = seenToolResultIdsBySession.get(sessionId);
  if (!set) {
    set = new Set<string>();
    seenToolResultIdsBySession.set(sessionId, set);
  }
  return set;
}

/** Mark a tool_use_id as persisted for this session (no-op for empty ids). */
export function markToolResultPersisted(sessionId: string, toolUseId: string | undefined): void {
  if (!sessionId || !toolUseId) return;
  getSeenToolResultIds(sessionId).add(toolUseId);
}
