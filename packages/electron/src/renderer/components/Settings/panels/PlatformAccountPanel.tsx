import React, { useEffect, useState } from 'react';

type AccountState = Awaited<ReturnType<Window['electronAPI']['account']['getState']>>;

/** Sign out of the Ottili Platform: the web host ends the Platform session and its cookie. */
async function signOutOfPlatform(): Promise<void> {
  const response = await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`Sign-out failed (HTTP ${response.status})`);
  window.location.assign('/alran-host/login');
}

/**
 * The account of this Alran instance: the Ottili Platform member the web host signed in.
 * Replaces the Stytch account list; there is exactly one account and it cannot be switched here.
 */
export function PlatformAccountPanel() {
  const [state, setState] = useState<AccountState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let alive = true;
    window.electronAPI.account
      .getState()
      .then((next) => { if (alive) setState(next); })
      .catch((reason: unknown) => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { alive = false; };
  }, []);

  const member = state?.member ?? null;
  const name = state?.profile?.displayName ?? member?.displayName ?? null;

  return (
    <div className="platform-account-panel provider-panel flex flex-col" data-testid="platform-account-panel">
      <div className="provider-panel-header mb-5 pb-4 border-b border-[var(--nim-border)]">
        <h3 className="provider-panel-title text-xl font-semibold leading-tight mb-1.5 text-[var(--nim-text)]">Account</h3>
        <p className="provider-panel-description text-[13px] leading-relaxed text-[var(--nim-text-muted)]">
          Alran uses your Ottili Platform account. Projects, files, chats and settings belong to this account and its company.
        </p>
      </div>
      {error && <p className="text-[13px] text-[var(--nim-error)]" role="alert">{error}</p>}
      {!state && !error && <p className="text-[13px] text-[var(--nim-text-muted)]">Loading account...</p>}
      {state && !state.signedIn && (
        <p className="text-[13px] text-[var(--nim-text-muted)]" data-testid="platform-account-signed-out">
          This Alran instance is not connected to an Ottili Platform account.
        </p>
      )}
      {state?.signedIn && member && (
        <div className="provider-panel-section py-4 mb-4 select-text">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[13px] m-0">
            <dt className="text-[var(--nim-text-muted)]">Name</dt>
            <dd className="m-0 text-[var(--nim-text)]" data-testid="platform-account-name">{name ?? 'Not set in your Ottili profile'}</dd>
            <dt className="text-[var(--nim-text-muted)]">Member ID</dt>
            <dd className="m-0 font-mono text-[var(--nim-text)]" data-testid="platform-account-subject">{member.subjectId}</dd>
            <dt className="text-[var(--nim-text-muted)]">Company</dt>
            <dd className="m-0 font-mono text-[var(--nim-text)]" data-testid="platform-account-company">{member.companyId}</dd>
          </dl>
          {state.profileError && (
            <p className="mt-3 text-[13px] text-[var(--nim-warning)]" role="status">
              Your Ottili profile could not be read: {state.profileError}
            </p>
          )}
          <button
            type="button"
            className="mt-4 rounded border border-[var(--nim-border)] bg-transparent px-3 py-1.5 text-xs text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] disabled:opacity-50"
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true);
              signOutOfPlatform().catch((reason: unknown) => {
                setSigningOut(false);
                setError(reason instanceof Error ? reason.message : String(reason));
              });
            }}
          >
            {signingOut ? 'Signing out...' : 'Sign out of Ottili Platform'}
          </button>
        </div>
      )}
    </div>
  );
}
