import { useState } from 'react';
import { Radio } from 'lucide-react';
import { loginUser, registerUser, resendConfirmationEmail } from '@/services/api';
import type { AuthUser } from '@/types';

interface AuthPageProps {
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthPage({ onAuthenticated }: AuthPageProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmMessage, setConfirmMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setConfirmMessage(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const user = await loginUser(email, password);
        onAuthenticated(user);
      } else {
        const res = await registerUser(email, password);
        if (res.needsEmailConfirmation) {
          setConfirmMessage(
            `Confirmation link sent to ${email.trim().toLowerCase()}. Confirm your email, then sign in.`
          );
          setMode('login');
        } else if (res.user) {
          onAuthenticated(res.user);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (!email.trim()) return;
    setError(null);
    try {
      await resendConfirmationEmail(email);
      setConfirmMessage(`Confirmation email resent to ${email.trim().toLowerCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend confirmation');
    }
  };

  return (
    <div className="min-h-screen bg-transparent text-slate-900 flex items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="rounded-2xl glass-panel p-6">
          <div className="flex items-center gap-2.5 mb-5">
            <div className="h-8 w-8 rounded-lg glass-btn-primary text-white flex items-center justify-center">
              <Radio className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-slate-900">VoxBoard</span>
          </div>

          <h1 className="text-base font-semibold text-slate-900">
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </h1>

          {error && (
            <div className="mt-4 rounded-lg border border-rose-500/35 bg-rose-500/15 backdrop-blur-md px-3 py-2 text-xs text-rose-700 font-medium">
              {error}
            </div>
          )}

          {confirmMessage && (
            <div className="mt-4 rounded-lg border border-emerald-500/35 bg-emerald-500/15 backdrop-blur-md px-3 py-2 text-xs text-emerald-800 space-y-1.5">
              <p>{confirmMessage}</p>
              <button
                type="button"
                onClick={() => void handleResend()}
                className="underline font-medium text-emerald-900 hover:text-emerald-950"
              >
                Resend email
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Email</label>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="name@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Password</label>
              <input
                type="password"
                required
                minLength={6}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 transition disabled:opacity-50"
            >
              {submitting ? 'Please wait...' : mode === 'login' ? 'Continue' : 'Create account'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-white/30 text-center">
            <button
              type="button"
              onClick={() => {
                setMode((m) => (m === 'login' ? 'register' : 'login'));
                setError(null);
              }}
              className="text-xs text-slate-600 hover:text-slate-950 font-medium transition"
            >
              {mode === 'login'
                ? 'Need an account? Sign up'
                : 'Already have an account? Sign in'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
