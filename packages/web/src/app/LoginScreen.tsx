import { useState } from 'react';
import { services } from '../services';

const ERRORS: Record<string, string> = {
  login_expired: 'The sign-in link expired. Please sign in again.',
  handoff_failed: 'Sign-in could not be completed. Please try again.',
  missing_handoff: 'Sign-in was cancelled.',
};

export function LoginScreen({ devPasswordLogin, error, onSignedIn }: { devPasswordLogin: boolean; error: string | null; onSignedIn: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [devError, setDevError] = useState<string | null>(null);

  return (
    <div className="alran-center alran-login">
      <div className="alran-card">
        <div className="alran-brand"><img src="/alran-icon.svg" alt="" />Alran</div>
        <p className="alran-note">Sign in with your Ottili account.</p>
        {error && <div className="alran-error" role="alert" data-login-error={error}>{ERRORS[error] ?? `Sign-in failed (${error}).`}</div>}
        <a className="alran-btn alran-btn-primary" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }} href={services.auth.loginUrl()} data-login="oidc">
          Sign in
        </a>
        {devPasswordLogin && (
          <form
            style={{ marginTop: 20, display: 'grid', gap: 6 }}
            data-login="dev"
            onSubmit={(e) => {
              e.preventDefault();
              setDevError(null);
              services.auth.devLogin(username, password).then(onSignedIn, (err: unknown) => setDevError(err instanceof Error ? err.message : String(err)));
            }}
          >
            <span className="alran-note">Local test Platform: password sign-in</span>
            <input className="alran-input" aria-label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            <input className="alran-input" aria-label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            <button className="alran-btn" type="submit">Sign in (test)</button>
            {devError && <div className="alran-error" role="alert">{devError}</div>}
          </form>
        )}
      </div>
    </div>
  );
}
