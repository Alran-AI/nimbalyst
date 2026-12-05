// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * Every Account sub-nav item used to render the same stacked panel, so the
 * screen opened with an "Account" title immediately followed by an
 * "Account & Sync" section header. Each route now renders exactly one section.
 */

vi.mock('../../../GlobalSettings/panels/SyncPanel', () => ({
  SyncPanel: ({ section }: { section: string }) => <div data-testid="sync-panel" data-section={section} />,
}));
vi.mock('../../../GlobalSettings/panels/SharedLinksPanel', () => ({
  SharedLinksPanel: () => <div data-testid="shared-links-panel" />,
}));

import {
  AccountDevicesSettingsPanel,
  AccountSettingsPanel,
  AccountSharedLinksSettingsPanel,
  MobileAppSettingsPanel,
} from '../AccountSettingsPanel';
import {
  getSettingsRoutesForScope,
  normalizeSettingsDestination,
  validateSettingsDestination,
} from '../../settingsRoutes';

const context = { developerMode: false, showDirectChatProviders: false, teamsConfigured: false };

describe('Account settings panels', () => {
  afterEach(() => cleanup());

  it('shows the Ottili Platform member instead of the stacked account list', async () => {
    (window as any).electronAPI = {
      account: {
        getState: vi.fn().mockResolvedValue({
          signedIn: true,
          member: { subjectId: 'usr_A', companyId: 'co_B', displayName: null },
          profile: { displayName: 'Ada Member', locale: null, timeZone: null },
          profileError: null,
        }),
      },
    };
    render(<AccountSettingsPanel />);

    expect(((await screen.findByTestId('platform-account-name-input')) as HTMLInputElement).value).toBe('Ada Member');
    expect(screen.getByTestId('platform-account-subject').textContent).toBe('usr_A');
    expect(screen.getByTestId('platform-account-company').textContent).toBe('co_B');
    expect(screen.queryByTestId('sync-panel')).toBeNull();
    expect(screen.queryByTestId('shared-links-panel')).toBeNull();
  });

  it('saves the name the member types into their Ottili profile', async () => {
    const base = { signedIn: true, member: { subjectId: 'usr_A', companyId: 'co_B', displayName: null }, profileError: null };
    const setDisplayName = vi.fn().mockResolvedValue({ ...base, profile: { displayName: 'Ada Lovelace', locale: null, timeZone: null } });
    (window as any).electronAPI = {
      account: {
        getState: vi.fn().mockResolvedValue({ ...base, profile: { displayName: null, locale: null, timeZone: null } }),
        setDisplayName,
      },
    };
    render(<AccountSettingsPanel />);

    const input = (await screen.findByTestId('platform-account-name-input')) as HTMLInputElement;
    const save = screen.getByTestId('platform-account-name-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  Ada Lovelace ' } });
    fireEvent.click(save);

    await waitFor(() => expect(setDisplayName).toHaveBeenCalledWith('Ada Lovelace'));
    await waitFor(() => expect(save.disabled).toBe(true));
    expect(input.value).toBe('Ada Lovelace');
  });

  it('says so when the instance has no Platform account, instead of showing an empty account', async () => {
    (window as any).electronAPI = {
      account: { getState: vi.fn().mockResolvedValue({ signedIn: false, member: null, profile: null, profileError: null }) },
    };
    render(<AccountSettingsPanel />);

    await screen.findByTestId('platform-account-signed-out');
    expect(screen.queryByTestId('platform-account-subject')).toBeNull();
  });

  it('renders only the mobile section for the Mobile App route', () => {
    render(<MobileAppSettingsPanel />);

    expect(screen.getAllByTestId('sync-panel')).toHaveLength(1);
    expect(screen.getByTestId('sync-panel').getAttribute('data-section')).toBe('mobile');
  });

  it('renders only the devices section for the Devices route', () => {
    render(<AccountDevicesSettingsPanel />);

    expect(screen.getAllByTestId('sync-panel')).toHaveLength(1);
    expect(screen.getByTestId('sync-panel').getAttribute('data-section')).toBe('devices');
  });

  it('renders shared links on their own, with no sync sections', () => {
    render(<AccountSharedLinksSettingsPanel />);

    screen.getByTestId('shared-links-panel');
    expect(screen.queryByTestId('sync-panel')).toBeNull();
  });
});

describe('Account settings routes', () => {
  it('lists Account, Mobile App, Devices and Shared Links as separate nav items', () => {
    const routes = getSettingsRoutesForScope('account', context);

    expect(routes.map((route) => [route.id, route.label])).toEqual([
      ['account', 'Account'],
      ['account-mobile', 'Mobile App'],
      ['account-devices', 'Devices'],
      ['account-shared-links', 'Shared Links'],
    ]);
    expect(routes.every((route) => validateSettingsDestination({ scope: 'account', category: route.id as any })))
      .toBe(true);
  });

  it('migrates legacy personal links onto the route that now owns each section', () => {
    const cases: Array<[string, string]> = [
      ['personal-accounts', 'account'],
      // The mobile tips deep-link with 'sync' to reach pairing / prevent-sleep.
      ['sync', 'account-mobile'],
      ['personal-mobile', 'account-mobile'],
      ['personal-devices', 'account-devices'],
      ['personal-shared-links', 'account-shared-links'],
      ['shared-links', 'account-shared-links'],
    ];

    for (const [legacy, expected] of cases) {
      expect(normalizeSettingsDestination({ category: legacy, scope: 'personal' }))
        .toEqual({ scope: 'account', category: expected });
    }
  });
});
