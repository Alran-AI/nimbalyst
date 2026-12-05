/**
 * Alran Code ACP protocol adapter.
 *
 * Runs `alran acp` (Alran Code over the Agent Client Protocol, stdio) as one
 * long-lived child per provider and speaks ACP v1 through the official client
 * SDK. In the browser build the child runs inside the member's host-instance
 * sandbox, on the project's working copy.
 *
 * Alran Code exposes its settings as ACP session config options (captured
 * against Alran Code 1.3.0):
 *
 * - `model`: a select whose values look like `m:alran:Alran-Werk:v:thinking`.
 * - `permissionMode`: `default` (Ask), `auto`, `bypassPermissions` (Full access).
 * - modes: `default` and `plan`.
 *
 * Instructions from the host go in a leading text block: Alran Code reports
 * `promptCapabilities.embeddedContext: false`, so a `resource` block would be
 * outside what it accepts.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { Readable, Writable } from 'stream';
import {
  ClientSideConnection,
  RequestError,
  ndJsonStream,
} from '@agentclientprotocol/sdk';
import type {
  CancelNotification,
  McpServer,
  PermissionOption,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
  ToolCallUpdate,
  Usage,
} from '@agentclientprotocol/sdk';
import {
  alranCodeHostToolName,
  mapAlranCodeAcpSessionUpdate,
  readAlranCodeACPUpdateEnvelope,
  readAlranCodeToolName,
} from './headless/AlranCodeRecordMapper';
export {
  mapAlranCodeAcpSessionUpdate,
  readAlranCodeACPUpdateEnvelope,
} from './headless/AlranCodeRecordMapper';
import { scrubProviderApiKeys } from '../providerApiKeyScrub';
import type {
  AgentProtocol,
  MCPServerConfig,
  ProtocolEvent,
  ProtocolMessage,
  ProtocolSession,
  SessionOptions,
} from './ProtocolInterface';
import type { ToolPermissionScope } from '../providers/ProviderPermissionMixin';

const PLATFORM = 'alran-code-acp';
const DEFAULT_ARGS = ['acp'];
const STDERR_TAIL_LIMIT = 64 * 1024;

export const ALRAN_CODE_MODEL_OPTION = 'model';
export const ALRAN_CODE_PERMISSION_OPTION = 'permissionMode';
export const ALRAN_CODE_PLAN_MODE = 'plan';
export const ALRAN_CODE_DEFAULT_MODE = 'default';

type ACPClientConnection = InstanceType<typeof ClientSideConnection>;

export interface AlranCodePermissionDecision {
  decision: 'allow' | 'deny';
  scope: ToolPermissionScope;
}

export interface AlranCodePermissionRequest {
  requestId: string;
  /** Provider-side ACP session id. */
  sessionId: string;
  /** Host session id used by Alran's permission persistence/UI. */
  alranSessionId?: string;
  workspacePath: string;
  permissionsPath?: string;
  toolName: string;
  providerToolName: string;
  toolTitle: string;
  toolKind?: string | null;
  toolInput?: unknown;
  toolCall: ToolCallUpdate;
  options: PermissionOption[];
  signal: AbortSignal;
}

export interface AlranCodeACPProtocolDeps {
  spawnProcess?: typeof spawn;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  onPermissionRequest?: (
    request: AlranCodePermissionRequest,
  ) => Promise<AlranCodePermissionDecision>;
}

interface AlranCodeSessionRaw extends Record<string, unknown> {
  workspacePath: string;
  options: SessionOptions;
}

/**
 * What was handed to Alran Code for one ACP session id. MCP servers are
 * delivered once, at `session/new` or `session/load`, so the count reported to
 * the host comes from here and not from a later re-resolution.
 */
interface AlranCodeSessionState {
  deliveredMcpServerCount: number;
  configOptions: SessionConfigOption[];
  modes: SessionModeState | null;
}

interface ActiveTurnState {
  sessionId: string;
  alranSessionId?: string;
  workspacePath: string;
  permissionsPath?: string;
  signal: AbortSignal;
  queue: AsyncEventQueue<ProtocolEvent>;
  /** Native tool name and kind per tool call id, from the opening `tool_call`. */
  toolNames: Map<string, { name?: string; kind?: string }>;
  /** Tool call ids already announced to the host (each is announced once). */
  announced: Set<string>;
}

class AsyncEventQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private done = false;

  push(item: T): void {
    if (this.done) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  finish(): void {
    if (this.done) return;
    this.done = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ value: undefined as T, done: true });
    }
  }

  async next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      return { value: this.items.shift() as T, done: false };
    }
    if (this.done) {
      return { value: undefined as T, done: true };
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

export class AlranCodeACPProtocol implements AgentProtocol {
  readonly platform = PLATFORM;

  private readonly spawnProcess: typeof spawn;
  private readonly commandWasInjected: boolean;
  private command: string;
  private readonly args: string[];
  private extraEnv: Record<string, string>;
  private readonly onPermissionRequest?: AlranCodeACPProtocolDeps['onPermissionRequest'];

  private childProcess: ChildProcessWithoutNullStreams | null = null;
  private connection: ACPClientConnection | null = null;
  private initializationPromise: Promise<void> | null = null;
  private processExitError: Error | null = null;
  private destroying = false;
  private readonly sessionStates = new Map<string, AlranCodeSessionState>();
  private readonly activeTurns = new Map<string, ActiveTurnState>();

  constructor(deps?: AlranCodeACPProtocolDeps) {
    this.spawnProcess = deps?.spawnProcess ?? spawn;
    this.commandWasInjected = deps?.command !== undefined;
    this.command = deps?.command ?? 'alran';
    this.args = deps?.args ?? DEFAULT_ARGS;
    this.extraEnv = deps?.env ?? {};
    this.onPermissionRequest = deps?.onPermissionRequest;
  }

  setExecutablePath(executablePath: string): void {
    if (!this.commandWasInjected) this.command = executablePath;
  }

  setProcessEnv(env: Record<string, string> | null): void {
    this.extraEnv = env ?? {};
  }

  async createSession(options: SessionOptions): Promise<ProtocolSession> {
    const connection = await this.getConnection();
    const mcpServers = convertAlranCodeMcpServers(options.mcpServers);
    const cwd = await resolveCwd(options.workspacePath);
    let result;
    try {
      result = await connection.newSession({ cwd, mcpServers });
    } catch (error) {
      throw new Error(`Failed to create Alran Code session: ${this.formatError(error)}`);
    }

    const state: AlranCodeSessionState = {
      deliveredMcpServerCount: mcpServers.length,
      configOptions: result.configOptions ?? [],
      modes: result.modes ?? null,
    };
    this.sessionStates.set(result.sessionId, state);
    const appliedModel = await this.applySessionSettings(result.sessionId, options, state);
    return this.buildSession(result.sessionId, options, cwd, state, appliedModel);
  }

  async resumeSession(sessionId: string, options: SessionOptions): Promise<ProtocolSession> {
    const connection = await this.getConnection();
    const cwd = await resolveCwd(options.workspacePath);

    let state = this.sessionStates.get(sessionId);
    if (!state) {
      const mcpServers = convertAlranCodeMcpServers(options.mcpServers);
      let result;
      try {
        result = await connection.loadSession({ sessionId, cwd, mcpServers });
      } catch (error) {
        // Never mint a replacement: the host persisted this id, and a new one
        // would orphan the existing Alran Code history.
        throw new Error(
          `Failed to load Alran Code session "${sessionId}": ${this.formatError(error)}`,
        );
      }
      state = {
        deliveredMcpServerCount: mcpServers.length,
        configOptions: result?.configOptions ?? [],
        modes: result?.modes ?? null,
      };
      this.sessionStates.set(sessionId, state);
    }

    const appliedModel = await this.applySessionSettings(sessionId, options, state);
    return this.buildSession(sessionId, options, cwd, state, appliedModel);
  }

  async forkSession(_sessionId: string, options: SessionOptions): Promise<ProtocolSession> {
    return this.createSession(options);
  }

  /** End a session Alran Code holds (`session/close`; it advertises the capability). */
  async closeSession(sessionId: string): Promise<void> {
    this.sessionStates.delete(sessionId);
    if (!this.connection) return;
    try {
      await this.connection.closeSession({ sessionId });
    } catch {
      // The session stays listed in Alran Code's history; nothing else depends on it.
    }
  }

  /** The config options Alran Code offered for a live session (model list, permission modes). */
  getSessionConfigOptions(sessionId: string): SessionConfigOption[] {
    return this.sessionStates.get(sessionId)?.configOptions ?? [];
  }

  /**
   * Put the requested model and permission mode onto the ACP session.
   *
   * Only values Alran Code offered are sent: an unknown value is a JSON-RPC
   * error that would otherwise abort the turn. Returns the model the session is
   * actually on, so the host reports what ran rather than what was asked for.
   */
  private async applySessionSettings(
    sessionId: string,
    options: SessionOptions,
    state: AlranCodeSessionState,
  ): Promise<string | undefined> {
    const wantedModel = options.model ? bareAlranCodeModelId(options.model) : undefined;
    const model = await this.setConfigOption(sessionId, state, ALRAN_CODE_MODEL_OPTION, wantedModel);
    await this.setConfigOption(
      sessionId,
      state,
      ALRAN_CODE_PERMISSION_OPTION,
      alranCodePermissionModeFor(options.permissionMode),
    );
    return model;
  }

  private async setConfigOption(
    sessionId: string,
    state: AlranCodeSessionState,
    configId: string,
    wanted: string | undefined,
  ): Promise<string | undefined> {
    const option = state.configOptions.find((candidate) => candidate.id === configId);
    const current = readSelectCurrentValue(option);
    if (!option || !wanted || wanted === current) return current;
    if (!readSelectValues(option).includes(wanted)) return current;

    try {
      const response = await this.connection?.setSessionConfigOption({
        sessionId,
        configId,
        value: wanted,
      });
      if (response?.configOptions) state.configOptions = response.configOptions;
      else setSelectCurrentValue(option, wanted);
    } catch {
      // Losing the setting must not lose the turn; report what is live.
      return current;
    }
    return readSelectCurrentValue(state.configOptions.find((candidate) => candidate.id === configId));
  }

  private async applyTurnMode(sessionId: string, mode: ProtocolMessage['mode']): Promise<void> {
    const state = this.sessionStates.get(sessionId);
    const modes = state?.modes;
    if (!modes) return;
    const wanted = mode === 'planning' ? ALRAN_CODE_PLAN_MODE : ALRAN_CODE_DEFAULT_MODE;
    if (modes.currentModeId === wanted) return;
    if (!modes.availableModes.some((candidate) => candidate.id === wanted)) return;
    await this.connection?.setSessionMode({ sessionId, modeId: wanted });
    modes.currentModeId = wanted;
  }

  async *sendMessage(
    session: ProtocolSession,
    message: ProtocolMessage,
  ): AsyncIterable<ProtocolEvent> {
    const connection = await this.getConnection();
    const raw = session.raw as AlranCodeSessionRaw | undefined;
    const workspacePath = raw?.workspacePath;
    if (!workspacePath) {
      yield { type: 'error', error: 'Alran Code session is missing its workspace path.' };
      return;
    }

    const queue = new AsyncEventQueue<ProtocolEvent>();
    const signal = message.abortSignal ?? new AbortController().signal;
    const turn: ActiveTurnState = {
      sessionId: session.id,
      alranSessionId: message.sessionId,
      workspacePath,
      permissionsPath: typeof raw.options.raw?.permissionsPath === 'string'
        ? raw.options.raw.permissionsPath
        : undefined,
      signal,
      queue,
      toolNames: new Map(),
      announced: new Set(),
    };
    this.activeTurns.set(session.id, turn);

    const abortHandler = () => void this.cancelPrompt(session.id);
    signal.addEventListener('abort', abortHandler, { once: true });

    const promptTask = (async () => {
      try {
        await this.applyTurnMode(session.id, message.mode);
        const response = await connection.prompt({
          sessionId: session.id,
          prompt: buildAlranCodePromptBlocks(message.content, raw.options.systemPrompt),
        });

        queue.push({
          type: 'raw_event',
          metadata: {
            rawEvent: { type: 'session/prompt_result', sessionId: session.id, response },
          },
        });

        const usage = normalizeAlranCodeUsage(response);
        queue.push({
          type: 'complete',
          content: '',
          ...(usage ? { usage } : {}),
          metadata: { stopReason: response.stopReason },
        });
      } catch (error) {
        if (!signal.aborted) {
          queue.push({ type: 'error', error: this.formatError(error) });
        }
      } finally {
        signal.removeEventListener('abort', abortHandler);
        this.activeTurns.delete(session.id);
        queue.finish();
      }
    })();

    try {
      while (true) {
        const next = await queue.next();
        if (next.done) break;
        yield next.value;
      }
    } finally {
      await promptTask;
    }
  }

  abortSession(session: ProtocolSession): void {
    void this.cancelPrompt(session.id);
  }

  cleanupSession(session: ProtocolSession): void {
    this.activeTurns.delete(session.id);
    this.sessionStates.delete(session.id);
  }

  destroy(): void {
    this.destroying = true;
    for (const turn of this.activeTurns.values()) turn.queue.finish();
    this.activeTurns.clear();
    this.sessionStates.clear();
    this.childProcess?.kill();
    this.childProcess = null;
    this.connection = null;
    this.initializationPromise = null;
    this.destroying = false;
  }

  private buildSession(
    sessionId: string,
    options: SessionOptions,
    workspacePath: string,
    state: AlranCodeSessionState,
    appliedModel: string | undefined,
  ): ProtocolSession {
    return {
      id: sessionId,
      platform: PLATFORM,
      deliveredMcpServerCount: state.deliveredMcpServerCount,
      ...(appliedModel ? { appliedModel: `alran-code:${appliedModel}` } : {}),
      raw: { workspacePath, options } satisfies AlranCodeSessionRaw,
    };
  }

  private async getConnection(): Promise<ACPClientConnection> {
    if (this.connection) return this.connection;
    if (!this.initializationPromise) {
      this.initializationPromise = this.initializeConnection();
    }
    await this.initializationPromise;
    if (!this.connection) {
      throw new Error('Failed to start Alran Code');
    }
    return this.connection;
  }

  private async initializeConnection(): Promise<void> {
    this.processExitError = null;
    // Scrub after the merge: a deleted key in `extraEnv` cannot mask the same
    // key inherited from `process.env`.
    const child = this.spawnProcess(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: scrubProviderApiKeys({ ...process.env, ...this.extraEnv }),
      cwd: process.cwd(),
    });
    this.childProcess = child;

    let stderrTail = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-STDERR_TAIL_LIMIT);
    });
    child.once('error', (error) => {
      this.processExitError = error;
    });
    child.once('exit', (code, signal) => {
      const exitReason = code !== null
        ? `Alran Code exited with code ${code}`
        : `Alran Code exited with signal ${signal ?? 'unknown'}`;
      this.processExitError = new Error(
        stderrTail.trim() ? `${exitReason}\nstderr: ${stderrTail.trim()}` : exitReason,
      );
      this.childProcess = null;
      this.connection = null;
      this.initializationPromise = null;
      // A replacement process knows none of the sessions this one held, so the
      // next turn must load them again.
      this.sessionStates.clear();
      if (!this.destroying) {
        for (const turn of this.activeTurns.values()) {
          turn.queue.push({ type: 'error', error: this.processExitError.message });
          turn.queue.finish();
        }
        this.activeTurns.clear();
      }
    });

    const stream = ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    const connection = new ClientSideConnection(
      () => ({
        requestPermission: (params: RequestPermissionRequest) =>
          this.handlePermissionRequest(params),
        sessionUpdate: (params: SessionNotification) => {
          this.handleSessionUpdate(params);
          return Promise.resolve();
        },
        extMethod: (method: string) => Promise.reject(RequestError.methodNotFound(method)),
        extNotification: (method: string, params: Record<string, unknown>) => {
          this.handleExtensionNotification(method, params);
          return Promise.resolve();
        },
      }),
      stream,
    );
    this.connection = connection;

    try {
      await connection.initialize({
        protocolVersion: 1,
        clientInfo: { name: 'alran', version: '1.0.0' },
        clientCapabilities: {},
      });
    } catch (error) {
      const detail = this.formatError(this.processExitError ?? error);
      this.destroy();
      throw new Error(`Failed to start Alran Code ("${this.command}"): ${detail}`);
    }
  }

  private handleSessionUpdate(params: SessionNotification): void {
    const turn = this.activeTurns.get(params.sessionId);
    if (!turn) return;

    const update = enrichToolCallUpdate(
      params.update as unknown as Record<string, unknown>,
      turn.toolNames,
    );
    const rawEvent = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { ...params, update },
    };
    turn.queue.push({ type: 'raw_event', metadata: { rawEvent } });

    const envelope = readAlranCodeACPUpdateEnvelope(rawEvent);
    if (!envelope) return;
    for (const event of mapAlranCodeAcpSessionUpdate(envelope, turn.workspacePath, path.resolve)) {
      if (event.type === 'tool_call' && event.toolCall?.id) {
        if (turn.announced.has(event.toolCall.id)) continue;
        turn.announced.add(event.toolCall.id);
      }
      turn.queue.push(event);
    }
  }

  private async handlePermissionRequest(
    params: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    const turn = this.activeTurns.get(params.sessionId);
    const known = turn?.toolNames.get(params.toolCall.toolCallId);
    const providerToolName = readAlranCodeToolName({
      ...(known ?? {}),
      ...(params.toolCall as unknown as Record<string, unknown>),
    }) ?? 'unknown';
    const toolName = alranCodeHostToolName(providerToolName);

    turn?.queue.push({
      type: 'raw_event',
      metadata: {
        rawEvent: { type: 'session/request_permission', sessionId: params.sessionId, request: params },
      },
    });

    if (!turn || !this.onPermissionRequest) {
      return { outcome: { outcome: 'cancelled' } };
    }

    const decision = await this.onPermissionRequest({
      requestId: params.toolCall.toolCallId,
      sessionId: params.sessionId,
      alranSessionId: turn.alranSessionId,
      workspacePath: turn.workspacePath,
      permissionsPath: turn.permissionsPath,
      toolName,
      providerToolName,
      toolTitle: params.toolCall.title ?? toolName,
      toolKind: params.toolCall.kind,
      toolInput: params.toolCall.rawInput,
      toolCall: params.toolCall,
      options: params.options,
      signal: turn.signal,
    });
    const selected = selectPermissionOption(params.options, decision);
    return selected
      ? { outcome: { outcome: 'selected', optionId: selected.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }

  /**
   * Alran Code's own notifications (`alran/session/*`: queue, goal, delegation,
   * output rate). They are persisted with the turn for audit; the host has no
   * surface for them yet.
   */
  private handleExtensionNotification(method: string, params: Record<string, unknown>): void {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined;
    const turn = sessionId ? this.activeTurns.get(sessionId) : undefined;
    turn?.queue.push({
      type: 'raw_event',
      metadata: { rawEvent: { type: method, sessionId, notification: params } },
    });
  }

  private async cancelPrompt(sessionId: string): Promise<void> {
    if (!this.connection) return;
    const payload: CancelNotification = { sessionId };
    try {
      await this.connection.cancel(payload);
    } catch {
      // Best-effort cancellation only.
    }
  }

  private formatError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/not authenticated|not logged in|unauthorized|session is not valid|sign in/i.test(message)) {
      return 'Alran Code is not signed in to the Ottili Platform. Sign in again, then retry.';
    }
    if (/ENOENT|spawn/i.test(message)) {
      return 'Alran Code was not found in this workspace.';
    }
    return message;
  }
}

/**
 * Copy the native tool name and kind from the opening `tool_call` into every
 * later `tool_call_update` of the same id, which Alran Code sends without them.
 * The returned object is what gets persisted, so replay sees complete frames.
 */
export function enrichToolCallUpdate(
  update: Record<string, unknown>,
  toolNames: Map<string, { name?: string; kind?: string }>,
): Record<string, unknown> {
  const id = typeof update.toolCallId === 'string' ? update.toolCallId : undefined;
  if (!id) return update;
  if (update.sessionUpdate === 'tool_call') {
    toolNames.set(id, {
      name: readAlranCodeToolName(update),
      kind: typeof update.kind === 'string' ? update.kind : undefined,
    });
    return update;
  }
  if (update.sessionUpdate !== 'tool_call_update') return update;
  const known = toolNames.get(id);
  if (!known) return update;
  return {
    ...update,
    ...(update.name === undefined && known.name ? { name: known.name } : {}),
    ...(update.kind === undefined && known.kind ? { kind: known.kind } : {}),
  };
}

export function buildAlranCodePromptBlocks(
  content: string,
  systemPrompt?: string,
): Array<{ type: 'text'; text: string }> {
  const prompt: Array<{ type: 'text'; text: string }> = [];
  if (systemPrompt) {
    prompt.push({ type: 'text', text: `<alran-instructions>\n${systemPrompt}\n</alran-instructions>` });
  }
  prompt.push({ type: 'text', text: content });
  return prompt;
}

/** The host's workspace trust mode, as an Alran Code `permissionMode` value. */
export function alranCodePermissionModeFor(hostMode: string | undefined | null): string {
  return hostMode === 'bypass-all' ? 'bypassPermissions' : 'default';
}

export function convertAlranCodeMcpServers(
  mcpServers?: Record<string, MCPServerConfig>,
): McpServer[] {
  if (!mcpServers) return [];

  const converted: McpServer[] = [];
  for (const [name, config] of Object.entries(mcpServers)) {
    const record = config as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url : undefined;
    if (url) {
      const transport = String(record.type ?? record.transport ?? 'http').toLowerCase();
      const headers = Object.entries(
        (record.headers ?? record.http_headers ?? {}) as Record<string, string>,
      ).map(([headerName, value]) => ({ name: headerName, value }));
      converted.push({
        type: transport === 'sse' ? 'sse' : 'http',
        name,
        url,
        headers,
      } as McpServer);
      continue;
    }

    if (typeof config.command !== 'string' || !config.command) continue;
    converted.push({
      name,
      command: config.command,
      args: config.args ?? [],
      env: Object.entries(config.env ?? {})
        .filter(([, value]) => typeof value === 'string')
        .map(([envName, value]) => ({ name: envName, value })),
    });
  }
  return converted;
}

function selectPermissionOption(
  options: PermissionOption[],
  decision: AlranCodePermissionDecision,
): PermissionOption | undefined {
  const preferredKinds = decision.decision === 'allow'
    ? (decision.scope === 'once' ? ['allow_once', 'allow_always'] : ['allow_always', 'allow_once'])
    : (decision.scope === 'once' ? ['reject_once', 'reject_always'] : ['reject_always', 'reject_once']);
  for (const kind of preferredKinds) {
    const option = options.find((candidate) => candidate.kind === kind);
    if (option) return option;
  }
  return undefined;
}

/** Strip the host's `alran-code:` namespace from a stored model id. */
export function bareAlranCodeModelId(modelId: string): string {
  return modelId.startsWith('alran-code:') ? modelId.slice('alran-code:'.length) : modelId;
}

/** The values of a select config option (flattening grouped options). */
export function readSelectValues(option: SessionConfigOption | undefined): string[] {
  if (!option || option.type !== 'select') return [];
  const values: string[] = [];
  for (const entry of option.options as unknown[]) {
    const record = entry as Record<string, unknown>;
    if (typeof record.value === 'string') values.push(record.value);
    if (Array.isArray(record.options)) {
      for (const nested of record.options as Array<Record<string, unknown>>) {
        if (typeof nested.value === 'string') values.push(nested.value);
      }
    }
  }
  return values;
}

/** The `{value, name}` pairs of a select config option (flattening grouped options). */
export function readSelectEntries(option: SessionConfigOption | undefined): Array<{ value: string; name: string }> {
  if (!option || option.type !== 'select') return [];
  const entries: Array<{ value: string; name: string }> = [];
  const visit = (record: Record<string, unknown>) => {
    if (typeof record.value === 'string') {
      entries.push({ value: record.value, name: typeof record.name === 'string' ? record.name : record.value });
    }
    if (Array.isArray(record.options)) {
      for (const nested of record.options as Array<Record<string, unknown>>) visit(nested);
    }
  };
  for (const entry of option.options as unknown[]) visit(entry as Record<string, unknown>);
  return entries;
}

function readSelectCurrentValue(option: SessionConfigOption | undefined): string | undefined {
  if (!option || option.type !== 'select') return undefined;
  return typeof option.currentValue === 'string' ? option.currentValue : undefined;
}

function setSelectCurrentValue(option: SessionConfigOption, value: string): void {
  if (option.type === 'select') (option as { currentValue: string }).currentValue = value;
}

/** Token counts for one completed prompt, when Alran Code reports them. */
export function normalizeAlranCodeUsage(response: PromptResponse): ProtocolEvent['usage'] | undefined {
  const standard = response.usage as Usage | null | undefined;
  if (!standard) return undefined;
  return {
    input_tokens: standard.inputTokens,
    output_tokens: standard.outputTokens,
    total_tokens: standard.totalTokens,
  };
}

async function resolveCwd(workspacePath: string): Promise<string> {
  try {
    return await fs.realpath(workspacePath);
  } catch {
    return path.resolve(workspacePath);
  }
}
