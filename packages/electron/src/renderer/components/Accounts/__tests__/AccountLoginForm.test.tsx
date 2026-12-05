// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountLoginForm } from '../AccountLoginForm';
import type { PersonalAccountSummary } from '../../../store/atoms/settingsDomains';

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
    sessionStatus: 'active',
    ...overrides,
  };
}

beforeEach(() => {
  sendMagicLink.mockClear().mockResolvedValue({ success: true });
  signInWithGoogle.mockClear().mockResolvedValue({ success: true });
  getAccounts.mockClear().mockResolvedValue([]);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { collabAccount: { getAccounts }, stytch: { sendMagicLink, signInWithGoogle } },
  });
});

afterEach(() => cleanup());

function clickGoogle() {
  fireEvent.click(screen.getByRole('button', { name: /Continue (with Google|as )/ }));
}

function submitMagicLink(email?: string) {
  if (email !== undefined) {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  }
  fireEvent.click(screen.getByRole('button', { name: /^Send magic link/ }));
}

// Alran on the Ottili Platform signs the member in before the app opens; the
// Nimbalyst collaboration sign-in has no backend here. Both methods must refuse
// visibly and never start a flow or claim to be waiting for one.
describe('AccountLoginForm on the Ottili Platform', () => {
  it.each(['first-sign-in', 'add-account'] as const)('refuses Google and magic link in %s mode', async (mode) => {
    if (mode === 'add-account') getAccounts.mockResolvedValue([storedAccount()]);
    render(<AccountLoginForm mode={mode} />);

    clickGoogle();
    expect(await screen.findByText(/Collaboration sign-in is not available in Alran on the Ottili Platform/)).toBeTruthy();

    submitMagicLink('new@example.com');
    await waitFor(() => expect(screen.getAllByText(/Collaboration sign-in is not available/).length).toBeGreaterThan(0));

    expect(signInWithGoogle).not.toHaveBeenCalled();
    expect(sendMagicLink).not.toHaveBeenCalled();
    expect(screen.queryByTestId('account-login-waiting')).toBeNull();
  });
});
