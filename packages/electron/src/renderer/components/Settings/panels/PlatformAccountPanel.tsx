import React, { useEffect, useState } from 'react';
import { t } from '../../../i18n';

type AccountState = Awaited<ReturnType<Window['electronAPI']['account']['getState']>>;

const DISPLAY_NAME_MAX = 120;

/** Sign out of the Ottili Platform: the web host ends the Platform session and its cookie. */
async function signOutOfPlatform(): Promise<void> {
  const response = await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  if (!response.ok) throw new Error(t('account.signOutFailed', { status: response.status }));
  window.location.assign('/alran-host/login');
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * The account of this Alran instance: the Ottili Platform member the web host signed in.
 * Replaces the Stytch account list; there is exactly one account and it cannot be switched here.
 * The member's name lives in their Ottili profile; it can be set here.
 */
export function PlatformAccountPanel() {
  const [state, setState] = useState<AccountState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    window.electronAPI.account
      .getState()
      .then((next) => {
        if (!alive) return;
        setState(next);
        setDraft(next.profile?.displayName ?? next.member?.displayName ?? '');
      })
      .catch((reason: unknown) => { if (alive) setError(messageOf(reason)); });
    return () => { alive = false; };
  }, []);

  const member = state?.member ?? null;
  const name = state?.profile?.displayName ?? member?.displayName ?? null;
  const trimmed = draft.trim();
  const canSave = !saving && trimmed.length > 0 && trimmed !== name && !state?.profileError;

  const saveName = () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    window.electronAPI.account
      .setDisplayName(trimmed)
      .then((next) => {
        setState(next);
        setDraft(next.profile?.displayName ?? trimmed);
        setSaved(true);
      })
      .catch((reason: unknown) => setError(messageOf(reason)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="platform-account-panel provider-panel flex flex-col" data-testid="platform-account-panel">
      <div className="provider-panel-header mb-5 pb-4 border-b border-[var(--nim-border)]">
        <h3 className="provider-panel-title text-xl font-semibold leading-tight mb-1.5 text-[var(--nim-text)]">{t('account.title')}</h3>
        <p className="provider-panel-description text-[13px] leading-relaxed text-[var(--nim-text-muted)]">{t('account.description')}</p>
      </div>
      {error && <p className="text-[13px] text-[var(--nim-error)]" role="alert">{error}</p>}
      {!state && !error && <p className="text-[13px] text-[var(--nim-text-muted)]">{t('account.loading')}</p>}
      {state && !state.signedIn && (
        <p className="text-[13px] text-[var(--nim-text-muted)]" data-testid="platform-account-signed-out">{t('account.signedOut')}</p>
      )}
      {state?.signedIn && member && (
        <div className="provider-panel-section py-4 mb-4 select-text">
          <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2 text-[13px] m-0">
            <dt className="text-[var(--nim-text-muted)]">{t('account.name')}</dt>
            <dd className="m-0 text-[var(--nim-text)]" data-testid="platform-account-name">
              <form
                className="platform-account-name-form flex items-center gap-2"
                onSubmit={(event) => { event.preventDefault(); if (canSave) saveName(); }}
              >
                <input
                  type="text"
                  className="min-w-0 flex-1 rounded border border-[var(--nim-border)] bg-[var(--nim-bg)] px-2 py-1 text-[13px] text-[var(--nim-text)]"
                  value={draft}
                  maxLength={DISPLAY_NAME_MAX}
                  placeholder={t('account.namePlaceholder')}
                  aria-label={t('account.name')}
                  data-testid="platform-account-name-input"
                  onChange={(event) => { setDraft(event.target.value); setSaved(false); }}
                />
                <button
                  type="submit"
                  className="rounded border border-[var(--nim-border)] bg-transparent px-3 py-1 text-xs text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] disabled:opacity-50"
                  disabled={!canSave}
                  data-testid="platform-account-name-save"
                >
                  {saving ? t('account.nameSaving') : t('account.nameSave')}
                </button>
              </form>
              {!name && <p className="mt-1 mb-0 text-xs text-[var(--nim-text-muted)]">{t('account.nameNotSet')}</p>}
              {saved && <p className="mt-1 mb-0 text-xs text-[var(--nim-text-muted)]" role="status">{t('account.nameSaved')}</p>}
            </dd>
            <dt className="text-[var(--nim-text-muted)]">{t('account.memberId')}</dt>
            <dd className="m-0 font-mono text-[var(--nim-text)]" data-testid="platform-account-subject">{member.subjectId}</dd>
            <dt className="text-[var(--nim-text-muted)]">{t('account.company')}</dt>
            <dd className="m-0 font-mono text-[var(--nim-text)]" data-testid="platform-account-company">{member.companyId}</dd>
          </dl>
          {state.profileError && (
            <p className="mt-3 text-[13px] text-[var(--nim-warning)]" role="status">
              {t('account.profileError', { error: state.profileError })}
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
                setError(messageOf(reason));
              });
            }}
          >
            {signingOut ? t('account.signingOut') : t('account.signOut')}
          </button>
        </div>
      )}
    </div>
  );
}
