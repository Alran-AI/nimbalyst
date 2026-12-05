/**
 * Wires the Alran Code provider (the only agent harness) to the main process:
 * MCP servers, the child environment, the `alran` executable, and the
 * workspace trust and "always allow" pattern stores that gate its permission
 * requests.
 *
 * The runtime package cannot import Electron-only services, so everything is
 * injected through the provider's static loaders, once at startup.
 */

import { AlranCodeProvider } from '@alran/runtime/ai/server/providers/AlranCodeProvider';
import { BaseAgentProvider } from '@alran/runtime/ai/server/providers/BaseAgentProvider';
import { matchesAllowPattern } from '@alran/runtime/ai/server/permissions/toolPermissionHelpers';
import { MCP_PROVIDER_IDS } from '@alran/runtime/types/MCPServerConfig';
import { loadTrustGatedMcpServers, type MCPConfigService } from '../MCPConfigService';
import { getEnhancedPath, getShellEnvironment } from '../shellEnvironment';
import { getPermissionService } from '../PermissionService';
import { ClaudeSettingsManager } from '../ClaudeSettingsManager';

/**
 * Where the `alran` executable lives. The browser host instance runs inside the
 * member's sandbox, where the Alran Code install is mounted read-only and named
 * by `ALRAN_CODE_BIN`; without it the provider probes PATH and the installer's
 * home-relative locations.
 */
export function resolveAlranCodeExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.ALRAN_CODE_BIN?.trim();
  return configured ? configured : null;
}

export interface AlranCodeWiringDeps {
  getMcpConfigService: () => MCPConfigService | null;
  securityLogger?: (message: string, data?: unknown) => void;
}

export function wireAlranCodeProvider(deps: AlranCodeWiringDeps): void {
  AlranCodeProvider.setMCPConfigLoader(async (workspacePath?: string) => {
    const service = deps.getMcpConfigService();
    if (!service) {
      // Never throw: the runtime treats a throwing loader as permission to read
      // `<workspace>/.mcp.json` itself, without the trust gate.
      return {};
    }
    return loadTrustGatedMcpServers({
      service,
      providerId: MCP_PROVIDER_IDS.ALRAN_CODE,
      displayName: 'Alran Code',
      workspacePath,
      getTrustMode: () =>
        workspacePath ? getPermissionService().getPermissionMode(workspacePath) : null,
    });
  });
  AlranCodeProvider.setShellEnvironmentLoader(() => getShellEnvironment());
  AlranCodeProvider.setEnhancedPathLoader(() => getEnhancedPath());
  AlranCodeProvider.setExecutablePathLoader(() => resolveAlranCodeExecutable());

  const settings = ClaudeSettingsManager.getInstance();
  const permissionService = getPermissionService();
  // "Always allow" answers are stored as allow patterns in the workspace's
  // permission settings; a stored pattern covers narrower requests.
  BaseAgentProvider.setPermissionPatternSaver(async (workspacePath: string, pattern: string) => {
    await settings.addAllowedTool(workspacePath, pattern);
  });
  BaseAgentProvider.setPermissionPatternChecker(async (workspacePath: string, pattern: string) => {
    const effective = await settings.getEffectiveSettings(workspacePath);
    return effective.permissions.allow.some((allow) => matchesAllowPattern(pattern, allow));
  });
  // For worktree sessions the caller passes the owning project as
  // `permissionsPath`, so trust is always read from the project.
  BaseAgentProvider.setTrustChecker((workspacePath: string) => {
    const mode = permissionService.getPermissionMode(workspacePath);
    return {
      trusted: mode !== null,
      mode,
      allowAllUsesClassifier: permissionService.getAllowAllUsesClassifier(workspacePath),
    };
  });
  if (deps.securityLogger) {
    BaseAgentProvider.setSecurityLogger(deps.securityLogger);
  }
}
