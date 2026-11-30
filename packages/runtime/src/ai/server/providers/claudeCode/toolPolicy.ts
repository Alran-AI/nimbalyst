/**
 * Tool policy constants for Claude Code provider.
 *
 * Keeping these lists centralized avoids burying policy data inside
 * large control-flow methods.
 *
 * Note: Planning mode tool restrictions are handled natively by the SDK
 * via `permissionMode: 'plan'`. No manual tool filtering is needed.
 */

// Internal Alran MCP tools that are auto-allowed (no permission prompt):
// they are display-only or confirm within their own widget, and the SDK's
// canUseTool path otherwise falls through to a dialog handler that has no UI for
// alran-owned tools — the Promise never resolves and the SDK surfaces "user
// cancelled MCP tool call" (issue #236, the kanban board appearing broken).
// Tool names follow the consolidated topology (mcp__<server>__<tool>).
export const INTERNAL_MCP_TOOLS: readonly string[] = [
  // Core (`alran`); some schemas defer through ToolSearch.
  'mcp__alran__update_session_meta',
  'mcp__alran__capture_editor_screenshot',
  'mcp__alran__display_to_user',
  'mcp__alran__get_session_edited_files',
  'mcp__alran__developer_git_commit_proposal',
  // git_log is served by the built-in Developer Tools extension, so it carries
  // the extension prefix (not core). Read-only → safe to auto-allow.
  'mcp__alran-developer__developer_git_log',
  // Situational (`alran-situational`) — voice.
  'mcp__alran-situational__voice_agent_speak',
  'mcp__alran-situational__voice_agent_stop',
  // Trackers (`alran-trackers`).
  'mcp__alran-trackers__tracker_list',
  'mcp__alran-trackers__tracker_ready',
  'mcp__alran-trackers__work_radar',
  'mcp__alran-trackers__tracker_get',
  'mcp__alran-trackers__tracker_list_types',
  'mcp__alran-trackers__tracker_create',
  'mcp__alran-trackers__tracker_update',
  'mcp__alran-trackers__tracker_link_session',
  'mcp__alran-trackers__tracker_unlink_session',
  'mcp__alran-trackers__tracker_link_file',
  'mcp__alran-trackers__tracker_add_comment',
  'mcp__alran-trackers__tracker_define_type',
  'mcp__alran-trackers__tracker_delete_type',
  // Host (`alran-host`) — session-context reads.
  'mcp__alran-host__get_session_summary',
  'mcp__alran-host__get_session_result',
  'mcp__alran-host__get_workstream_overview',
  'mcp__alran-host__list_recent_sessions',
  'mcp__alran-host__get_workstream_edited_files',
  // Run Manager (built-in developer-mode extension, server `alran-run`).
  // These act only on targets already in the project's `.alran/run.json`.
  // `run_configure` is deliberately absent: it defines a command that will
  // execute, so it stays on the normal permission path.
  'mcp__alran-run__run_list',
  'mcp__alran-run__run_start',
  'mcp__alran-run__run_stop',
  'mcp__alran-run__run_restart',
  'mcp__alran-run__run_logs',
];

export const TEAM_TOOLS: readonly string[] = [
  'SendMessage',
  'TaskCreate',
  'TaskList',
  'TaskUpdate',
  'TaskGet',
  'TeamCreate',
  'TeamDelete',
  'TeammateTool',
  'TodoRead',
  'TodoWrite',
];

/**
 * SDK-native tools that are executed by the Claude Code SDK itself (not by Alran).
 * AskUserQuestion is included because we handle it in canUseTool (user input, not local execution).
 * This list is the single source of truth — used for tool_use logging and tool_result logging.
 */
export const SDK_NATIVE_TOOLS: readonly string[] = [
  'Read', 'Write', 'Edit', 'MultiEdit',
  'Glob', 'Grep', 'LS',
  'Bash',
  'WebFetch', 'WebSearch',
  'Task', 'Agent',  // Agent is the renamed Task tool (SDK 0.2.x+)
  'TaskOutput', 'TaskStop', 'ExitPlanMode', 'AskUserQuestion',
  'EnterPlanMode', 'EnterWorktree', 'ExitWorktree', 'Skill',
  'NotebookRead', 'NotebookEdit',
  'TodoRead', 'TodoWrite',
  'ToolSearch',
  // Task management tools (SDK-internal)
  'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList',
  // Agent Teams tools (SDK-internal, executed by CLI subprocess)
  'TeammateTool', 'SendMessage', 'TeamCreate', 'TeamDelete',
  // Claude Code 2.1.116+ additions (CLI-native, do NOT route through our toolHandler)
  'Monitor', 'PushNotification', 'RemoteTrigger',
  'CronCreate', 'CronDelete', 'CronList',
  'ListMcpResources', 'ListMcpResourcesTool',
  'ReadMcpResource', 'ReadMcpResourceTool',
  'Config', 'Mcp',
  // claude-agent-sdk 0.3.x additions (CLI-native multi-agent orchestration)
  'Workflow', 'REPL',
];

/**
 * Tools the CLI emits as tool_use but Alran services handle as a side effect
 * inside this provider (see the `tool_use` switch). Their tool_result from the CLI
 * is informational only -- routing them through `this.toolHandler` would throw
 * "Unknown tool", so we treat them like SDK_NATIVE_TOOLS for the warn/route check.
 */
export const ALRAN_HANDLED_TOOLS: readonly string[] = [
  'ScheduleWakeup',
];

/**
 * Native tools a meta-agent session must not call. SDK_NATIVE_TOOLS lags the
 * CLI, so the SDK's own BUILTIN_TOOL_NAMES is unioned in; otherwise built-ins
 * added after our list (PowerShell, LSP, Artifact, ...) stay callable (NIM-7668).
 */
export function metaAgentBlockedNativeTools(
  allowedTools: readonly string[],
  sdkBuiltinTools: readonly string[],
): string[] {
  const open = new Set([...allowedTools, ...ALRAN_HANDLED_TOOLS]);
  return [...new Set([...SDK_NATIVE_TOOLS, ...sdkBuiltinTools])].filter(t => !open.has(t));
}
