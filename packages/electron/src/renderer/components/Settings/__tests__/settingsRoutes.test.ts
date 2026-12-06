// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import {
  getDefaultSettingsCategory,
  getSettingsRoutesForScope,
  isBuiltinSettingsRouteAvailable,
  isExtensionSettingsRouteId,
  normalizeSettingsDestination,
  type ExtensionSettingsRoute,
  validateSettingsDestination,
} from '../settingsRoutes';

const extensionRoutes: ExtensionSettingsRoute[] = [
  {
    source: 'extension',
    id: 'ext:com.example.memory:memory',
    extensionId: 'com.example.memory',
    scope: 'project',
    group: 'Extensions',
    label: 'Memory',
    icon: 'psychology',
    componentName: 'MemorySettings',
    order: 50,
  },
  {
    source: 'extension',
    id: 'ext:com.example.deploy:deploy',
    extensionId: 'com.example.deploy',
    scope: 'application',
    group: 'Extensions',
    label: 'Deploy',
    icon: 'cloud_upload',
    componentName: 'DeploySettings',
    order: 10,
  },
];

describe('settings route registry', () => {
  it('declares every route in exactly one scope', () => {
    const seen = new Map<string, string>();
    for (const scope of ['application', 'account', 'project'] as const) {
      for (const route of getSettingsRoutesForScope(scope, {
        developerMode: true,
        teamsConfigured: true,
      })) {
        expect(seen.has(route.id)).toBe(false);
        seen.set(route.id, scope);
        expect(route.scope).toBe(scope);
      }
    }
  });

  it('exposes exactly the three approved settings scopes with deterministic defaults', () => {
    expect(getDefaultSettingsCategory('application')).toBe('notifications');
    expect(getDefaultSettingsCategory('account')).toBe('account');
    expect(getDefaultSettingsCategory('project')).toBe('project-sharing');
  });

  it('keeps project-level MCP server configuration reachable', () => {
    const projectRoutes = getSettingsRoutesForScope('project', {
      developerMode: false,
      teamsConfigured: true,
    });

    expect(projectRoutes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'project-mcp-servers',
        scope: 'project',
        label: 'MCP Servers',
      }),
    ]));
    expect(normalizeSettingsDestination({
      category: 'mcp-servers',
      scope: 'project',
      workspacePath: '/workspace',
    })).toEqual({
      scope: 'project',
      category: 'project-mcp-servers',
      target: { kind: 'workspace', workspacePath: '/workspace' },
    });
  });

  // Settings > Database is where an install still on PGLite migrates. It was
  // developer-only, which left every non-developer above the automatic SQLite
  // ceiling with no way to migrate at all.
  it('shows the Database route to installs still on PGLite, and otherwise only to developers', () => {
    const ids = (context: Parameters<typeof getSettingsRoutesForScope>[1]) =>
      getSettingsRoutesForScope('application', context).map((route) => route.id);
    const base = { developerMode: false, teamsConfigured: false };

    expect(ids({ ...base, pgliteActive: true })).toContain('database');
    expect(ids({ ...base, pgliteActive: false })).not.toContain('database');
    expect(ids(base)).not.toContain('database');
    expect(ids({ ...base, developerMode: true })).toContain('database');
  });

  it('hides the project Sharing route until the account has a team (invite-only beta)', () => {
    const withoutTeams = getSettingsRoutesForScope('project', {
      developerMode: true,
      teamsConfigured: false,
    });
    const withTeams = getSettingsRoutesForScope('project', {
      developerMode: false,
      teamsConfigured: true,
    });

    expect(withoutTeams.map((route) => route.id)).not.toContain('project-sharing');
    expect(withTeams.map((route) => route.id)).toContain('project-sharing');
  });

  it('leaves out routes whose capability the browser build lacks', () => {
    const context = { developerMode: true, teamsConfigured: true };
    const desktop = getSettingsRoutesForScope('application', context).map((route) => route.id);
    expect(desktop).toEqual(expect.arrayContaining(['voice-mode', 'dictation', 'database']));

    (globalThis as { ALRAN_WEB_CAPABILITIES?: Record<string, boolean> }).ALRAN_WEB_CAPABILITIES = {
      voiceMode: false,
      databaseTools: false,
      claudeCodePlugins: false,
    };
    try {
      const browser = getSettingsRoutesForScope('application', context).map((route) => route.id);
      expect(browser).not.toContain('voice-mode');
      expect(browser).not.toContain('dictation');
      expect(browser).not.toContain('database');
      expect(browser).not.toContain('claude-plugins');
      expect(browser).toContain('alran-code');
      expect(browser).toContain('library');
    } finally {
      delete (globalThis as { ALRAN_WEB_CAPABILITIES?: unknown }).ALRAN_WEB_CAPABILITIES;
    }
  });

  it('keeps only the Platform account route when Nimbalyst collaboration is unavailable', () => {
    const context = { developerMode: true, teamsConfigured: true };
    expect(getSettingsRoutesForScope('account', context).map((route) => route.id)).toEqual([
      'account', 'account-mobile', 'account-devices', 'account-shared-links',
    ]);
    (globalThis as { ALRAN_WEB_CAPABILITIES?: Record<string, boolean> }).ALRAN_WEB_CAPABILITIES = { nimbalystCollab: false };
    try {
      expect(getSettingsRoutesForScope('account', context).map((route) => route.id)).toEqual(['account']);
      expect(getSettingsRoutesForScope('application', context).map((route) => route.id)).not.toContain('cloudflare-sandboxes');
    } finally {
      delete (globalThis as { ALRAN_WEB_CAPABILITIES?: unknown }).ALRAN_WEB_CAPABILITIES;
    }
  });

  it('opens project settings on Appearance and hides Sharing without Nimbalyst collaboration', () => {
    const context = { developerMode: true, teamsConfigured: true };
    expect(getDefaultSettingsCategory('project')).toBe('project-sharing');
    (globalThis as { ALRAN_WEB_CAPABILITIES?: Record<string, boolean> }).ALRAN_WEB_CAPABILITIES = { nimbalystCollab: false };
    try {
      expect(getDefaultSettingsCategory('project')).toBe('project-appearance');
      expect(getSettingsRoutesForScope('project', context).map((route) => route.id)).not.toContain('project-sharing');
    } finally {
      delete (globalThis as { ALRAN_WEB_CAPABILITIES?: unknown }).ALRAN_WEB_CAPABILITIES;
    }
  });

  it('offers Alran Code as the only agent, with its Plugin and Skill Library', () => {
    const agentRoutes = getSettingsRoutesForScope('application', {
      developerMode: true,
      teamsConfigured: true,
    }).filter((route) => route.group === 'Agent');

    expect(agentRoutes.map((route) => route.id)).toEqual(['alran-code', 'library']);
  });

  it('requires explicit project context', () => {
    expect(validateSettingsDestination({
      scope: 'project',
      category: 'project-sharing',
      target: { kind: 'organizationProject', orgId: 'org-1', projectId: '' },
    })).toBe(false);
    expect(validateSettingsDestination({
      scope: 'project',
      category: 'project-sharing',
      target: { kind: 'organizationProject', orgId: 'org-1', projectId: 'project-1' },
    })).toBe(true);
  });

  it('merges extension routes only into their declared scope', () => {
    const projectRoutes = getSettingsRoutesForScope(
      'project',
      { developerMode: false, teamsConfigured: true },
      extensionRoutes,
    );
    const applicationRoutes = getSettingsRoutesForScope(
      'application',
      { developerMode: false, teamsConfigured: true },
      extensionRoutes,
    );

    expect(projectRoutes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ext:com.example.memory:memory', source: 'extension' }),
    ]));
    expect(projectRoutes.map((route) => route.id)).not.toContain('ext:com.example.deploy:deploy');
    expect(applicationRoutes.map((route) => route.id)).toContain('ext:com.example.deploy:deploy');
  });

  it('recognizes and validates namespaced extension deep links', () => {
    expect(isExtensionSettingsRouteId('ext:com.example.memory:memory')).toBe(true);
    expect(isExtensionSettingsRouteId('project-sharing')).toBe(false);
    expect(validateSettingsDestination({
      scope: 'project',
      category: 'ext:com.example.memory:memory',
      target: { kind: 'workspace', workspacePath: '/workspace' },
    })).toBe(true);
    expect(validateSettingsDestination({
      scope: 'project',
      category: 'ext:com.example.memory:memory',
      target: { kind: 'workspace', workspacePath: '' },
    })).toBe(false);
    expect(normalizeSettingsDestination({
      category: 'ext:com.example.memory:memory',
      scope: 'project',
      workspacePath: '/workspace',
    })).toEqual({
      scope: 'project',
      category: 'ext:com.example.memory:memory',
      target: { kind: 'workspace', workspacePath: '/workspace' },
    });
  });

  it('translates legacy deep links without crossing identity lanes', () => {
    // 'sync' is the mobile tips' deep link (pairing / prevent-sleep), so it
    // resolves to the Mobile App panel rather than the accounts list.
    expect(normalizeSettingsDestination({ category: 'sync', scope: 'user' })).toEqual({
      scope: 'account',
      category: 'account-mobile',
    });
    expect(normalizeSettingsDestination({ category: 'org', scope: 'organization', orgId: 'org-1' })).toBeNull();
    expect(normalizeSettingsDestination({
      category: 'team',
      scope: 'project',
      workspacePath: '/workspace',
    })).toEqual({
      scope: 'project',
      category: 'project-sharing',
      target: { kind: 'workspace', workspacePath: '/workspace' },
    });
    // The legacy 'github' project link must resolve to the GitHub page, not
    // fall through to Sharing (settings review finding).
    expect(normalizeSettingsDestination({
      category: 'github',
      scope: 'project',
      workspacePath: '/workspace',
    })).toEqual({
      scope: 'project',
      category: 'project-github',
      target: { kind: 'workspace', workspacePath: '/workspace' },
    });
  });
});

describe('built-in route availability', () => {
  const capabilities = globalThis as { ALRAN_WEB_CAPABILITIES?: Record<string, boolean> };
  afterEach(() => {
    delete capabilities.ALRAN_WEB_CAPABILITIES;
  });

  it('refuses project sharing in a build without Nimbalyst collaboration, even with teams configured', () => {
    capabilities.ALRAN_WEB_CAPABILITIES = { nimbalystCollab: false };
    expect(isBuiltinSettingsRouteAvailable('project-sharing', { developerMode: true, teamsConfigured: true })).toBe(false);
    expect(getDefaultSettingsCategory('project')).toBe('project-appearance');
  });

  it('allows project sharing where collaboration exists and teams are configured', () => {
    expect(isBuiltinSettingsRouteAvailable('project-sharing', { developerMode: false, teamsConfigured: true })).toBe(true);
    expect(isBuiltinSettingsRouteAvailable('project-sharing', { developerMode: false, teamsConfigured: false })).toBe(false);
  });
});
