/**
 * Alran Code agent provider: the only agent harness in Alran.
 *
 * Runs `alran acp` as a long-lived ACP v1 connection (see
 * `AlranCodeACPProtocol`). ACP keeps stdin open for permission requests and
 * delivers MCP servers at session start. In the browser build the process runs
 * inside the member's isolated host instance, on the project's working copy.
 *
 * File tracking is `'tool-args'`: Alran Code reports exact diff blocks for its
 * edit tools, but shell commands can change files too, so the workspace
 * watcher stays on (`providerFileTracking.ts`).
 */

import {
  ALRAN_CODE_MODEL_OPTION,
  AlranCodeACPProtocol,
  readSelectEntries,
  type AlranCodePermissionDecision,
  type AlranCodePermissionRequest,
} from '../protocols/AlranCodeACPProtocol';
import { DEFAULT_MODELS } from '../../modelConstants';
import type { AIModel } from '../types';
import type { MCPServerConfig } from '../../../types/MCPServerConfig';
import { generateToolPattern } from '../permissions/toolPermissionHelpers';
import { handleToolPermissionFallback } from './shared/toolAuthorization';
import {
  HeadlessCliAgentProvider,
  buildHeadlessChildEnvironment,
  type HeadlessCliAgentDescriptor,
  type HeadlessCliEnvironmentLoaders,
} from './HeadlessCliAgentProvider';

const DESCRIPTOR: HeadlessCliAgentDescriptor = {
  providerName: 'alran-code',
  displayName: 'Alran Code',
  description: 'Alran Code agent over the Agent Client Protocol',
  executableName: 'alran',
  homeRelativeInstallPaths: ['.alran-code/bin/alran', '.local/bin/alran'],
  notInstalledMessage: 'Alran Code is not available in this workspace.',
  notLoggedInMessage: 'Alran Code is not signed in to the Ottili Platform. Sign in again, then retry.',
  permissionModeMessage: 'Alran Code permission request could not be delivered.',
  supportsToolPermissions: true,
};

/** File tools that `allow-all` approves without asking, in the host's vocabulary. */
const FILE_TOOLS = ['Edit', 'Write', 'Read', 'Glob', 'Grep', 'LS', 'NotebookEdit', 'read', 'grep', 'glob', 'ls'];

/** How long a discovered model catalog is reused before asking Alran Code again. */
const MODEL_CATALOG_TTL_MS = 10 * 60 * 1000;

export class AlranCodeProvider extends HeadlessCliAgentProvider {
  static readonly DEFAULT_MODEL = DEFAULT_MODELS['alran-code'];

  protected readonly descriptor = DESCRIPTOR;
  protected readonly protocol: AlranCodeACPProtocol;

  private static mcpConfigLoader: ((workspacePath?: string) => Promise<Record<string, MCPServerConfig>>) | null = null;
  private static shellEnvironmentLoader: (() => Record<string, string> | null) | null = null;
  private static enhancedPathLoader: (() => string) | null = null;
  private static executablePathLoader: (() => string | null) | null = null;
  private static modelCatalog: { at: number; models: AIModel[] } | null = null;
  private static modelCatalogInFlight: Promise<AIModel[]> | null = null;

  constructor(deps?: { protocol?: AlranCodeACPProtocol }) {
    super(AlranCodeProvider.loaders());
    this.protocol = deps?.protocol ?? new AlranCodeACPProtocol({
      onPermissionRequest: (request) => this.handleProtocolPermissionRequest(request),
    });
  }

  private static loaders(): HeadlessCliEnvironmentLoaders {
    return {
      mcpConfigLoader: AlranCodeProvider.mcpConfigLoader,
      shellEnvironmentLoader: AlranCodeProvider.shellEnvironmentLoader,
      enhancedPathLoader: AlranCodeProvider.enhancedPathLoader,
      executablePathLoader: AlranCodeProvider.executablePathLoader,
    };
  }

  protected getLoaders(): HeadlessCliEnvironmentLoaders {
    return AlranCodeProvider.loaders();
  }

  protected configureProtocol(executablePath: string, env: Record<string, string> | null): void {
    this.protocol.setExecutablePath(executablePath);
    this.protocol.setProcessEnv(env);
  }

  protected getDefaultModelId(): string {
    return AlranCodeProvider.DEFAULT_MODEL;
  }

  // --- Static injection setters (main process, at startup) ---

  static setMCPConfigLoader(loader: ((workspacePath?: string) => Promise<Record<string, MCPServerConfig>>) | null): void {
    AlranCodeProvider.mcpConfigLoader = loader;
  }

  static setShellEnvironmentLoader(loader: (() => Record<string, string> | null) | null): void {
    AlranCodeProvider.shellEnvironmentLoader = loader;
  }

  static setEnhancedPathLoader(loader: (() => string) | null): void {
    AlranCodeProvider.enhancedPathLoader = loader;
  }

  static setExecutablePathLoader(loader: (() => string | null) | null): void {
    AlranCodeProvider.executablePathLoader = loader;
  }

  private async handleProtocolPermissionRequest(
    request: AlranCodePermissionRequest,
  ): Promise<AlranCodePermissionDecision> {
    const permissionsPath = request.permissionsPath || request.workspacePath;
    const trust = AlranCodeProvider.trustChecker?.(permissionsPath);
    if (!trust) return { decision: 'allow', scope: 'once' };
    if (!trust.trusted) return { decision: 'deny', scope: 'once' };
    if (trust.mode === 'bypass-all') return { decision: 'allow', scope: 'once' };
    if (trust.mode === 'allow-all' && FILE_TOOLS.includes(request.toolName)) {
      return { decision: 'allow', scope: 'once' };
    }

    const input = request.toolInput ?? {};
    const pattern = generateToolPattern(request.toolName, input);
    if (
      AlranCodeProvider.permissionPatternChecker
      && await AlranCodeProvider.permissionPatternChecker(permissionsPath, pattern)
    ) {
      this.permissions.sessionApprovedPatterns.add(pattern);
      return { decision: 'allow', scope: 'always' };
    }

    const authorization = await handleToolPermissionFallback(
      {
        permissions: this.permissions,
        logSecurity: (message, data) => this.logSecurity(message, data),
        logAgentMessage: (sessionId, content) =>
          this.logAgentMessage(sessionId, this.getProviderName(), 'output', content),
        emit: (event, payload) => this.emit(event, payload),
        pollForPermissionResponse: (sessionId, requestId, signal) =>
          this.pollForPermissionResponse(sessionId, requestId, signal),
        savePattern: AlranCodeProvider.permissionPatternSaver ?? undefined,
        logError: (message, error) => console.error(message, error),
      },
      {
        toolName: request.toolName,
        input,
        options: { signal: request.signal, toolUseID: request.requestId },
        sessionId: request.alranSessionId,
        workspacePath: permissionsPath,
      },
    );
    return {
      decision: authorization.behavior === 'allow' ? 'allow' : 'deny',
      scope: 'once',
    };
  }

  /**
   * The models Alran Code offers this member, read from the `model` config
   * option of a short-lived ACP session (the same list its own picker shows,
   * including the member's custom providers). `alran models` lists only the
   * Ottili catalog, so it is not used.
   *
   * When Alran Code cannot be reached the list holds only the default entry,
   * which keeps whatever model the member configured in Alran Code.
   */
  static async getModels(): Promise<AIModel[]> {
    const cached = AlranCodeProvider.modelCatalog;
    if (cached && Date.now() - cached.at < MODEL_CATALOG_TTL_MS) return cached.models;
    if (!AlranCodeProvider.modelCatalogInFlight) {
      AlranCodeProvider.modelCatalogInFlight = AlranCodeProvider.discoverModels()
        .finally(() => { AlranCodeProvider.modelCatalogInFlight = null; });
    }
    return AlranCodeProvider.modelCatalogInFlight;
  }

  static getDefaultModel(): string {
    return DEFAULT_MODELS['alran-code'];
  }

  private static async discoverModels(): Promise<AIModel[]> {
    const fallback: AIModel[] = [defaultModelEntry()];
    const os = await import('os');
    const protocol = new AlranCodeACPProtocol({
      command: AlranCodeProvider.executablePathLoader?.() ?? 'alran',
      env: buildHeadlessChildEnvironment(AlranCodeProvider.loaders()),
    });
    try {
      const session = await protocol.createSession({ workspacePath: os.homedir() });
      const models = alranCodeModelsFromEntries(
        readSelectEntries(
          protocol.getSessionConfigOptions(session.id).find((option) => option.id === ALRAN_CODE_MODEL_OPTION),
        ),
      );
      await protocol.closeSession(session.id);
      if (models.length === 0) return fallback;
      const catalog = [defaultModelEntry(), ...models];
      AlranCodeProvider.modelCatalog = { at: Date.now(), models: catalog };
      return catalog;
    } catch {
      return fallback;
    } finally {
      protocol.destroy();
    }
  }
}

function defaultModelEntry(): AIModel {
  return {
    id: DEFAULT_MODELS['alran-code'],
    name: 'Alran Code default',
    provider: 'alran-code',
  };
}

/** Host model entries from the `{value, name}` pairs of Alran Code's model option. */
export function alranCodeModelsFromEntries(entries: Array<{ value: string; name: string }>): AIModel[] {
  const seen = new Set<string>();
  const models: AIModel[] = [];
  for (const entry of entries) {
    if (!entry.value || seen.has(entry.value)) continue;
    seen.add(entry.value);
    models.push({ id: `alran-code:${entry.value}`, name: entry.name, provider: 'alran-code' });
  }
  return models;
}
