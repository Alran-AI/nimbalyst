// @vitest-environment jsdom
import React from 'react';
import { Provider, createStore } from 'jotai';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stytchAuthAtom } from '../../../../store/atoms/stytchAuth';
import type { PersonalAccountSummary } from '../../../../store/atoms/settingsDomains';
import { OrgWizardAccountStep } from '../OrgWizardAccountStep';

vi.mock('@alran/runtime', () => ({
  MaterialSymbol: ({ icon }: { icon: string }) => <span>{icon}</span>,
}));

const sendMagicLink = vi.fn(async () => ({ success: true }));
const signInWithGoogle = vi.fn(async () => ({ success: true }));
const getAccounts = vi.fn(async (): Promise<PersonalAccountSummary[]> => []);

function storedAccount(overrides: Partial<PersonalAccountSummary> = {}): PersonalAccountSummary {
  return {
    personalOrgId: 'personal-sync',
    personalUserId: 'member-sync',
    email: 'sync@example.com',
    isSyncAccount: true,
    sessionStatus: 'expired',
    ...overrides,
  };
}

beforeEach(() => {
  sendMagicLink.mockClear();
  signInWithGoogle.mockClear();
  getAccounts.mockClear().mockResolvedValue([]);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { collabAccount: { getAccounts }, stytch: { sendMagicLink, signInWithGoogle } },
  });
});

afterEach(() => cleanup());

describe('OrgWizardAccountStep', () => {
  it('advances without user action when auth flips to authenticated', async () => {
    const store = createStore();
    const onAuthenticated = vi.fn();
    store.set(stytchAuthAtom, { isAuthenticated: false, user: null });

    render(
      <Provider store={store}>
        <OrgWizardAccountStep onAuthenticated={onAuthenticated} />
      </Provider>,
    );
    expect(onAuthenticated).not.toHaveBeenCalled();

    act(() => {
      store.set(stytchAuthAtom, {
        isAuthenticated: true,
        user: {
          user_id: 'user-1',
          emails: [{ email: 'member@example.com', verified: true }],
        },
      });
    });

    await waitFor(() => {
      expect(onAuthenticated).toHaveBeenCalledWith('member@example.com');
    });
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });

  /**
   * A magic link is read in a mail client, possibly on another device. The step
   * has to look like it is still working, and a link that never arrives must
   * not be the end of the flow.
   */
  // Alran on the Ottili Platform has no Nimbalyst collaboration backend: the
  // member is already signed in with the Platform account, so the old magic
  // link and Google flows refuse visibly instead of pretending to wait.
  it('refuses the magic link visibly and never claims to be waiting', async () => {
    const store = createStore();
    const onAuthenticated = vi.fn();
    store.set(stytchAuthAtom, { isAuthenticated: false, user: null });
    render(
      <Provider store={store}>
        <OrgWizardAccountStep onAuthenticated={onAuthenticated} />
      </Provider>,
    );

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'greg@acme.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send magic link' }));

    expect(await screen.findByText(/Collaboration sign-in is not available in Alran on the Ottili Platform/)).toBeTruthy();
    expect(screen.queryByTestId('account-login-waiting')).toBeNull();
    expect(sendMagicLink).not.toHaveBeenCalled();
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it('offers account creation in its heading', () => {
    const store = createStore();
    store.set(stytchAuthAtom, { isAuthenticated: false, user: null });
    render(
      <Provider store={store}>
        <OrgWizardAccountStep onAuthenticated={vi.fn()} />
      </Provider>,
    );

    expect(screen.getByTestId('org-wizard-account-step').textContent)
      .toContain('Sign in, or create your account');
  });
});
