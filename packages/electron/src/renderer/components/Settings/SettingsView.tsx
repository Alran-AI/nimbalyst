import { hasCapability } from '../../utils/webCapabilities';
import { ProjectAppearancePanel } from './panels/ProjectAppearancePanel';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { MaterialSymbol } from '@alran/runtime';
import { store } from '@alran/runtime/store';
import { SettingsSidebar, type SettingsCategory } from './SettingsSidebar';
import {
  getDefaultSettingsCategory,
  getSettingsRoutesForScope,
  isBuiltinSettingsRouteAvailable,
  isExtensionSettingsRouteId,
  normalizeSettingsDestination,
  type SettingsDestination,
  type SettingsScope,
} from './settingsRoutes';
import {
  ExtensionSettingsRoutePanel,
  toSettingsRoute,
  useExtensionSettingsRoutes,
} from './ExtensionSettingsRoutes';
import { pushNavigationEntryAtom, isRestoringNavigationAtom } from '../../store';

// Import provider panels from GlobalSettings
import { AlranCodePanel } from '../GlobalSettings/panels/AlranCodePanel';
import { AdvancedPanel } from '../GlobalSettings/panels/AdvancedPanel';
import { DatabasePanel } from '../GlobalSettings/panels/DatabasePanel';
import { AgentFeaturesPanel } from './AgentFeaturesPanel';
import { BetaFeaturesPanel } from '../GlobalSettings/panels/BetaFeaturesPanel';
import { NotificationsPanel } from '../GlobalSettings/panels/NotificationsPanel';
import { VoiceModePanel } from './VoiceModePanel';
import { DictationPanel } from './DictationPanel';
import { MCPServersPanel } from '../GlobalSettings/panels/MCPServersPanel';
import { ToolsMcpPanel } from './panels/ToolsMcpPanel';
import { CloudflareSandboxesPanel } from './panels/CloudflareSandboxesPanel';
import { ClaudeCodePluginsPanel } from '../GlobalSettings/panels/ClaudeCodePluginsPanel';
import { PlatformLibraryPanel } from './panels/PlatformLibraryPanel';
import { ProjectPermissionsPanel } from './panels/ProjectPermissionsPanel';
import { InstalledExtensionsPanel } from './panels/InstalledExtensionsPanel';
import { PrivilegedExtensionsPanel } from './panels/PrivilegedExtensionsPanel';
import { ThemesPanel } from './panels/ThemesPanel';
import { TrackerConfigPanel } from './panels/TrackerConfigPanel';
import { GitHubAccountPanel } from './panels/GitHubAccountPanel';
import { ExtensionMarketplacePanel } from './panels/ExtensionMarketplacePanel';
import { walkthroughs } from '../../walkthroughs';
import {
  aiProviderSettingsAtom,
  advancedSettingsAtom,
  developerModeAtom,
  setAIProviderSettingsAtom,
  setProviderConfigAtom,
  setApiKeyAtom,
  setAvailableModelsAtom,
  flushPendingAIProviderPersist,
  type ProviderConfig,
  type AIModel,
} from '../../store/atoms/appSettings';
import { teamsConfiguredAtom } from '../../store/atoms/settingsDomains';
import { dbActiveBackendAtom } from '../../store/atoms/dbMigration';
import {
  AccountDevicesSettingsPanel,
  AccountSettingsPanel,
  AccountSharedLinksSettingsPanel,
  MobileAppSettingsPanel,
} from './panels/AccountSettingsPanel';
import { ProjectSharingPanel, type ProjectSettingsTarget } from './panels/ProjectSharingPanel';
import { ProjectAIProvidersPanel } from './panels/ProjectAIProvidersPanel';
import { ProjectWorktreesPanel } from './panels/ProjectWorktreesPanel';
import { fetchProviderModels } from './providerModelFetch';

// Re-export ProviderConfig for backward compatibility
export type { ProviderConfig } from '../../store/atoms/appSettings';

// Keep Model interface here since it may differ slightly from AIModel
export interface Model {
  id: string;
  name: string;
  provider: string;
}

// Note: The ProviderConfig interface has been moved to appSettings.ts

export type { SettingsScope } from './settingsRoutes';

interface MarketplaceInstallRequest {
  extensionId: string;
  requestedAt: string;
  token: number;
}

interface SettingsViewProps {
  workspacePath?: string | null;
  workspaceName?: string | null;
  onClose: () => void;
  initialCategory?: SettingsCategory;
  initialScope?: SettingsScope | 'user';
  initialDestination?: SettingsDestination;
  marketplaceInstallRequest?: MarketplaceInstallRequest | null;
  onMarketplaceInstallRequestHandled?: (token: number) => void;
}

export function SettingsView({
  workspacePath,
  workspaceName,
  onClose,
  initialCategory,
  initialScope,
  initialDestination: requestedDestination,
  marketplaceInstallRequest = null,
  onMarketplaceInstallRequestHandled,
}: SettingsViewProps) {
  const developerMode = useAtomValue(developerModeAtom);
  const teamsConfigured = useAtomValue(teamsConfiguredAtom);
  const pgliteActive = useAtomValue(dbActiveBackendAtom) === 'pglite';

  const normalizedInitialScope: SettingsScope = initialScope === 'user'
    ? 'application'
    : (initialScope ?? 'application');
  const initialDestination = requestedDestination ?? normalizeSettingsDestination({
    category: initialCategory,
    scope: initialScope,
    workspacePath: workspacePath ?? undefined,
  });
  const [selectedCategory, setSelectedCategory] = useState<SettingsCategory | string>(
    initialDestination?.category ?? getDefaultSettingsCategory(normalizedInitialScope),
  );
  const [scope, setScope] = useState<SettingsScope>(initialDestination?.scope ?? normalizedInitialScope);
  const [projectTarget, setProjectTarget] = useState<ProjectSettingsTarget | undefined>(
    requestedDestination?.scope === 'project'
      ? requestedDestination.target
      : (workspacePath ? { kind: 'workspace', workspacePath } : undefined),
  );
  const loadedExtensionSettingsRoutes = useExtensionSettingsRoutes();
  const extensionSettingsRoutes = useMemo(
    () => loadedExtensionSettingsRoutes.map(toSettingsRoute),
    [loadedExtensionSettingsRoutes],
  );


  // AI Provider settings - using Jotai atoms (Phase 5b)
  const [aiProviderSettings] = useAtom(aiProviderSettingsAtom);
  const advancedSettings = useAtomValue(advancedSettingsAtom);
  const [, updateAIProviderSettings] = useAtom(setAIProviderSettingsAtom);
  const [, updateProviderConfig] = useAtom(setProviderConfigAtom);
  const [, updateApiKey] = useAtom(setApiKeyAtom);
  const [, updateAvailableModels] = useAtom(setAvailableModelsAtom);

  // Destructure for easier access (these update when atom updates)
  const { providers, availableModels } = aiProviderSettings;

  // Local setters that wrap atom updates for backward compatibility
  const setProviders = useCallback((updater: Record<string, ProviderConfig> | ((prev: Record<string, ProviderConfig>) => Record<string, ProviderConfig>)) => {
    if (typeof updater === 'function') {
      const latestProviders = store.get(aiProviderSettingsAtom).providers;
      const newProviders = updater(latestProviders);
      updateAIProviderSettings({ providers: newProviders });
    } else {
      updateAIProviderSettings({ providers: updater });
    }
  }, [updateAIProviderSettings]);

  const setAvailableModels = useCallback((updater: Record<string, Model[]> | ((prev: Record<string, Model[]>) => Record<string, Model[]>)) => {
    if (typeof updater === 'function') {
      const latestModels = store.get(aiProviderSettingsAtom).availableModels as Record<string, Model[]>;
      const newModels = updater(latestModels);
      updateAIProviderSettings({ availableModels: newModels });
    } else {
      updateAIProviderSettings({ availableModels: updater });
    }
  }, [updateAIProviderSettings]);

  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  // Ref to track if we need to save (for debounce)
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const pendingSaveRef = useRef(false);
  const performSaveRef = useRef<(() => Promise<void>) | undefined>(undefined);
  // NOTE: Notification settings (Phase 2), Advanced settings (Phase 3), Sync settings (Phase 4),
  // AI debug settings (Phase 5), AI provider settings (Phase 5b), and Voice mode settings (Phase 7)
  // have been moved to Jotai atoms in appSettings.ts
  // Panels now subscribe directly to atoms - settings are auto-persisted via atom setters

  // Track if workspace has MCP servers (for indicator on Project tab)
  const [hasWorkspaceMcpServers, setHasWorkspaceMcpServers] = useState(false);
  const [workspaceMcpServerCount, setWorkspaceMcpServerCount] = useState(0);

  // When initialCategory/initialScope props change, update state (for deep linking)
  useEffect(() => {
    const destination = requestedDestination ?? normalizeSettingsDestination({
      category: initialCategory,
      scope: initialScope,
      workspacePath: workspacePath ?? undefined,
    });
    if (destination) {
      setSelectedCategory(destination.category);
      setScope(destination.scope);
    }
  }, [initialCategory, initialScope, requestedDestination, workspacePath]);

  // Push navigation entry when settings category/scope changes (unified cross-mode navigation)
  const pushNavigationEntry = useSetAtom(pushNavigationEntryAtom);
  const isRestoringNavigation = useAtomValue(isRestoringNavigationAtom);

  useEffect(() => {
    // Don't push while restoring (going back/forward)
    if (isRestoringNavigation) return;

    pushNavigationEntry({
      mode: 'settings',
      settings: {
        category: selectedCategory,
        scope,
        target: scope === 'project' ? projectTarget : undefined,
      },
    });
  }, [selectedCategory, scope, projectTarget, pushNavigationEntry, isRestoringNavigation]);

  // When scope changes, ensure selected category is valid for that scope
  useEffect(() => {
    const validCategories = getSettingsRoutesForScope(scope, {
      developerMode,
      teamsConfigured,
      pgliteActive,
    }, extensionSettingsRoutes).map((route) => route.id);
    if (!validCategories.includes(selectedCategory as typeof validCategories[number])) {
      // The scope's static default can itself be unavailable (project-sharing
      // hides without a team) — land on the first visible route instead.
      const fallback = getDefaultSettingsCategory(scope);
      setSelectedCategory(
        validCategories.includes(fallback) ? fallback : (validCategories[0] ?? fallback),
      );
    }
  }, [
    scope,
    selectedCategory,
    developerMode,
    extensionSettingsRoutes,
    teamsConfigured,
    pgliteActive,
  ]);

  useEffect(() => {
    if (!developerMode && selectedCategory === 'github') {
      setSelectedCategory(getDefaultSettingsCategory(scope));
    }
  }, [developerMode, selectedCategory, scope]);

  // Load settings on mount
  useEffect(() => {
    loadSettings();
  }, []);

  // Check if workspace has MCP servers (for indicator on Project tab when in global scope)
  useEffect(() => {
    const checkWorkspaceMcpServers = async () => {
      if (workspacePath && scope === 'application') {
        try {
          const config = await window.electronAPI.invoke('mcp-config:read-workspace', workspacePath);
          const serverCount = config?.mcpServers ? Object.keys(config.mcpServers).length : 0;
          const hasServers = serverCount > 0;
          setHasWorkspaceMcpServers(hasServers);
          setWorkspaceMcpServerCount(serverCount);
        } catch (error) {
          console.error('Failed to check workspace MCP servers:', error);
          setHasWorkspaceMcpServers(false);
          setWorkspaceMcpServerCount(0);
        }
      } else {
        setHasWorkspaceMcpServers(false);
        setWorkspaceMcpServerCount(0);
      }
    };

    checkWorkspaceMcpServers();
  }, [workspacePath, scope, selectedCategory]);

  const loadSettings = async () => {
    // NOTE: Most settings are now loaded via Jotai atoms initialized in index.tsx:
    // - AI provider settings (providers, apiKeys) - Phase 5b
    // - AI debug settings (showToolCalls, aiDebugLogging) - Phase 5
    // - Notification settings - Phase 2
    // - Advanced settings (including release channel) - Phase 3
    // - Sync config - Phase 4
    // - Voice mode settings - Phase 7

    // Fetch available models - cached in atom but not persisted
    try {
      const response = await window.electronAPI.aiGetAllModels();
      if (response.success && response.grouped) {
        setAvailableModels(response.grouped);
      }
    } catch (error) {
      console.error('Failed to fetch initial models:', error);
    }

  };

  const fetchModels = (provider: string, options: { background?: boolean } = {}) =>
    fetchProviderModels<Model>(provider, {
      background: options.background,
      setLoading,
      setAvailableModels,
      getAllModels: () => window.electronAPI.aiGetAllModels(),
    });

  // Perform the actual save
  // NOTE: Most settings are now auto-saved via Jotai atom setters.
  // This function now primarily handles model cache clearing and feedback.
  const performSave = useCallback(async () => {
    if (!pendingSaveRef.current) return;
    pendingSaveRef.current = false;

    try {
      setSaveStatus('saving');

      // NOTE: AI provider settings (providers, apiKeys) are saved automatically via Jotai atoms (Phase 5b)
      // Notification settings (Phase 2), Advanced settings (Phase 3), Sync settings (Phase 4),
      // AI debug settings (Phase 5), and Voice mode settings are all saved via atom setters

      // Clear the model cache to force refresh with new API keys
      await window.electronAPI.aiClearModelCache?.();

      setSaveStatus('saved');

      // Reset status after a delay
      setTimeout(() => setSaveStatus('idle'), 2000);

      // Refresh models for all enabled providers in the background
      Promise.all(
        Object.entries(providers)
          .filter(([_, config]) => config.enabled)
          .map(([provider, _]) => fetchModels(provider, { background: true }))
      ).catch(error => {
        console.error('Failed to refresh models in background:', error);
      });
    } catch (error) {
      console.error('Failed to save settings:', error);
      setSaveStatus('error');
      setTimeout(() => setSaveStatus('idle'), 3000);
    }
  }, [providers]);

  // Keep the ref in sync with performSave so debounced calls use the latest version
  performSaveRef.current = performSave;

  // Debounced save - call this when settings change
  // Uses a ref to avoid stale closure issues with the timeout
  const debouncedSave = useCallback(() => {
    pendingSaveRef.current = true;

    // Clear any existing timeout
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    // Set new timeout - 500ms debounce
    // Use ref to always call the latest performSave
    saveTimeoutRef.current = setTimeout(() => {
      performSaveRef.current?.();
    }, 500);
  }, []);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        // Save immediately on unmount if there are pending changes
        if (pendingSaveRef.current) {
          performSaveRef.current?.();
        }
      }
    };
  }, []);

  // Build provider status for sidebar
  const providerStatus = Object.fromEntries(
    Object.entries(providers).map(([id, config]) => [
      id,
      { enabled: config.enabled, testStatus: config.testStatus }
    ])
  );

  const panelWorkspacePath = scope === 'project'
    ? (projectTarget?.kind === 'workspace' ? projectTarget.workspacePath : undefined)
    : workspacePath;
  const panelWorkspaceName = panelWorkspacePath === workspacePath
    ? workspaceName : panelWorkspacePath?.split(/[\\/]/).filter(Boolean).pop();

  const renderPanel = () => {
    // An explicit project destination must also govern subsequent sidebar pages.
    const workspacePath = panelWorkspacePath;
    const workspaceName = panelWorkspaceName;
    // Project panels
    if ((selectedCategory === 'agent-permissions' || selectedCategory === 'project-agent-permissions') && workspacePath) {
      return (
        <ProjectPermissionsPanel
          workspacePath={workspacePath}
          workspaceName={workspaceName || 'Project'}
        />
      );
    }

    // Alran Code: the connection check and the model denylist.
    const alranCodeConfig = providers['alran-code'] || { enabled: true, testStatus: 'idle' };
    const testAlranCodeConnection = async () => {
      setProviders(prev => ({
        ...prev,
        'alran-code': { ...prev['alran-code'], enabled: true, testStatus: 'testing', testMessage: undefined }
      }));
      // Persist pending denylist edits first so the check reads what the member set.
      await flushPendingAIProviderPersist();
      try {
        const result = await window.electronAPI.aiTestConnection('alran-code', workspacePath ?? undefined);
        setProviders(prev => ({
          ...prev,
          'alran-code': {
            ...prev['alran-code'],
            testStatus: result.success ? 'success' : 'error',
            testMessage: result.success ? 'Connected' : result.error
          }
        }));
        if (result.success) {
          await window.electronAPI.aiClearModelCache?.();
          await fetchModels('alran-code');
        }
      } catch (error) {
        setProviders(prev => ({
          ...prev,
          'alran-code': {
            ...prev['alran-code'],
            testStatus: 'error',
            testMessage: error instanceof Error ? error.message : 'Connection failed'
          }
        }));
      }
    };
    const setAlranCodeHidden = (update: (hidden: Set<string>) => void) => {
      setProviders(prev => {
        const hidden = new Set(prev['alran-code']?.hiddenModels || []);
        update(hidden);
        return {
          ...prev,
          'alran-code': { ...prev['alran-code'], enabled: true, hiddenModels: Array.from(hidden) },
        };
      });
      debouncedSave();
    };

    const selectedCategoryId = String(selectedCategory);
    if (isExtensionSettingsRouteId(selectedCategoryId)) {
      const extensionRoute = loadedExtensionSettingsRoutes.find(
        (route) => route.id === selectedCategoryId && route.scope === scope,
      );
      if (!extensionRoute) {
        return (
          <p className="settings-extension-route-unavailable text-sm text-[var(--nim-text-muted)]">
            This extension settings route is no longer available.
          </p>
        );
      }
      return (
        <ExtensionSettingsRoutePanel
          route={extensionRoute}
          workspacePath={
            scope === 'project' && projectTarget?.kind === 'workspace'
              ? projectTarget.workspacePath
              : undefined
          }
          projectTarget={scope === 'project' ? projectTarget : undefined}
        />
      );
    }

    switch (selectedCategory) {
      case 'alran-code':
        return (
          <AlranCodePanel
            config={alranCodeConfig}
            availableModels={availableModels['alran-code'] || []}
            loading={loading['alran-code'] || false}
            onTestConnection={testAlranCodeConnection}
            onModelVisibilityToggle={(modelId, visible) => setAlranCodeHidden((hidden) => {
              if (visible) hidden.delete(modelId); else hidden.add(modelId);
            })}
            onSetVisibilityForModels={(modelIds, visible) => setAlranCodeHidden((hidden) => {
              for (const modelId of modelIds) {
                if (visible) hidden.delete(modelId); else hidden.add(modelId);
              }
            })}
          />
        );
      case 'advanced':
        return <AdvancedPanel />;
      case 'database':
        return <DatabasePanel />;
      case 'agent-features':
        return <AgentFeaturesPanel />;
      case 'cloudflare-sandboxes':
        return <CloudflareSandboxesPanel workspacePath={workspacePath ?? undefined} />;
      case 'beta-features':
        return <BetaFeaturesPanel />;
      case 'notifications':
        // NotificationsPanel is now self-contained - uses Jotai atoms directly
        return <NotificationsPanel />;
      case 'dictation':
        return <DictationPanel />;
      case 'voice-mode':
        // VoiceModePanel is now self-contained - uses Jotai atoms directly
        return <VoiceModePanel workspacePath={workspacePath ?? undefined} />;
      case 'installed-extensions':
        return (
          <InstalledExtensionsPanel
            scope={scope === 'application' || scope === 'account' ? 'user' : scope}
            workspacePath={workspacePath ?? undefined}
          />
        );
      case 'privileged-extensions':
        return <PrivilegedExtensionsPanel workspacePath={workspacePath ?? undefined} />;
      case 'project-mcp-servers':
        return workspacePath
          ? <MCPServersPanel scope="workspace" workspacePath={workspacePath} />
          : <p className="text-sm text-[var(--nim-text-muted)]">Open a local project to configure MCP servers.</p>;
      case 'mcp-servers':
        return (
          <>
            {hasWorkspaceMcpServers && scope === 'application' && (
              <div className="settings-project-indicator flex items-start gap-3 py-3 px-4 mb-6 bg-[rgba(59,130,246,0.1)] border border-[rgba(59,130,246,0.3)] rounded-lg text-[var(--nim-text)] [&_.material-symbols-outlined]:text-[var(--nim-info)] [&_.material-symbols-outlined]:shrink-0 [&_.material-symbols-outlined]:mt-0.5">
                <MaterialSymbol icon="info" size={20} />
                <div className="settings-project-indicator-text flex flex-col gap-1">
                  <strong className="text-sm font-semibold text-[var(--nim-text)]">
                    There {workspaceMcpServerCount === 1 ? 'is' : 'are'} {workspaceMcpServerCount} additional MCP {workspaceMcpServerCount === 1 ? 'server' : 'servers'} configured just for this project.
                  </strong>
                  <span className="text-[13px] text-[var(--nim-text-muted)] leading-[1.4]">Switch to the Project tab above to view or edit project-specific MCP servers.</span>
                </div>
              </div>
            )}
            <MCPServersPanel scope="user" />
          </>
        );
      case 'tools-mcp':
        return (
          <ToolsMcpPanel
            workspacePath={workspacePath ?? undefined}
            onNavigateToCategory={setSelectedCategory}
          />
        );
      case 'library':
        return <PlatformLibraryPanel />;
      case 'claude-plugins':
        return (
          <ClaudeCodePluginsPanel
            scope={scope === 'project' ? 'workspace' : 'user'}
            workspacePath={scope === 'project' ? workspacePath ?? undefined : undefined}
          />
        );
      // One account route, one panel — no stacked headers. Legacy personal-*
      // ids resolve to the route that now owns that section.
      case 'account':
      case 'personal-accounts':
        return <AccountSettingsPanel />;
      // 'sync' is the mobile tips' deep link: they want pairing and the
      // prevent-sleep control, which both live in the Mobile App panel.
      case 'account-mobile':
      case 'personal-mobile':
      case 'sync':
        return <MobileAppSettingsPanel />;
      case 'account-devices':
      case 'personal-devices':
        return <AccountDevicesSettingsPanel />;
      case 'account-shared-links':
      case 'personal-shared-links':
      case 'shared-links':
        return <AccountSharedLinksSettingsPanel />;
      case 'themes':
        return (
          <ThemesPanel
            scope={scope === 'application' || scope === 'account' ? 'user' : scope}
            workspacePath={workspacePath ?? undefined}
          />
        );
      case 'project-appearance':
        return projectTarget?.kind === 'workspace'
          ? <ProjectAppearancePanel key={projectTarget.workspacePath} workspacePath={projectTarget.workspacePath} />
          : <p className="text-sm text-[var(--nim-text-muted)]">Open a local project to customize its appearance.</p>;
      case 'project-sharing':
      case 'team':
        // The category can be requested before the route check below redirects it
        // (deep links, the account menu); never mount the panel without the route.
        return isBuiltinSettingsRouteAvailable('project-sharing', { developerMode, teamsConfigured, pgliteActive })
          ? <ProjectSharingPanel target={projectTarget} />
          : null;
      case 'project-agent-permissions':
        return workspacePath
          ? <ProjectPermissionsPanel workspacePath={workspacePath} workspaceName={workspaceName ?? 'this project'} />
          : <p className="text-sm text-[var(--nim-text-muted)]">Open a local project to configure agent permissions.</p>;
      case 'project-trackers':
      case 'tracker-config':
        return <TrackerConfigPanel workspacePath={workspacePath ?? undefined} />;
      case 'project-ai-providers':
        return workspacePath
          ? <ProjectAIProvidersPanel workspacePath={workspacePath} workspaceName={workspaceName ?? 'this project'} />
          : <p className="text-sm text-[var(--nim-text-muted)]">Open a local project to configure provider overrides.</p>;
      case 'project-worktrees':
        return workspacePath
          ? <ProjectWorktreesPanel key={workspacePath} workspacePath={workspacePath} workspaceName={workspaceName ?? 'this project'} />
          : <p className="text-sm text-[var(--nim-text-muted)]">Open a local project to configure worktrees.</p>;
      case 'project-extensions':
        return <InstalledExtensionsPanel scope="project" workspacePath={workspacePath ?? undefined} />;
      case 'project-github':
      case 'github':
        if (!developerMode) {
          return null;
        }
        return (
          <GitHubAccountPanel
            scope={scope}
            workspacePath={workspacePath ?? undefined}
          />
        );
      case 'marketplace':
        return (
          <ExtensionMarketplacePanel
            installRequest={marketplaceInstallRequest}
            onInstallRequestHandled={onMarketplaceInstallRequestHandled}
            onViewInstalled={() => setSelectedCategory('installed-extensions')}
          />
        );
      default:
        return null;
    }
  };

  const handleScopeChange = (newScope: SettingsScope) => {
    setScope(newScope);
    if (newScope === 'project' && workspacePath) {
      setProjectTarget({ kind: 'workspace', workspacePath });
    }
  };

  return (
    <div className="settings-view flex flex-col h-full bg-[var(--nim-bg)] text-[var(--nim-text)]">
      {/* Settings Header */}
      <header className="settings-view-header h-[52px] bg-[var(--nim-bg-secondary)] border-b border-[var(--nim-border)] flex items-center px-5 gap-4 shrink-0">
        <h1 className="settings-view-title text-base font-semibold text-[var(--nim-text)] m-0">Settings</h1>

        <div className="settings-scope-container flex items-center gap-3">
          <div className="settings-scope-tabs flex bg-[var(--nim-bg-tertiary)] p-1 rounded-lg">
            <button
              className={`settings-scope-tab py-1.5 px-4 rounded-md text-xs font-medium cursor-pointer transition-all duration-150 border-none ${
                scope === 'application'
                  ? 'bg-[var(--nim-primary)] text-white shadow-sm'
                  : 'bg-transparent text-[var(--nim-text-muted)] hover:text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)]'
              }`}
              onClick={() => handleScopeChange('application')}
              data-testid="settings-scope-application"
            >
              Application
            </button>
            <button
              className={`settings-scope-tab settings-scope-tab-account py-1.5 px-4 rounded-md text-xs font-medium cursor-pointer transition-all duration-150 border-none ${
                scope === 'account'
                  ? 'bg-[var(--nim-primary)] text-white shadow-sm'
                  : 'bg-transparent text-[var(--nim-text-muted)] hover:text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)]'
              }`}
              onClick={() => handleScopeChange('account')}
              data-testid="settings-scope-account"
            >
              Account
            </button>
            <button
              className={`settings-scope-tab py-1.5 px-4 rounded-md text-xs font-medium cursor-pointer transition-all duration-150 border-none disabled:opacity-50 disabled:cursor-not-allowed ${
                scope === 'project'
                  ? 'bg-[var(--nim-primary)] text-white shadow-sm'
                  : 'bg-transparent text-[var(--nim-text-muted)] hover:text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)]'
              }`}
              onClick={() => handleScopeChange('project')}
              disabled={!workspacePath && !projectTarget}
              title={!workspacePath && !projectTarget ? 'Open or select a project to access project settings' : undefined}
              data-testid="settings-scope-project"
            >
              Project
            </button>
          </div>
          <span className="settings-scope-hint text-[13px] text-[var(--nim-text-muted)]">
            {scope === 'application'
              ? 'These settings apply to all projects'
              : scope === 'account'
                ? (hasCapability('nimbalystCollab') ? 'Accounts, personal sync, devices, and shared links' : 'Your Ottili Platform account')
                : `Settings for ${panelWorkspaceName || 'this project'}`}
          </span>
        </div>

        <span className="flex-1" />
        <span className={`settings-save-status text-xs min-w-[60px] ${
          saveStatus === 'saving' ? 'text-[var(--nim-text-muted)]' :
          saveStatus === 'saved' ? 'text-[var(--nim-success)]' :
          saveStatus === 'error' ? 'text-[var(--nim-error)]' :
          'text-[var(--nim-text-faint)]'
        }`}>
          {saveStatus === 'saving' && 'Saving...'}
          {saveStatus === 'saved' && 'Saved'}
          {saveStatus === 'error' && 'Error saving'}
        </span>
      </header>

      <div className="settings-view-body flex flex-1 overflow-hidden relative min-h-0">
        <SettingsSidebar
          selectedCategory={selectedCategory}
          onSelectCategory={setSelectedCategory}
          providerStatus={providerStatus}
          scope={scope}
          extensionRoutes={extensionSettingsRoutes}
          // releaseChannel now comes from Jotai atom in SettingsSidebar
        />

        <main className="settings-view-main flex-1 overflow-y-auto p-6 bg-[var(--nim-bg)] relative z-0">
          <div className="settings-panel-container max-w-[800px]">
            {renderPanel()}
          </div>
        </main>
      </div>
    </div>
  );
}
