import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { api, errorText } from '../api/client';
import { useApp } from '../app-context';
import { FROM_CHAT, isFromChat, localPath } from '../local-path';

type Mode = 'login' | 'signup' | 'reset';

const TITLES: Record<Mode, string> = { login: 'Log in', signup: 'Create account', reset: 'Reset your password' };
/** Must match the API's PASSWORD_MIN; the API checks it again. */
const PASSWORD_MIN = 8;

const inputClass = 'mt-1 w-full rounded-lg border border-line bg-white px-3 py-2';
const primaryClass = 'w-full rounded-lg bg-accent py-2.5 font-medium text-white hover:bg-accent-hover disabled:bg-slate-200 disabled:text-slate-400';
const linkClass = 'text-sm text-accent underline-offset-2 hover:underline';

/**
 * Log in with email + password. Creating an account and resetting a password share one
 * flow: email → a 6-digit code is emailed → the code and a new password → logged in.
 */
export function LoginPage() {
  const { refreshMe } = useApp();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [params] = useSearchParams();
  const next = localPath(params.get('next')) ?? '/assistant';

  // "Sign up" in the header opens this page in its create-account mode.
  const wanted: Mode = params.get('mode') === 'signup' ? 'signup' : 'login';
  const [mode, setMode] = useState<Mode>(wanted);
  const [codeSent, setCodeSent] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [fullName, setFullName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function switchTo(next: Mode) {
    setMode(next);
    setCodeSent(false);
    setPassword('');
    setCode('');
    setError(null);
  }
  useEffect(() => {
    switchTo(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the link changes the mode
  }, [wanted]);


  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function loggedIn(to: string) {
    await refreshMe();
    navigate(to, isFromChat(state) ? { state: FROM_CHAT } : undefined);
  }

  const logIn = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('/auth/login', { method: 'POST', body: { email, password } });
      await loggedIn(next);
    });
  };

  const requestCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('/auth/request-code', { method: 'POST', body: { email } });
      setCodeSent(true);
    });
  };

  const setNewPassword = (e: FormEvent) => {
    e.preventDefault();
    if (password.length < PASSWORD_MIN) {
      setError(`Your password needs at least ${PASSWORD_MIN} characters.`);
      return;
    }
    void run(async () => {
      // Sign-up also sends name and date of birth, so a new patient can book straight away.
      const profile = mode === 'signup' ? { fullName, dateOfBirth } : {};
      await api('/auth/set-password', { method: 'POST', body: { email, code, password, ...profile } });
      await loggedIn(next);
    });
  };

  const emailField = (
    <label className="block">
      <span className="text-sm">Email</span>
      <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
    </label>
  );

  return (
    <div className="card mx-auto mt-4 max-w-sm space-y-6 p-6 shadow-md sm:mt-10 sm:p-8">
      <h1 className="text-2xl">{TITLES[mode]}</h1>

      {mode === 'login' && (
        <form onSubmit={logIn} className="space-y-3">
          {emailField}
          <label className="block">
            <span className="text-sm">Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />
          </label>
          <button disabled={busy} className={primaryClass}>
            Log in
          </button>
          <div className="flex justify-between">
            <button type="button" onClick={() => switchTo('signup')} className={linkClass}>
              Create an account
            </button>
            <button type="button" onClick={() => switchTo('reset')} className={linkClass}>
              Forgot password?
            </button>
          </div>
        </form>
      )}

      {mode !== 'login' && !codeSent && (
        <form onSubmit={requestCode} className="space-y-3">
          <p className="text-sm text-slate-600">
            {mode === 'signup'
              ? "We'll email you a 6-digit code to check the address is yours."
              : "We'll email you a 6-digit code so you can choose a new password."}
          </p>
          {emailField}
          <button disabled={busy} className={primaryClass}>
            Email me a code
          </button>
        </form>
      )}

      {mode !== 'login' && codeSent && (
        <form onSubmit={setNewPassword} className="space-y-3">
          <p className="text-sm text-slate-600">
            If <strong>{email}</strong> can receive email, a 6-digit code is on its way. It expires in 10 minutes.
          </p>
          <label className="block">
            <span className="text-sm">Code</span>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className={`${inputClass} font-mono tracking-widest`}
            />
          </label>
          <label className="block">
            <span className="text-sm">{mode === 'signup' ? 'Choose a password' : 'New password'}</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />
            <span className="text-xs text-slate-500">At least {PASSWORD_MIN} characters.</span>
          </label>
          {mode === 'signup' && (
            <fieldset className="space-y-3 rounded border border-slate-200 p-3">
              <legend className="px-1 text-sm text-slate-600">Your details (needed to book)</legend>
              <label className="block">
                <span className="text-sm">Full name</span>
                <input autoComplete="name" required maxLength={100} value={fullName} onChange={(e) => setFullName(e.target.value)} className={inputClass} />
              </label>
              <label className="block">
                <span className="text-sm">Date of birth</span>
                <input type="date" required value={dateOfBirth} onChange={(e) => setDateOfBirth(e.target.value)} className={inputClass} />
              </label>
            </fieldset>
          )}
          <button disabled={busy} className={primaryClass}>
            {mode === 'signup' ? 'Create account' : 'Save new password'}
          </button>
          <button type="button" onClick={() => setCodeSent(false)} className="w-full text-sm text-slate-500">
            Use a different email
          </button>
        </form>
      )}

      {mode !== 'login' && (
        <button type="button" onClick={() => switchTo('login')} className={linkClass}>
          Back to log in
        </button>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
