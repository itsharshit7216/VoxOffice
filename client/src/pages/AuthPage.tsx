import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Mail, Radio, ShieldCheck } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import {
  loginUser,
  registerUser,
  resendConfirmationEmail,
  sendPasswordResetEmail,
  signOutUser,
  updateUserPassword,
  verifyRecoveryOtp,
  verifySignupOtp,
  verifyTokenHashLink,
} from '@/services/api';
import type { AuthUser } from '@/types';

export type AuthMode =
  | 'login'
  | 'register'
  | 'verify-signup'
  | 'forgot-password'
  | 'reset-password'
  | 'confirm-link';

interface AuthPageProps {
  initialMode?: AuthMode;
  hasRecoverySession?: boolean;
  onAuthenticated: (user: AuthUser) => void;
  onRecoveryModeChange?: (active: boolean) => void;
  onRecoveryComplete?: (user: AuthUser) => void;
}

const ROUTE_FOR_MODE: Record<AuthMode, string> = {
  login: '/login',
  register: '/signup',
  'verify-signup': '/verify-email',
  'forgot-password': '/forgot-password',
  'reset-password': '/reset-password',
  'confirm-link': '/auth/confirm',
};

function sanitizeOtpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 8);
}

function getSafeNextPath(search: string): string {
  const raw = new URLSearchParams(search).get('next') || '';
  if (raw.startsWith('/room/') && !raw.includes('//') && !raw.includes('\\')) {
    return raw;
  }
  return '/';
}

export function AuthPage({
  initialMode = 'login',
  hasRecoverySession = false,
  onAuthenticated,
  onRecoveryModeChange,
  onRecoveryComplete,
}: AuthPageProps) {
  const navigate = useNavigate();
  const location = useLocation();

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const prevInitialModeRef = useRef(initialMode);

  useEffect(() => {
    if (prevInitialModeRef.current === initialMode) return;
    prevInitialModeRef.current = initialMode;
    setMode((current) => {
      if (current !== initialMode) {
        setError(null);
        setNotice(null);
      }
      return initialMode;
    });
    if (initialMode !== 'forgot-password') {
      setResetSent(false);
    }
    if (initialMode !== 'verify-signup' && initialMode !== 'forgot-password') {
      setOtpCode('');
    }
  }, [initialMode]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resendCooldown]);

  useEffect(() => {
    if (mode !== 'confirm-link') return;
    const params = new URLSearchParams(location.search);
    const tokenHash = params.get('token_hash') || '';
    const rawType = params.get('type') || 'email';
    const allowedTypes = ['email', 'recovery', 'invite', 'email_change', 'signup', 'magiclink'] as const;
    const otpType = allowedTypes.includes(rawType as (typeof allowedTypes)[number])
      ? (rawType as (typeof allowedTypes)[number])
      : 'email';

    if (!tokenHash) {
      setError('Verification link is incomplete or missing token.');
      setMode('login');
      return;
    }

    let cancelled = false;
    setSubmitting(true);
    setError(null);
    if (otpType === 'recovery') {
      onRecoveryModeChange?.(true);
    }

    void verifyTokenHashLink(tokenHash, otpType)
      .then((res) => {
        if (cancelled) return;
        if (res.isRecovery) {
          setMode('reset-password');
          setNotice('Identity verified. Choose a new password below.');
          navigate('/reset-password', { replace: true });
        } else if (res.user) {
          onAuthenticated(res.user);
          navigate(getSafeNextPath(location.search), { replace: true });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (otpType === 'recovery') {
          onRecoveryModeChange?.(false);
        }
        setError(err instanceof Error ? err.message : 'Verification link expired or invalid.');
        setMode(otpType === 'recovery' ? 'forgot-password' : 'login');
      })
      .finally(() => {
        if (!cancelled) setSubmitting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, location.search, navigate, onAuthenticated, onRecoveryModeChange]);

  const goToMode = (nextMode: AuthMode, keepEmail = true) => {
    setError(null);
    setNotice(null);
    setPassword('');
    setConfirmPassword('');
    setOtpCode('');
    setResetSent(false);
    if (!keepEmail) setEmail('');
    setMode(nextMode);
    const targetPath = ROUTE_FOR_MODE[nextMode];
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const user = await loginUser(email, password);
      onAuthenticated(user);
      navigate(getSafeNextPath(location.search), { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Authentication failed';
      if (message.toLowerCase().includes('email not confirmed')) {
        setNotice(
          `Your email (${email.trim().toLowerCase()}) is not verified yet. Enter your verification code or resend it below.`
        );
        setMode('verify-signup');
        navigate('/verify-email');
      } else {
        setError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await registerUser(email, password);
      if (res.needsEmailConfirmation) {
        setNotice(
          `We sent a verification code & confirmation link to ${email.trim().toLowerCase()}.`
        );
        setResendCooldown(60);
        setOtpCode('');
        setMode('verify-signup');
        navigate('/verify-email');
      } else if (res.user) {
        onAuthenticated(res.user);
        navigate(getSafeNextPath(location.search), { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySignupOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.trim().length < 6) {
      setError('Enter the verification code sent to your email.');
      return;
    }
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const user = await verifySignupOtp(email, otpCode);
      onAuthenticated(user);
      navigate(getSafeNextPath(location.search), { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired verification code');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendSignup = async () => {
    if (!email.trim() || resendCooldown > 0) return;
    setError(null);
    try {
      await resendConfirmationEmail(email);
      setResendCooldown(60);
      setNotice(`Verification code resent to ${email.trim().toLowerCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend verification email');
    }
  };

  const handleSendResetEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await sendPasswordResetEmail(email);
      setResetSent(true);
      setResendCooldown(60);
      setOtpCode('');
      setNotice(
        `Reset code and recovery link sent to ${email.trim().toLowerCase()}. Check your inbox.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset email');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendRecovery = async () => {
    if (!email.trim() || resendCooldown > 0) return;
    setError(null);
    try {
      await sendPasswordResetEmail(email);
      setResendCooldown(60);
      setNotice(`Password reset code resent to ${email.trim().toLowerCase()}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend reset email');
    }
  };

  const handleVerifyRecoveryOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otpCode.trim().length < 6) {
      setError('Enter the recovery code sent to your email.');
      return;
    }
    setError(null);
    setNotice(null);
    setSubmitting(true);
    onRecoveryModeChange?.(true);
    try {
      await verifyRecoveryOtp(email, otpCode);
      setMode('reset-password');
      setOtpCode('');
      setPassword('');
      setConfirmPassword('');
      setNotice('Code verified. Set your new password below.');
      navigate('/reset-password', { replace: true });
    } catch (err) {
      onRecoveryModeChange?.(false);
      setError(err instanceof Error ? err.message : 'Invalid or expired recovery code');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const user = await updateUserPassword(password);
      if (onRecoveryComplete) {
        onRecoveryComplete(user);
      } else {
        onRecoveryModeChange?.(false);
        onAuthenticated(user);
      }
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBackFromRecovery = () => {
    onRecoveryModeChange?.(false);
    void signOutUser();
    goToMode('login');
  };

  const heading =
    mode === 'login'
      ? 'Sign in'
      : mode === 'register'
      ? 'Create account'
      : mode === 'verify-signup'
      ? 'Verify your email'
      : mode === 'forgot-password'
      ? resetSent
        ? 'Enter recovery code'
        : 'Forgot password'
      : mode === 'reset-password'
      ? 'Set new password'
      : 'Verifying link...';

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

          <h1 className="text-base font-semibold text-slate-900">{heading}</h1>

          {error && (
            <div className="mt-4 rounded-lg border border-rose-500/35 bg-rose-500/15 backdrop-blur-md px-3 py-2 text-xs text-rose-700 font-medium">
              {error}
            </div>
          )}

          {notice && (
            <div className="mt-4 rounded-lg border border-emerald-500/35 bg-emerald-500/15 backdrop-blur-md px-3 py-2 text-xs text-emerald-900 space-y-1">
              <p>{notice}</p>
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="mt-5 space-y-4">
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
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-medium text-slate-700">Password</label>
                  <button
                    type="button"
                    onClick={() => goToMode('forgot-password')}
                    className="text-[11px] font-medium text-violet-700 hover:text-violet-950 transition"
                  >
                    Forgot password?
                  </button>
                </div>
                <input
                  type="password"
                  required
                  minLength={6}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Please wait...' : 'Continue'}</span>
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegister} className="mt-5 space-y-4">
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
                  autoComplete="new-password"
                  placeholder="Minimum 6 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Please wait...' : 'Create account'}</span>
              </button>
            </form>
          )}

          {mode === 'verify-signup' && (
            <form onSubmit={handleVerifySignupOtp} className="mt-5 space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl glass-subpanel p-3 text-xs text-slate-700">
                <Mail className="h-4 w-4 shrink-0 text-violet-700 mt-0.5" />
                <p>
                  Enter the verification code sent to{' '}
                  <span className="font-semibold text-slate-900">
                    {email.trim().toLowerCase() || 'your email'}
                  </span>
                  , or click the confirmation link in the email.
                </p>
              </div>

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
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Verification code (OTP)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={8}
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(sanitizeOtpInput(e.target.value))}
                  className="w-full rounded-lg glass-input px-3 py-2 text-sm font-mono tracking-[0.28em] text-center text-slate-900 placeholder:text-slate-400 transition"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || otpCode.length < 6}
                className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Verifying...' : 'Verify & Continue'}</span>
              </button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  disabled={resendCooldown > 0 || !email.trim()}
                  onClick={() => void handleResendSignup()}
                  className="font-medium text-violet-700 hover:text-violet-950 disabled:opacity-50 transition"
                >
                  {resendCooldown > 0 ? `Resend code in ${resendCooldown}s` : 'Resend code'}
                </button>
                <button
                  type="button"
                  onClick={() => goToMode('login')}
                  className="text-slate-600 hover:text-slate-950 font-medium transition"
                >
                  Back to Sign in
                </button>
              </div>
            </form>
          )}

          {mode === 'forgot-password' && !resetSent && (
            <form onSubmit={handleSendResetEmail} className="mt-5 space-y-4">
              <p className="text-xs text-slate-600">
                Enter your account email and we will send you a password reset code and recovery link.
              </p>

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

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Sending...' : 'Send Reset Code'}</span>
              </button>
            </form>
          )}

          {mode === 'forgot-password' && resetSent && (
            <form onSubmit={handleVerifyRecoveryOtp} className="mt-5 space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl glass-subpanel p-3 text-xs text-slate-700">
                <KeyRound className="h-4 w-4 shrink-0 text-violet-700 mt-0.5" />
                <p>
                  Enter the recovery code sent to{' '}
                  <span className="font-semibold text-slate-900">{email.trim().toLowerCase()}</span>
                  , or open the reset link in your email.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Recovery code (OTP)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={8}
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(sanitizeOtpInput(e.target.value))}
                  className="w-full rounded-lg glass-input px-3 py-2 text-sm font-mono tracking-[0.28em] text-center text-slate-900 placeholder:text-slate-400 transition"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || otpCode.length < 6}
                className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Verifying...' : 'Verify Code'}</span>
              </button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  disabled={resendCooldown > 0}
                  onClick={() => void handleResendRecovery()}
                  className="font-medium text-violet-700 hover:text-violet-950 disabled:opacity-50 transition"
                >
                  {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend email'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResetSent(false);
                    setError(null);
                    setNotice(null);
                  }}
                  className="text-slate-600 hover:text-slate-950 font-medium transition"
                >
                  Change email
                </button>
              </div>
            </form>
          )}

          {mode === 'reset-password' && (
            hasRecoverySession ? (
              <form onSubmit={handleUpdatePassword} className="mt-5 space-y-4">
                <div className="flex items-start gap-2.5 rounded-xl glass-subpanel p-3 text-xs text-slate-700">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" />
                  <p>Choose a strong new password (at least 6 characters) for your account.</p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    placeholder="Minimum 6 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    placeholder="Re-enter password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 inline-flex items-center justify-center gap-2 transition disabled:opacity-55"
                >
                  {submitting && <LoadingSpinner className="h-4 w-4" />}
                  <span>{submitting ? 'Updating...' : 'Update Password'}</span>
                </button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={handleBackFromRecovery}
                    className="text-xs text-slate-600 hover:text-slate-950 font-medium transition"
                  >
                    Cancel and return to Sign in
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-5 space-y-4">
                <p className="text-xs text-slate-600">
                  Your password recovery link or session has expired. Request a new reset code to continue.
                </p>
                <button
                  type="button"
                  onClick={() => goToMode('forgot-password')}
                  className="w-full rounded-lg glass-btn-primary font-medium text-sm py-2 transition"
                >
                  Request Password Reset
                </button>
              </div>
            )
          )}

          {mode === 'confirm-link' && (
            <div className="mt-5 py-6 flex flex-col items-center justify-center gap-3 text-xs text-slate-700">
              <LoaderOne aria-hidden="true" />
              <span>Validating your verification token...</span>
            </div>
          )}

          {(mode === 'login' || mode === 'register' || mode === 'forgot-password') && (
            <div className="mt-5 pt-4 border-t border-white/30 flex items-center justify-center gap-4 text-center">
              {mode === 'forgot-password' ? (
                <button
                  type="button"
                  onClick={() => goToMode('login')}
                  className="inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-950 font-medium transition"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to Sign in
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => goToMode(mode === 'login' ? 'register' : 'login')}
                  className="text-xs text-slate-600 hover:text-slate-950 font-medium transition"
                >
                  {mode === 'login'
                    ? 'Need an account? Sign up'
                    : 'Already have an account? Sign in'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
