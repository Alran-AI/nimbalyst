import { reservePromptAnswer } from './PromptAnswerReservation';
import { sessionInbox } from './sessionInboxService';
import { resolveProviderApiKey } from './resolveProviderApiKey';
import { SAVED_CREDENTIAL, withoutProviderConfigCredentials } from '../../../shared/providerCredentials';
import { getProviderCredentials } from '../credentials/providerCredentials';
/**
 * Main AI service that coordinates providers and sessions
 */

import { BrowserWindow, ipcMain } from 'electron';
import { execFile } from 'child_process';
import { promisify } from 'util';
import Store from '../../utils/privateSettingsStore';
import {
  isExtensionAgentProvider,
} from './providerResolution';
import {
  SessionManager,
  ProviderFactory,
  ModelRegistry,
  AIProvider,
  isAskUserQuestionProvider,
} from '@alran/runtime/ai/server';
import { getSessionStateManager } from '@alran/runtime/ai/server/SessionStateManager';
import { parseContextUsageMessage } from '@alran/runtime/ai/server/utils/contextUsage';
import { resolveEffortLevel, resolveThinkingMode } from '@alran/runtime/ai/server/effortLevels';
import type { SessionStore } from '@alran/runtime';
import {
  type DocumentContext,
  type Message,
  type ProviderConfig,
  type ToolHandler,
  type DiffArgs,
  type DiffResult,
  type AIProviderType,
  type SessionData,
} from '@alran/runtime/ai/server/types';
// MCP imports removed - no longer using MCP HTTP server
import { ToolExecutor, toolRegistry, BUILT_IN_TOOLS } from './tools';
import { getTerminalSessionManager } from '../TerminalSessionManager';
import { logger } from '../../utils/logger';
import { getSettingsService } from '../SettingsService';
import { subscribeProviderSettingsInvalidation } from './providerSettingsCacheInvalidation';
import { findWindowByWorkspace, createWindow, isAppQuitting } from '../../window/WindowManager';
import {AnalyticsService} from "../analytics/AnalyticsService.ts";
import {
  getAIProviderOverrides,
  getDefaultEffortLevel,
  getDefaultThinkingMode,
} from '../../utils/store';
import { getAIProviderOverridesWithWorktreeFallback } from '../../utils/aiSettingsMerge';
import { DocumentContextService } from '@alran/runtime';
import { getSyncProvider } from '../SyncManager';
import { publishContextUsage } from './publishContextUsage';
import { normalizeCodexProviderConfig, stripTransientProviderFields } from '@alran/runtime/ai/server/utils/modelConfigUtils';
import { resolveProjectPath } from '../../utils/workspaceDetection';
import { inferWorktreePathFromFilePath, inferWorktreePathFromCommand } from './worktreeInference';
import * as fs from 'fs';
import * as path from 'path';
import {
  safeSend,
} from './aiServiceUtils';
import { MessageStreamingHandler } from './MessageStreamingHandler';
import { shouldForceIdleOnCancel } from './sessionSettlePolicy';
import { HooklessAgentFileWatcher } from './HooklessAgentFileWatcher';
import { MobileSyncHandler } from './MobileSyncHandler';
import type { AIServiceContext } from './ipc/AIServiceContext';
import { scheduleMobileSettingsSync } from './mobileSettingsSync';
import { registerInitHandlers } from './ipc/registerInitHandlers';
import { registerSessionHandlers } from './ipc/registerSessionHandlers';
import { registerQueuedPromptHandlers } from './ipc/registerQueuedPromptHandlers';
import { registerInteractivePromptHandlers } from './ipc/registerInteractivePromptHandlers';
import { registerTurnControlHandlers } from './ipc/registerTurnControlHandlers';
import { registerSettingsHandlers } from './ipc/registerSettingsHandlers';
import { registerModelHandlers } from './ipc/registerModelHandlers';
import { registerProjectSettingsHandlers } from './ipc/registerProjectSettingsHandlers';
import { registerExtensionChatHandlers } from './ipc/registerExtensionChatHandlers';
import { SessionProcessingGuard, tryClaimAndDispatchNextQueuedPrompt } from './queuedPromptDispatcher';
import { AISessionsRepository } from '@alran/runtime/storage/repositories/AISessionsRepository';
import {
  QueueDriveService,
  type DriveOutcome,
  type DriveReason,
} from './QueueDriveService';
import { createWorkspaceWindowResolver } from './resolveWorkspaceWindow';
import { runQueueDriveAttempt } from './queueDriveAttempt';
import { wakeParentAfterChildSettle } from './wakeParentAfterChildSettle';
import { clearStuckRunningState } from './clearStuckRunningState';
import { publishQueuedPromptsToSync } from './queuedPromptSyncPublisher';
import { onWorkspaceWindowAvailable } from '../../window/workspaceWindowAvailability';
import { publishQueuedPromptClaim } from './queuedPromptClaimEvents';
import { hasLiveInteractivePrompt } from '../../mcp/tools/interactivePromptLiveness';
import { isCommitProposalInFlight } from '@alran/runtime/ai/server/commitProposalInFlight';
import { deferInterruptDuringCommit, deferUserSendNowDuringCommit } from './commitInterruptDeferral';
import {
  resolveProviderWorkflowCatalog,
  type ProviderWorkflowCatalog,
} from './providerWorkflowCatalog';

const execFileAsync = promisify(execFile);

/**
 * Catalogs that survive the provider instance that discovered them.
 *
 * The `/` typeahead runs before a session has a live provider, and a provider
 * whose catalog is only learned from a running agent has nothing to report at
 * that moment. The static cache each of them keeps lets the commands
 * a previous session discovered show up immediately.
 *
 * Registering here rather than branching per provider name keeps the next one a
 * single line; providers absent from the map have no pre-instance catalog and
 * fall through to an empty one.
 */
const CROSS_SESSION_WORKFLOW_CATALOGS: Partial<
  Record<AIProviderType, () => { commands: string[]; skills: string[] }>
> = {};


export interface InterruptCurrentTurnResult {
  success: boolean;
  error?: string;
  /** How the turn was stopped; absent when `success` is false. */
  method?: 'interrupt' | 'abort' | 'terminal-ctrl-c';
  /** True when the session was forced idle because no completion event could arrive. */
  forcedIdle?: boolean;
  /** #1682: held until the in-flight commit proposal call settles, then replayed. */
  deferred?: 'commit-in-flight';
}

export class AIService {
  private sessionManager: SessionManager;
  private settingsStore: Store<Record<string, unknown>> | null = null;
  private readonly analytics = AnalyticsService.getInstance();
  private cachedNormalizedProviderSettings: Record<string, any> | null = null;
  // Store reference to sendMessage handler for queue processing
  private sendMessageHandler: ((event: Electron.IpcMainInvokeEvent, message: string, documentContext?: DocumentContext, sessionId?: string, workspacePath?: string) => Promise<{ content: string }>) | null = null;
  // NOTE: Providers are now tracked per-session in ProviderFactory, not per-window
  // This allows multiple concurrent sessions in the same window (e.g., agent mode tabs)

  // Track queued prompt IDs currently being processed to prevent duplicate execution
  // This is a backup to the atomic database claim - catches cases where claim succeeds
  // but the same prompt ID is somehow passed to sendMessage twice
  private processingQueuedPromptIds = new Set<string>();

  // Per-session file watcher for agent providers without in-process edit
  // hooks, which includes Alran Code. See HooklessAgentFileWatcher.
  hooklessWatcher = new HooklessAgentFileWatcher();

  // Debounced tool call matching during active sessions.
  // After each tool execution is tracked, we schedule matchSession with a short delay
  // so file edits are linked to tool calls promptly (not just at session end).
  private matchDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Track sessions currently processing a queued prompt to prevent concurrent execution.
  // Without this, the completion handler and triggerQueueProcessing IPC can race,
  // each claiming a different prompt and sending both to the AI concurrently.
  // It is a Set of session ids plus an ownership lease, so a dispatch an interrupt
  // displaced cannot release the guard the priority prompt now holds (#1018).
  private sessionsProcessingQueue = new SessionProcessingGuard();

  // Service for preparing document context (transition detection, diff computation, etc.)
  private documentContextService = new DocumentContextService();

  // Owns the streaming send-message lifecycle (extracted from setupIpcHandlers).
  private streamingHandler: MessageStreamingHandler;

  // Mirrors queued prompts and session-control requests arriving over sync.
  private mobileSync: MobileSyncHandler;

  constructor(sessionStore: SessionStore) {
    logger.main.info('[AIService] Constructor called');
    this.sessionManager = new SessionManager(sessionStore);
    this.streamingHandler = new MessageStreamingHandler(this);

    // Set up persistence callback for DocumentContextService
    // Use AISessionsRepository directly since SessionManager doesn't have a generic updateMetadata
    this.documentContextService.setPersistCallback(async (sessionId, state) => {
      const { AISessionsRepository } = await import('@alran/runtime/storage/repositories/AISessionsRepository');
      await AISessionsRepository.updateMetadata(sessionId, {
        lastDocumentState: state,
      });
    });

    // Initialize mobile sync handler if sync is enabled
    this.mobileSync = new MobileSyncHandler({
      sessionManager: this.sessionManager,
      publishQueueStateToSync: (sessionId) => this.publishQueueStateToSync(sessionId),
      triggerQueuedPromptProcessingForSession: (sessionId, workspacePath, reason) =>
        this.triggerQueuedPromptProcessingForSession(sessionId, workspacePath, reason),
      requestQueueDrive: (sessionId, workspacePath, reason) =>
        this.requestQueueDrive(sessionId, workspacePath, reason),
    });
    this.mobileSync.initialize().catch(err => {
      logger.main.error('[AIService] mobile sync initialize threw:', err);
    });

    // Invalidate the normalized-provider-settings cache whenever a provider
    // config changes through the per-key SettingsService path (the renderer
    // settings panels use `settingsSet('ai.provider.<id>', ...)`). Without this,
    // toggling a provider off wrote enabled:false to disk
    // but `ai:getModels` kept serving the stale enabled:true snapshot until
    // restart. Mirrors the inline invalidation in the legacy ai:saveSettings
    // handler, including the mobile-picker refresh.
    subscribeProviderSettingsInvalidation(getSettingsService(), () => {
      this.cachedNormalizedProviderSettings = null;
      scheduleMobileSettingsSync();
    });

    // Initialize SessionStateManager with the database worker
    // Import dynamically to avoid circular dependencies
    import('../../database/PGLiteDatabaseWorker').then(({ database }) => {
      const stateManager = getSessionStateManager();
      stateManager.setDatabase(database);
    }).catch(err => {
      console.error('[AIService] Failed to initialize SessionStateManager:', err);
    });

    // Register built-in tools (which now includes file tools)
    for (const tool of BUILT_IN_TOOLS) {
      toolRegistry.register(tool);
    }

    // API keys must be explicitly set by the user in settings.
    // NEVER auto-import keys from process.env. A user's .env file with
    // ANTHROPIC_API_KEY was silently picked up, persisted into settings,
    // and used instead of their subscription — costing them $100+.
    this.setupIpcHandlers();

    // Clean up any empty messages from existing sessions on startup
    const cleaned = this.sessionManager.cleanupAllSessions();
    if (cleaned > 0) {
      console.log(`[AIService] Cleaned ${cleaned} empty messages from existing sessions on startup`);
    }
  }

  public async queuePromptForSession(
    sessionId: string,
    prompt: string,
    attachments?: any[],
    documentContext?: any
  ): Promise<{ id: string; prompt: string; createdAt: number }> {
    const { getQueuedPromptsStore } = await import('../RepositoryManager');
    const queueStore = getQueuedPromptsStore();
    const promptId = `meta-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const queuedDocumentContext = documentContext?.promptProvenance
      ? {
          ...documentContext,
          promptProvenance: {
            ...documentContext.promptProvenance,
            queuedPromptId: promptId,
          },
        }
      : documentContext;
    const created = await queueStore.create({
      id: promptId,
      sessionId,
      prompt,
      attachments,
      documentContext: queuedDocumentContext,
    });
    return { id: created.id, prompt: created.prompt, createdAt: created.createdAt };
  }

  /**
   * Resolves (and, when allowed, opens) the window a queued prompt needs.
   * Shared by the mobile sync path and the queue driver so a prompt from the
   * phone behaves the same whichever trigger delivered it (#962).
   */
  private readonly queueWindowResolver = createWorkspaceWindowResolver<Electron.BrowserWindow>({
    findWindow: (workspacePath) => findWindowByWorkspace(workspacePath),
    isDestroyed: (window) => window.isDestroyed(),
    workspaceExists: (workspacePath) => fs.existsSync(workspacePath),
    createWindow: (workspacePath) => createWindow(false, true, workspacePath),
    waitForLoad: (window) =>
      new Promise<void>((resolve) => {
        window.webContents.once('did-finish-load', () => resolve());
      }),
    isQuitting: () => isAppQuitting(),
    now: () => Date.now(),
    logInfo: (message) => logger.main.info(message),
    logWarn: (message) => logger.main.warn(message),
  });

  private queueDriveService: QueueDriveService | null = null;

  /**
   * The single owner of queued-prompt drainage. Every trigger — renderer,
   * mobile control message, mobile sync, FIFO continuation, boot recovery,
   * wakeup — funnels through this so a blocked attempt re-drives itself
   * instead of evaporating (#962).
   */
  /**
   * Make Cancel authoritative over session state.
   *
   * `provider.abort()` only unwinds a turn that is still in flight; once the
   * per-turn AbortController has been cleared it is a no-op. If the turn died
   * without a terminal transition (e.g. a Codex app-server RPC error yielded an
   * in-band error chunk and returned), SessionStateManager still holds
   * `running`, so the renderer's 15s processing reconcile puts the spinner back
   * a few seconds after every click. Clearing the state here means one click
   * always stops the session, whichever way the turn ended.
   */
  private async forceSessionIdleOnCancel(sessionId: string): Promise<void> {
    try {
      const stateManager = getSessionStateManager();
      if (!shouldForceIdleOnCancel(stateManager.getSessionState(sessionId))) return;
      await stateManager.interruptSession(sessionId);
    } catch (error) {
      logger.main.error(`[AIService] Failed to clear session state on cancel for ${sessionId}:`, error);
    }
  }

  private getQueueDrive(): QueueDriveService {
    if (!this.queueDriveService) {
      this.queueDriveService = new QueueDriveService({
        attempt: (input) => this.attemptQueueDrive(input),
        onWindowAvailable: (workspacePath, listener) =>
          onWorkspaceWindowAvailable((availablePath) => {
            if (availablePath === workspacePath) listener();
          }),
        onSessionIdle: (sessionId, listener) => {
          const stateManager = getSessionStateManager();
          const handler = (event: { sessionId: string }) => {
            if (event.sessionId === sessionId) listener();
          };
          // Only the three terminal transitions; subscribing to all seven
          // would register more listeners per deferred session for nothing.
          stateManager.on('session:completed', handler);
          stateManager.on('session:error', handler);
          stateManager.on('session:interrupted', handler);
          return () => {
            stateManager.removeListener('session:completed', handler);
            stateManager.removeListener('session:error', handler);
            stateManager.removeListener('session:interrupted', handler);
          };
        },
        logInfo: (message) => logger.main.info(message),
        logWarn: (message) => logger.main.warn(message),
        logError: (message, error) => logger.main.error(message, error),
      });
    }
    return this.queueDriveService;
  }

  /** Ask the driver to drain a session's queue. Fire-and-forget. */
  public requestQueueDrive(sessionId: string, workspacePath: string, reason: DriveReason): void {
    this.getQueueDrive().requestDrive(sessionId, workspacePath, reason);
  }

  /**
   * Mirror a session's remaining pending queue into the sync index. Must run
   * after every queue transition, or mobile keeps re-showing a prompt the
   * desktop already claimed — see queuedPromptSyncPublisher.ts (NIM-2402).
   */
  public async publishQueueStateToSync(sessionId: string): Promise<void> {
    await publishQueuedPromptsToSync(
      {
        listPending: async (id) => {
          const { getQueuedPromptsStore } = await import('../RepositoryManager');
          return getQueuedPromptsStore().listPending(id);
        },
        getSyncProvider,
        logWarn: (message) => logger.main.warn(message),
      },
      sessionId,
    );
  }

  /** Drain a session's queue and report what happened. */
  public driveQueuedPrompts(
    sessionId: string,
    workspacePath: string,
    reason: DriveReason,
  ): Promise<DriveOutcome> {
    return this.getQueueDrive().drive(sessionId, workspacePath, reason);
  }

  /**
   * One drive attempt. Returns a deferred outcome (never a discarded `false`)
   * so the driver can arm the matching wake condition.
   */
  private async attemptQueueDrive({
    sessionId,
    workspacePath,
    reason,
  }: {
    sessionId: string;
    workspacePath: string;
    reason: DriveReason;
  }): Promise<DriveOutcome> {
    const { getQueuedPromptsStore } = await import('../RepositoryManager');
    let queueStore: ReturnType<typeof getQueuedPromptsStore>;
    try {
      queueStore = getQueuedPromptsStore();
    } catch {
      return { kind: 'deferred', reason: 'db-not-ready' };
    }

    return runQueueDriveAttempt<Electron.BrowserWindow>(
      {
        listPendingIds: async (id) => (await queueStore.listPending(id)).map((row) => row.id),
        isChainActive: (id) => this.sessionsProcessingQueue.has(id),
        isSessionBusy: (id) => {
          const liveState = getSessionStateManager().getSessionState(id);
          return !!liveState && (liveState.status === 'running' || liveState.isStreaming);
        },
        isAwaitingUserInput: (id) =>
          getSessionStateManager().getSessionState(id)?.status === 'waiting_for_input'
          || hasLiveInteractivePrompt(id),
        isCommitProposalInFlight,
        resolveWindow: (path, allowAutoOpen) =>
          this.queueWindowResolver.resolve(path, { allowAutoOpen }),
        failAllPending: async (id, errorMessage) => {
          const failed = await queueStore.failAllPendingForSession(id, errorMessage);
          await this.publishQueueStateToSync(id);
          return failed;
        },
        dispatch: ({ sessionId: id, workspacePath: path, window, reason: driveReason }) =>
          this.tryDispatchNextQueuedPrompt(id, path, window, `queue-drive:${driveReason}`),
        logWarn: (message) => logger.main.warn(message),
      },
      { sessionId, workspacePath, reason },
    );
  }

  public async triggerQueuedPromptProcessingForSession(
    sessionId: string,
    workspacePath: string,
    reason: DriveReason = 'renderer-trigger',
  ): Promise<boolean> {
    const outcome = await this.driveQueuedPrompts(sessionId, workspacePath, reason);
    return outcome.kind === 'dispatched';
  }

  /**
   * Interrupt the current turn (graceful when possible) so queued prompts are
   * processed sooner. Providers that support a true mid-stream interrupt wrap
   * up cleanly; others fall back to abort() via the
   * BaseAIProvider default. Returns `method` so the caller can distinguish.
   *
   * Defensive cleanup runs before the interrupt: clear the in-memory
   * sessionsProcessingQueue guard and unwedge any rows stuck in 'executing' via
   * sweepExecutingForSession (delivery-aware -- already delivered prompts are
   * marked completed, not rolled back, so a follow-up queue drive doesn't
   * re-send the same input -- NIM-615).
   *
   * `userSendNow` marks the user's own send-now, which closes a commit
   * proposal still waiting on them instead of waiting for it (NIM-7642).
   * Meta-agent interrupts leave it unset.
   */
  public async interruptCurrentTurn(
    sessionId: string,
    options: { userSendNow?: boolean } = {},
  ): Promise<InterruptCurrentTurnResult> {
    if (!sessionId) {
      throw new Error('Session ID is required to interrupt');
    }

    const { AISessionsRepository } = await import('@alran/runtime/storage/repositories/AISessionsRepository');
    // #1682: an interrupt mid-commit makes the SDK report a rejection while the
    // commit lands. Hold it and replay the send-now once the call settles.
    const deferDuringCommit = options.userSendNow ? deferUserSendNowDuringCommit : deferInterruptDuringCommit;
    if (await deferDuringCommit(sessionId, {
      hasPendingPrompts: async (id) => (await (await import('../RepositoryManager')).getQueuedPromptsStore().listPending(id)).length > 0,
      interrupt: (id) => this.interruptCurrentTurn(id),
      drive: async (id) => {
        const row = await AISessionsRepository.get(id);
        const path = row?.worktreePath || row?.workspacePath;
        if (path) await this.driveQueuedPrompts(id, path, 'send-now');
      },
      logWarn: (message) => logger.main.warn(message),
    })) {
      return { success: false, deferred: 'commit-in-flight', error: 'A commit proposal is in progress; the interrupt runs when it settles.' };
    }
    const session = await AISessionsRepository.get(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    await sessionInbox.end(sessionInbox.current(sessionId), false).catch(err => logger.main.error('[AIService] Inbox retirement failed during interruption:', err));
    const provider = ProviderFactory.getProvider(session.provider as AIProviderType, sessionId);
    if (!provider) {
      return { success: false, error: 'No active provider for session' };
    }

    this.sessionsProcessingQueue.delete(sessionId);
    try {
      const { getQueuedPromptsStore } = await import('../RepositoryManager');
      const queueStore = getQueuedPromptsStore();
      const { completed, failed, rolledBack } = await queueStore.sweepExecutingForSession(sessionId);
      if (completed > 0 || failed > 0 || rolledBack > 0) {
        logger.main.info(
          `[AIService] interruptCurrentTurn: swept session ${sessionId} -- ${completed} answered marked completed, ${failed} delivered-but-unanswered marked failed, ${rolledBack} undelivered rolled back`
        );
        await this.publishQueueStateToSync(sessionId);
      }
    } catch (sweepErr) {
      logger.main.error('[AIService] interruptCurrentTurn: sweepExecutingForSession failed:', sweepErr);
    }

    const result = await provider.interruptCurrentTurn();
    logger.main.info(`[AIService] Interrupted current turn for session ${sessionId} (method=${result.method})`);

    // A session stuck at running/streaming with no turn behind it -- because
    // there never was one, or because `method: 'abort'` just destroyed it --
    // would otherwise defer the follow-up queue drive on a `session:completed`
    // that can never arrive (NIM-2434, NIM-2512).
    const stateManager = getSessionStateManager();
    const forcedIdle = await clearStuckRunningState(
      {
        getSessionState: (id) => stateManager.getSessionState(id),
        interruptSession: (id) => stateManager.interruptSession(id),
        logWarn: (message) => logger.main.warn(message),
      },
      { sessionId, hadActiveTurn: result.hadActiveTurn, method: result.method },
    );

    return { success: true, method: result.method, forcedIdle };
  }

  public async respondToInteractivePrompt(params: {
    sessionId: string;
    promptId: string;
    promptType: 'permission_request' | 'ask_user_question_request' | 'exit_plan_mode_request';
    response: any;
    respondedBy?: 'desktop' | 'mobile';
  }): Promise<{ success: boolean; error?: string }> {
    const { sessionId, promptId, promptType, response, respondedBy = 'desktop' } = params;
    const { AISessionsRepository } = await import('@alran/runtime/storage/repositories/AISessionsRepository');
    const { database } = await import('../../database/PGLiteDatabaseWorker');
    const session = await AISessionsRepository.get(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    if (promptType === 'permission_request' || promptType === 'ask_user_question_request') {
      const answer = promptType === 'permission_request' ? response : { answers: response.answers ?? response, cancelled: response.cancelled === true };
      if (!reservePromptAnswer(sessionId, promptType === 'permission_request' ? 'permission' : 'question', promptId, answer)) return { success: false, error: 'This prompt was already answered or delivery is unknown.' };
    }

    let responseContent: Record<string, unknown>;
    if (promptType === 'permission_request') {
      responseContent = {
        type: 'permission_response',
        requestId: promptId,
        decision: response.decision,
        scope: response.scope,
        respondedAt: Date.now(),
        respondedBy,
      };
    } else if (promptType === 'ask_user_question_request') {
      responseContent = {
        type: 'ask_user_question_response',
        questionId: promptId,
        answers: response.answers || response,
        cancelled: response.cancelled || false,
        respondedAt: Date.now(),
        respondedBy,
      };
    } else {
      responseContent = {
        type: 'exit_plan_mode_response',
        requestId: promptId,
        approved: response.approved,
        clearContext: response.clearContext,
        feedback: response.feedback,
        respondedAt: Date.now(),
        respondedBy,
      };
    }

    await database.query(
      `INSERT INTO ai_agent_messages (session_id, source, direction, content, created_at, hidden)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [sessionId, 'alran', 'output', JSON.stringify(responseContent), new Date(), false]
    );

    if (promptType === 'permission_request') {
      const provider = ProviderFactory.getProvider(session.provider as AIProviderType, sessionId);
      if (!provider) {
        return { success: false, error: 'Provider not found' };
      }
      if (typeof (provider as any).resolveToolPermission !== 'function') {
        return { success: false, error: 'Provider does not support tool permission responses' };
      }
      (provider as any).resolveToolPermission(promptId, response, sessionId, respondedBy);
      return { success: true };
    }

    if (promptType === 'ask_user_question_request') {
      const provider = ProviderFactory.getProvider(session.provider as AIProviderType, sessionId);
      const resolved = provider && isAskUserQuestionProvider(provider)
        ? provider.resolveAskUserQuestion(promptId, response.answers || response, sessionId, respondedBy)
        : false;

      const { rows: askRequestRows } = await database.query<{ id: string }>(
        `SELECT id
         FROM ai_agent_messages
         WHERE session_id = $1
           AND content LIKE '%"type":"ask_user_question_request"%'
           AND content LIKE $2
         LIMIT 1`,
        [sessionId, `%"questionId":"${promptId}"%`]
      );
      const hasPersistedQuestionRequest = askRequestRows.length > 0;

      const askUserQuestionChannel = `ask-user-question-response:${sessionId}:${promptId}`;
      const hasAskUserQuestionWaiter = ipcMain.listenerCount(askUserQuestionChannel) > 0;
      if (hasAskUserQuestionWaiter) {
        ipcMain.emit(askUserQuestionChannel, {} as any, {
          questionId: promptId,
          answers: response.answers || response,
          cancelled: response.cancelled || false,
          respondedBy,
          sessionId,
        });
      }

      const sessionFallbackChannel = `ask-user-question:${sessionId}`;
      const hasSessionFallbackWaiter = ipcMain.listenerCount(sessionFallbackChannel) > 0;
      if (hasSessionFallbackWaiter) {
        ipcMain.emit(sessionFallbackChannel, {} as any, {
          questionId: promptId,
          answers: response.answers || response,
          cancelled: response.cancelled || false,
          respondedBy,
          sessionId,
        });
      }

      return resolved || hasAskUserQuestionWaiter || hasSessionFallbackWaiter || hasPersistedQuestionRequest
        ? { success: true }
        : { success: false, error: 'Question not found' };
    }

    const provider = ProviderFactory.getProvider(session.provider as AIProviderType, sessionId);
    if (!provider) {
      return { success: false, error: 'Provider not found' };
    }

    if (typeof (provider as any).resolveExitPlanModeConfirmation !== 'function') {
      return { success: false, error: 'Provider does not support ExitPlanMode responses' };
    }

    (provider as any).resolveExitPlanModeConfirmation(promptId, response, sessionId, respondedBy);
    if (response.approved) {
      await AISessionsRepository.updateMetadata(sessionId, { mode: 'agent' });
    }
    return { success: true };
  }

  private getSettingsStore(): Store<Record<string, unknown>> {
    if (!this.settingsStore) {
      this.settingsStore = new Store<Record<string, unknown>>({
        name: 'ai-settings',
        schema: {
          defaultProvider: {
            type: 'string',
            default: 'alran-code'
          },
          apiKeys: {
            type: 'object',
            default: {}
          },
          providerSettings: {
            type: 'object',
            default: {
              'alran-code': {
                // Allow-all: an empty list shows whatever Alran Code offers.
                models: []
              }
            }
          },
          showToolCalls: {
            type: 'boolean',
            default: false  // Hidden by default, developer mode only
          },
          chatShowToolCalls: {
            type: 'boolean',
            default: true  // User-facing chat toggle; defaults true to preserve current UX
          },
          aiDebugLogging: {
            type: 'boolean',
            default: false  // Hidden by default, developer mode only
          }
        }
      });
    }
    return this.settingsStore;
  }

  /**
   * Get API key for a provider, considering project-level overrides.
   * Project-specific API keys take precedence over global keys.
   */
  private getApiKeyForProvider(provider: string, workspacePath?: string): string | undefined {
    const settings = this.getNormalizedProviderSettings() as any;
    return resolveProviderApiKey(getProviderCredentials(), provider, workspacePath,
      undefined, isExtensionAgentProvider(provider));
  }

  /**
   * Compute document transition and diff by comparing incoming content with stored state.
   * The renderer always sends full content - we compute optimization here on the backend.
   *
   * @param documentContext - The context received from renderer (always full content)
   * @param sessionId - The session ID for looking up last document state
   * @returns Context with transition info and optional diff for prompt optimization
   */

  /**
   * Check if a provider is enabled for a workspace, considering project-level overrides.
   */
  private isProviderEnabledForWorkspace(provider: string, workspacePath?: string): boolean {
    const providerSettings = this.getSettingsStore().get('providerSettings', {}) as any;

    // Alran Code is the only harness and is always enabled; anything else is
    // off unless explicitly enabled.
    const globalEnabled = provider === 'alran-code'
      ? true
      : providerSettings[provider]?.enabled ?? false;

    // Check for project-level override
    if (workspacePath) {
      const overrides = getAIProviderOverrides(workspacePath);
      if (overrides?.providers?.[provider]?.enabled !== undefined) {
        return overrides.providers[provider].enabled;
      }
    }

    return globalEnabled;
  }

  private async continueQueuedPromptChain(
    sessionId: string,
    workspacePath: string,
    targetWindow: Electron.BrowserWindow | null,
    source: string
  ): Promise<void> {
    const liveWindow =
      targetWindow && !targetWindow.isDestroyed()
        ? targetWindow
        : findWindowByWorkspace(workspacePath);
    if (!liveWindow || liveWindow.isDestroyed()) {
      logger.main.info(`[AIService] ${source}: no live window available to continue queued prompts for session ${sessionId}`);
      // Hand off instead of dropping the chain — the driver opens or waits for
      // a window and drives the remaining rows (#962).
      this.requestQueueDrive(sessionId, workspacePath, 'fifo-continuation');
      return;
    }

    const { getQueuedPromptsStore } = await import('../RepositoryManager');
    const queueStore = getQueuedPromptsStore();
    const pendingPrompts = await queueStore.listPending(sessionId);

    if (pendingPrompts.length === 0) {
      return;
    }

    logger.main.info(
      `[AIService] ${source}: ${pendingPrompts.length} pending prompts remain for session ${sessionId}, triggering next`
    );
    const dispatched = await this.processQueuedPrompt(sessionId, workspacePath, liveWindow);
    if (!dispatched) {
      this.requestQueueDrive(sessionId, workspacePath, 'fifo-continuation');
    }
  }

  public async tryDispatchNextQueuedPrompt(
    sessionId: string,
    workspacePath: string,
    targetWindow: Electron.BrowserWindow | null,
    source: string,
  ): Promise<boolean> {
    const { getQueuedPromptsStore } = await import('../RepositoryManager');
    const queueStore = getQueuedPromptsStore();

    // Captures whether the just-settled child chain ended in 'error' so the
    // meta-agent wakeup (onAfterSettled) can skip re-driving the parent for a
    // dead child. endSession (in onChainSettled, which runs before onAfterSettled)
    // evicts the child from the state manager, so its terminal status must be
    // read in onChainSettled before that happens.
    let settledChildErrored = false;

    return tryClaimAndDispatchNextQueuedPrompt({
      continueQueuedPromptChain: (nextSessionId, nextWorkspacePath, nextTargetWindow, nextSource) =>
        this.continueQueuedPromptChain(nextSessionId, nextWorkspacePath, nextTargetWindow, nextSource),
      logError: (message, error) => logger.main.error(message, error),
      logInfo: (message) => logger.main.info(message),
      resolveLiveWindow: findWindowByWorkspace,
      resolveSessionTitle: async (id) => (await AISessionsRepository.get(id))?.title ?? undefined,
      onAfterSettled: async () => {
        try {
          const { AISessionsRepository } = await import('@alran/runtime/storage/repositories/AISessionsRepository');
          await wakeParentAfterChildSettle({
            childSessionId: sessionId,
            source,
            settledChildErrored,
            getSession: (id) => AISessionsRepository.get(id),
            getSessionStatus: (id) => getSessionStateManager().getSessionState(id)?.status,
            requestQueueDrive: (id, path) => this.requestQueueDrive(id, path, 'meta-agent'),
            logInfo: (message) => logger.main.info(message),
          });
        } catch (metaErr) {
          logger.main.error(`[AIService] ${source}: error checking meta-agent wakeup:`, metaErr);
        }
      },
      onChainSettled: async ({ sessionId: settledSessionId, source: settledSource }) => {
        // The completion handler in MessageStreamingHandler deferred endSession
        // because processingSet still contained this session while the inner
        // sendMessage was running. Now that the chain has fully drained, mark
        // the session idle and stop its file watcher.
        const stateManager = getSessionStateManager();
        // Capture the child's terminal status BEFORE endSession evicts it from
        // the state manager, so onAfterSettled can avoid waking the parent for a
        // child that just failed. getSessionState reads the in-memory map, which
        // endSession clears on the next line.
        settledChildErrored = stateManager.getSessionState(settledSessionId)?.status === 'error';
        logger.main.info(`[AIService] ${settledSource}: chain settled for session ${settledSessionId}, ending session`);
        await stateManager.endSession(settledSessionId);
        this.hooklessWatcher.scheduleStop(settledSessionId, 500);
      },
      onPromptClaimed: ({ sessionId: claimedSessionId, promptId }) => {
        publishQueuedPromptClaim({ sessionId: claimedSessionId, promptId });
        targetWindow?.webContents.send('ai:promptClaimed', {
          sessionId: claimedSessionId,
          promptId,
        });
        // The claimed row leaves the queue mobile sees; the publisher never throws.
        void this.publishQueueStateToSync(claimedSessionId);
      },
      processingSet: this.sessionsProcessingQueue,
      queueStore,
      sendMessageHandler: this.sendMessageHandler,
      sessionId,
      source,
      startSession: ({ sessionId: activeSessionId, workspacePath: activeWorkspacePath }) =>
        getSessionStateManager().startSession({
          sessionId: activeSessionId,
          workspacePath: activeWorkspacePath,
        }),
      targetWindow,
      workspacePath,
    });
  }

  /**
   * Process the next queued prompt for a session.
   * Called from mobile sync handler to ensure prompts are processed even when session isn't open.
   * Also used by the ai:triggerQueueProcessing IPC handler.
   */
  private async processQueuedPrompt(sessionId: string, workspacePath: string, targetWindow: Electron.BrowserWindow): Promise<boolean> {
    return this.tryDispatchNextQueuedPrompt(
      sessionId,
      workspacePath,
      targetWindow,
      'processQueuedPrompt',
    );
  }


  private async getProviderForSession(session: SessionData): Promise<AIProvider | null> {
    const providerType = session.provider as AIProviderType;

    // Try to get existing provider first
    let provider = ProviderFactory.getProvider(providerType, session.id);

    // If no existing provider, create one
    if (!provider) {
      logger.main.info('[AIService] Creating new provider for session:', session.id, 'type:', providerType);
      try {
        provider = ProviderFactory.createProvider(providerType, session.id);
      } catch (error) {
        logger.main.error('[AIService] Failed to create provider:', providerType, error);
        return null;
      }
    }

    // NOTE: Message sync is handled automatically by SyncedAgentMessagesStore

    return provider;
  }

  private getProviderWorkflowCatalog(request: {
    sessionId?: string;
    provider?: string | null;
  }): ProviderWorkflowCatalog {
    // Absent an explicit provider, probe the agent providers for a live
    // instance on this session; the first one that exists tells us the type.
    const providerCandidates = request.provider
      ? [request.provider]
      : ['alran-code'];

    let instance: AIProvider | undefined;
    let resolvedType: string | null = request.provider ?? null;
    if (request.sessionId) {
      for (const providerType of providerCandidates) {
        instance = ProviderFactory.getProvider(providerType as AIProviderType, request.sessionId) ?? undefined;
        if (instance) {
          resolvedType = providerType;
          break;
        }
      }
    }
    // Callers that name no provider are asking about the default one.
    const effectiveType = resolvedType ?? 'alran-code';

    return resolveProviderWorkflowCatalog(effectiveType, {
      instance,
      cachedCatalog: CROSS_SESSION_WORKFLOW_CATALOGS[effectiveType as AIProviderType],
    });
  }

  /**
   * The seam the `ipc/register*Handlers` modules bind to. Built as an object
   * literal (not a cast) so TypeScript checks it for completeness — a member
   * dropped or misnamed while handlers move out of `setupIpcHandlers` becomes
   * a compile error instead of a runtime failure in a rarely-exercised handler.
   *
   * Methods are wrapped in arrows rather than bound, so `this` stays correct
   * and the wrapper reads the current field on every call.
   */
  private buildIpcContext(): AIServiceContext {
    return {
      sessionManager: this.sessionManager,
      analytics: this.analytics,
      // Same value the field was just assigned. Taken from the source so the
      // context's non-null type holds without a narrowing assertion.
      sendMessageHandler: this.streamingHandler.handle,
      sessionsProcessingQueue: this.sessionsProcessingQueue,
      documentContextService: this.documentContextService,
      streamingHandler: this.streamingHandler,
      hooklessWatcher: this.hooklessWatcher,

      getSettingsStore: () => this.getSettingsStore(),
      getApiKeyForProvider: (provider, workspacePath) => this.getApiKeyForProvider(provider, workspacePath),
      getProviderSetting: (provider, key) => this.getProviderSetting(provider, key),
      getNormalizedProviderSettings: () => this.getNormalizedProviderSettings(),
      normalizeProviderSettings: (providerSettings) => this.normalizeProviderSettings(providerSettings),
      invalidateNormalizedProviderSettingsCache: () => {
        this.cachedNormalizedProviderSettings = null;
      },
      isProviderEnabledForWorkspace: (provider, workspacePath) => this.isProviderEnabledForWorkspace(provider, workspacePath),
      getProviderWorkflowCatalog: (request) => this.getProviderWorkflowCatalog(request),
      maskApiKey: (key) => this.maskApiKey(key),
      maskApiKeys: (keys) => this.maskApiKeys(keys),

      publishQueueStateToSync: (sessionId) => this.publishQueueStateToSync(sessionId),
      driveQueuedPrompts: (sessionId, workspacePath, reason) => this.driveQueuedPrompts(sessionId, workspacePath, reason),
      forceSessionIdleOnCancel: (sessionId) => this.forceSessionIdleOnCancel(sessionId),
      interruptCurrentTurn: (sessionId, options) => this.interruptCurrentTurn(sessionId, options),

      createToolHandler: (webContents, documentContext, sessionId, workspaceId) =>
        this.createToolHandler(webContents, documentContext, sessionId, workspaceId),
      advanceDiffBaseline: (sessionId, filePath, content) => this.advanceDiffBaseline(sessionId, filePath, content),
    };
  }

  private setupIpcHandlers() {
    // Send message to AI -- delegated to MessageStreamingHandler.
    // Stored on this.sendMessageHandler so queue processing and other paths can
    // re-invoke it. Assigned before the context is built so `ctx` captures the
    // real handler rather than the null it holds at construction time.
    this.sendMessageHandler = this.streamingHandler.handle;

    const ctx = this.buildIpcContext();

    registerInitHandlers(ctx);
    registerSessionHandlers(ctx);
    registerQueuedPromptHandlers(ctx);
    registerInteractivePromptHandlers(ctx);
    registerTurnControlHandlers(ctx);
    registerSettingsHandlers(ctx);
    registerModelHandlers(ctx);
    registerProjectSettingsHandlers(ctx);
    registerExtensionChatHandlers(ctx);
  }

  private createToolHandler(webContents: Electron.WebContents, documentContext?: DocumentContext, sessionId?: string, workspaceId?: string): ToolHandler {
    const executor = new ToolExecutor(webContents, sessionId, workspaceId);

    // Capture targetFilePath from documentContext at message-send time
    // This prevents race conditions if user switches tabs while waiting for AI response
    const targetFilePath = documentContext?.filePath;

    const handler: ToolHandler = {
      applyDiff: async (args: DiffArgs): Promise<DiffResult> => {
        console.log(`[AIService] applyDiff called, targetFilePath from closure:`, targetFilePath);
        return executor.applyDiff({ ...args, targetFilePath });
      },
      streamContent: async (args: unknown): Promise<unknown> => {
        console.log(`[AIService] streamContent called, targetFilePath from closure:`, targetFilePath);
        return executor.streamContent({ ...(args as any), targetFilePath });
      },
      executeTool: async (name: string, args: unknown): Promise<unknown> => {
        // For tools that need targetFilePath, inject it from the closure
        if (name === 'streamContent' || name === 'applyDiff') {
          return executor.executeTool(name, { ...(args as any), targetFilePath });
        }
        return executor.executeTool(name, args);
      }
    };
    return handler;
  }

  private getNormalizedProviderSettings(): Record<string, any> {
    if (this.cachedNormalizedProviderSettings) {
      return this.cachedNormalizedProviderSettings;
    }
    const providerSettings = this.getSettingsStore().get('providerSettings', {}) as Record<string, any>;
    const normalized = this.normalizeProviderSettings(providerSettings);
    if (normalized !== providerSettings) {
      this.getSettingsStore().set('providerSettings', normalized);
    }
    this.cachedNormalizedProviderSettings = withoutProviderConfigCredentials(normalized);
    return this.cachedNormalizedProviderSettings;
  }

  private normalizeProviderSettings(providerSettings: Record<string, any>): Record<string, any> {
    return normalizeCodexProviderConfig(
      stripTransientProviderFields(providerSettings)
    );
  }

  private getProviderSetting(provider: string, key: string): any {
    const providerSettings = this.getNormalizedProviderSettings() as any;
    return providerSettings[provider]?.[key];
  }

  private maskApiKey(key: string): string {
    return key ? SAVED_CREDENTIAL : '';
  }

  private maskApiKeys(keys: Record<string, string>): Record<string, string> {
    const masked: Record<string, string> = {};
    for (const [provider, key] of Object.entries(keys)) {
      masked[provider] = provider === 'lmstudio_url' ? key : this.maskApiKey(key);
    }
    return masked;
  }

  private inferWorktreePathFromFilePath(workspacePath: string, filePath: string): string | null {
    return inferWorktreePathFromFilePath(workspacePath, filePath);
  }

  private inferWorktreePathFromCommand(command: string | undefined, workspacePath: string): string | null {
    return inferWorktreePathFromCommand(command, workspacePath);
  }

  /**
   * Advance the FileSnapshotCache baseline for a file after a diff is accepted/rejected.
   * This ensures subsequent AI edits use the post-review content as the diff baseline,
   * preventing "baseline drift" where already-accepted changes reappear in future diffs.
   */
  advanceDiffBaseline(sessionId: string, filePath: string, content: string): void {
    this.hooklessWatcher.advanceDiffBaseline(sessionId, filePath, content);
  }

  private async adoptWorktreeForSession(
    session: SessionData,
    worktreePath: string,
    event: Electron.IpcMainInvokeEvent
  ): Promise<void> {
    if (!worktreePath || session.worktreePath === worktreePath) {
      return;
    }

    const worktreeProjectPath = resolveProjectPath(worktreePath);
    const { AISessionsRepository } = await import('@alran/runtime/storage/repositories/AISessionsRepository');
    await AISessionsRepository.updateMetadata(session.id, {
      worktreePath,
      worktreeProjectPath,
    });

    session.worktreePath = worktreePath;
    session.worktreeProjectPath = worktreeProjectPath;
    await this.hooklessWatcher.ensureForSession(session.id, worktreePath);

    logger.main.info('[AIService] Adopted worktree path for session:', {
      sessionId: session.id,
      worktreePath,
      worktreeProjectPath,
    });
  }

  public destroy() {
    try {
      // Clean up all providers with error handling
      ProviderFactory.destroyAll();
    } catch (error) {
      console.error('[AIService] Error destroying providers:', error);
      // Continue destruction even if providers fail
    }

    // Stop all watchers + clear scheduled-stop timers
    this.hooklessWatcher.destroy();

    // Clear any pending match debounce timers
    for (const timer of this.matchDebounceTimers.values()) {
      clearTimeout(timer);
    }
    this.matchDebounceTimers.clear();

  }

  // ============================================================================
  // Extension Chat Completion helpers
  // ============================================================================

}
