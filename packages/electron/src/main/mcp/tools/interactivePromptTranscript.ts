/**
 * Synthetic transcript rows that make MCP interactive-prompt widgets render for
 * Alran Code sessions (first built for the external Claude CLI, NIM-806).
 *
 * Why this exists
 * ---------------
 * In the Agent-SDK / Codex paths, an interactive tool call (AskUserQuestion,
 * PromptForUserInput, …) reaches the transcript because the provider streams the
 * assistant `tool_use` block into `ai_agent_messages`; the transcript parser
 * projects it into a `tool_call_started` canonical event and the durable-prompt
 * widget renders from it.
 *
 * Alran Code is an external process talking to our in-process MCP server. Its
 * ACP `tool_call` id is not the MCP request id the prompt widget answers on, so
 * when the model calls `mcp__alran__AskUserQuestion` the handler blocks and
 * nothing renders an answerable widget. We close that gap by persisting
 * `alran_tool_use` / `alran_tool_result` rows keyed by the MCP request id.
 *
 * Contract (must match `AlranCodeRawParser`):
 *   - `alran_tool_use`  → `parseAlranToolUse` reads `name` (→ toolName),
 *     `input` (→ arguments), `id` (→ providerToolCallId). The widget reads
 *     `toolCall.arguments` for its prompt and `toolCall.providerToolCallId` as
 *     the answer-channel key, so `id` MUST equal the MCP handler's response-id.
 *   - `alran_tool_result` → `parseToolResult` reads `tool_use_id`, `result`,
 *     `is_error`, producing the `tool_call_completed` that clears the widget.
 *
 * Scope guard: see `needsSyntheticPromptRows`.
 */

import { AgentMessagesRepository, AISessionsRepository } from "@alran/runtime";
import { markToolResultPersisted } from "../../services/ai/toolResultSeen";

/** JSON content for a synthetic `alran_tool_use` row (see contract above). */
export function buildInteractivePromptToolUseContent(args: {
  toolUseId: string;
  toolName: string;
  input: unknown;
}): string {
  return JSON.stringify({
    type: "alran_tool_use",
    id: args.toolUseId,
    name: args.toolName,
    input: args.input ?? {},
  });
}

/** JSON content for a synthetic `alran_tool_result` row (see contract above). */
export function buildInteractivePromptToolResultContent(args: {
  toolUseId: string;
  result: unknown;
  isError?: boolean;
}): string {
  return JSON.stringify({
    type: "alran_tool_result",
    tool_use_id: args.toolUseId,
    result:
      typeof args.result === "string"
        ? args.result
        : JSON.stringify(args.result),
    is_error: args.isError ?? false,
  });
}

/**
 * True when the session's agent is Alran Code, whose MCP tool calls the host
 * cannot tie to a streamed tool_use. Best-effort: returns false if the session
 * can't be loaded (callers then skip the write).
 */
export async function needsSyntheticPromptRows(
  sessionId: string | undefined,
): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const session = await AISessionsRepository.get(sessionId);
    return session?.provider === "alran-code";
  } catch {
    return false;
  }
}

/**
 * Persist the synthetic `tool_use` row so the interactive-prompt widget renders
 * for an Alran Code session. Best-effort; logs and continues on failure.
 */
export async function persistInteractivePromptToolUse(args: {
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: unknown;
  createdAt?: Date;
  /** Row source. Defaults to Alran Code. */
  source?: string;
}): Promise<void> {
  try {
    await AgentMessagesRepository.create({
      sessionId: args.sessionId,
      source: args.source ?? "alran-code",
      direction: "output",
      content: buildInteractivePromptToolUseContent(args),
      hidden: false,
      createdAt: args.createdAt ?? new Date(),
    });
  } catch (err) {
    console.warn(
      "[MCP Server] Failed to persist synthetic interactive-prompt tool_use:",
      err,
    );
  }
}

/**
 * Persist the synthetic `tool_result` row so the widget transitions out of its
 * pending state. Best-effort.
 */
export async function persistInteractivePromptToolResult(args: {
  sessionId: string;
  toolUseId: string;
  result: unknown;
  isError?: boolean;
  createdAt?: Date;
  /** Row source. Defaults to Alran Code. */
  source?: string;
}): Promise<void> {
  // Mark before the await so a concurrent supersede skips its own write.
  markToolResultPersisted(args.sessionId, args.toolUseId);
  try {
    await AgentMessagesRepository.create({
      sessionId: args.sessionId,
      source: args.source ?? "alran-code",
      direction: "output",
      content: buildInteractivePromptToolResultContent(args),
      hidden: false,
      createdAt: args.createdAt ?? new Date(),
    });
  } catch (err) {
    console.warn(
      "[MCP Server] Failed to persist synthetic interactive-prompt tool_result:",
      err,
    );
  }
}
