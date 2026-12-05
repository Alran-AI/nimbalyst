// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspaceDisplayNameAtom } from '../../store/atoms/workspaceDisplayName';
import { WorkspaceSummaryHeader } from '../WorkspaceSummaryHeader';

vi.mock('../RemoteMachineSelector', () => ({ RemoteMachineSelector: () => null }));

const PLATFORM_PROJECT = '/home/alran/projects/proj_ZR7BA4HR8N33EJARRKXX';

function renderHeader(workspacePath: string, resolvedName: string | null, workspaceName?: string) {
  const store = createStore();
  if (resolvedName) store.set(workspaceDisplayNameAtom(workspacePath), resolvedName);
  const { container } = render(
    <Provider store={store}>
      <WorkspaceSummaryHeader workspacePath={workspacePath} workspaceName={workspaceName} />
    </Provider>,
  );
  return {
    name: container.querySelector('.workspace-summary-header-name')!,
    path: container.querySelector('.workspace-summary-header-path'),
  };
}

describe('WorkspaceSummaryHeader', () => {
  afterEach(cleanup);

  it('names a Platform project by its resolved name, even when the caller passes the folder id', () => {
    const { name, path } = renderHeader(PLATFORM_PROJECT, 'Website', 'proj_ZR7BA4HR8N33EJARRKXX');
    expect(name.textContent).toBe('Website');
    expect(path).toBeNull();
    expect(name.getAttribute('title')).toBe(PLATFORM_PROJECT);
  });

  it('keeps the folder name and path for an ordinary folder', () => {
    const { name, path } = renderHeader('/home/me/code/my-app', 'my-app');
    expect(name.textContent).toBe('my-app');
    expect(path?.textContent).toBe('/home/me/code/my-app');
  });

  it('falls back to the folder name before the window resolved a name', () => {
    const { name, path } = renderHeader(PLATFORM_PROJECT, null);
    expect(name.textContent).toBe('proj_ZR7BA4HR8N33EJARRKXX');
    expect(path?.textContent).toBe(PLATFORM_PROJECT);
  });
});
