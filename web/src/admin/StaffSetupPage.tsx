import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText } from '../api/client';
import { LogoMark } from '../components/LogoMark';

const PASSWORD_MIN = 8;

/**
 * A new staff member (or one whose admin sent a new code) chooses a password with the
 * emailed code, and is logged in. The code is the only proof: one person, one account.
 */
export function StaffSetupPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('/staff/auth/set-password', { method: 'POST', body: { email, code, password } });
      queryClient.removeQueries({ queryKey: ['staff-me'] });
      navigate('/admin');
    } catch (err) {
      setError(errorText(err));
    }
  }

  const input = 'mt-1 w-full rounded-lg border border-line bg-white px-3 py-1.5';
  return (
    <div className="min-h-screen bg-page px-4 pt-16">
      <div className="card mx-auto max-w-sm space-y-4 p-6 shadow-md sm:p-8">
        <LogoMark />
        <h1 className="text-2xl">Set your password</h1>
        <p className="text-sm text-ink-muted">Use the 6-digit code from the email your clinic admin sent you.</p>
        <form onSubmit={submit} className="space-y-3">
          <label className="block">
            <span className="text-sm">Work email</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
          </label>
          <label className="block">
            <span className="text-sm">Code</span>
            <input inputMode="numeric" autoComplete="one-time-code" required pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.trim())} className={input} />
          </label>
          <label className="block">
            <span className="text-sm">New password</span>
            <input type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} value={password} onChange={(e) => setPassword(e.target.value)} className={input} />
            <span className="text-xs text-ink-muted">At least {PASSWORD_MIN} characters.</span>
          </label>
          <button className="w-full rounded-lg bg-accent py-2 font-medium text-white hover:bg-accent-hover">Set password and log in</button>
        </form>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <Link to="/admin/login" className="block text-sm text-accent underline">
          Back to staff login
        </Link>
      </div>
    </div>
  );
}
