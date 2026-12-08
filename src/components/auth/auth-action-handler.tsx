'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { applyActionCode, confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import AuthShell from '@/components/auth/auth-shell';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, Check, CheckCircle2, Eye, EyeOff, KeyRound, Link2Off, Loader2, MailCheck } from 'lucide-react';

const REDIRECT_SECONDS = 5;
const MIN_LENGTH = 8;
export const RESET_EMAIL_KEY = 'scago_reset_email';

type State =
  | { kind: 'checking' }
  | { kind: 'form'; email: string }
  | { kind: 'success'; email: string }
  | { kind: 'verified' }
  | { kind: 'invalid'; reason: 'expired' | 'used' | 'missing' | 'unsupported' };

/** Same-site path only: never redirect off the portal from a link parameter. */
function safePath(p: string | null): string | null {
  if (!p || !p.startsWith('/') || p.startsWith('//') || p.includes('\\') || p.includes('..')) return null;
  if (p === '/login' || p.startsWith('/login?') || p.startsWith('/auth/')) return null;
  return p;
}

function codeErrorReason(code: string | undefined): 'expired' | 'used' {
  return code === 'auth/expired-action-code' ? 'expired' : 'used';
}

export default function AuthActionHandler() {
  const params = useSearchParams();
  const mode = params.get('mode');
  const oobCode = params.get('oobCode');
  const continuePath = safePath(params.get('continue'));

  const [state, setState] = useState<State>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(REDIRECT_SECONDS);
  const ran = useRef(false);

  const loginHref = useMemo(() => {
    const q = new URLSearchParams({ reset: 'success' });
    if (continuePath) q.set('redirect', continuePath);
    return `/login?${q.toString()}`;
  }, [continuePath]);

  // Check the link once.
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (!oobCode) {
      setState({ kind: 'invalid', reason: 'missing' });
      return;
    }
    if (mode === 'resetPassword') {
      verifyPasswordResetCode(auth, oobCode)
        .then((email) => setState({ kind: 'form', email }))
        .catch((e) => setState({ kind: 'invalid', reason: codeErrorReason(e?.code) }));
    } else if (mode === 'verifyEmail') {
      applyActionCode(auth, oobCode)
        .then(() => setState({ kind: 'verified' }))
        .catch((e) => setState({ kind: 'invalid', reason: codeErrorReason(e?.code) }));
    } else {
      setState({ kind: 'invalid', reason: 'unsupported' });
    }
  }, [mode, oobCode]);

  // After success: count down, then go to sign-in.
  useEffect(() => {
    if (state.kind !== 'success') return;
    if (secondsLeft <= 0) {
      window.location.assign(loginHref);
      return;
    }
    const t = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [state.kind, secondsLeft, loginHref]);

  const longEnough = password.length >= MIN_LENGTH;
  const matches = password.length > 0 && password === confirm;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (state.kind !== 'form' || !oobCode) return;
    setError('');
    if (!longEnough) return setError(`Your password needs at least ${MIN_LENGTH} characters.`);
    if (!matches) return setError("The two passwords don't match.");
    setSaving(true);
    try {
      await confirmPasswordReset(auth, oobCode, password);
      try {
        sessionStorage.setItem(RESET_EMAIL_KEY, state.email);
      } catch {
        /* private mode: the email just won't be prefilled */
      }
      setState({ kind: 'success', email: state.email });
    } catch (err: any) {
      const code = err?.code as string | undefined;
      if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
        setState({ kind: 'invalid', reason: codeErrorReason(code) });
      } else if (code === 'auth/weak-password' || code === 'auth/password-does-not-meet-requirements') {
        setError('That password is too weak. Try a longer one with a mix of letters, numbers and symbols.');
      } else if (code === 'auth/network-request-failed') {
        setError('No connection. Check your internet and try again.');
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  if (state.kind === 'checking') {
    return (
      <AuthShell title="Checking your link" icon={<KeyRound className="h-6 w-6" />}>
        <div className="flex items-center justify-center gap-2 py-4 text-sm text-stone-600">
          <Loader2 className="h-4 w-4 animate-spin text-[#C8262A]" /> One moment…
        </div>
      </AuthShell>
    );
  }

  if (state.kind === 'invalid') {
    const copy = {
      expired: 'This password link has expired. Links work for 1 hour. Request a new one and use it right away.',
      used: 'This link has already been used or is no longer valid. If you already set a new password, just sign in.',
      missing: 'This link is incomplete. Open the link from your email again, or request a new one.',
      unsupported: "This link isn't one the portal can open. Request a new password link below.",
    }[state.reason];
    return (
      <AuthShell title="This link can't be used" description={copy} icon={<Link2Off className="h-6 w-6" />}>
        <div className="space-y-3">
          <Button asChild className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]">
            <a href="/login?mode=reset">Send me a new link</a>
          </Button>
          <Button asChild variant="outline" className="h-11 w-full text-base">
            <a href="/login">Back to sign in</a>
          </Button>
        </div>
      </AuthShell>
    );
  }

  if (state.kind === 'verified') {
    return (
      <AuthShell title="Email confirmed" description="Thanks! Your email address is confirmed." icon={<MailCheck className="h-6 w-6" />} tone="success">
        <Button asChild className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]">
          <a href="/login">Go to sign in</a>
        </Button>
      </AuthShell>
    );
  }

  if (state.kind === 'success') {
    const pct = ((REDIRECT_SECONDS - secondsLeft) / REDIRECT_SECONDS) * 100;
    return (
      <AuthShell
        title="Password updated"
        description={
          <>
            Your password for <span className="font-medium text-stone-800">{state.email}</span> has been changed. You can now sign
            in with your new password.
          </>
        }
        icon={<CheckCircle2 className="h-7 w-7" />}
        tone="success"
      >
        <div role="status" aria-live="polite" className="space-y-4">
          <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
            Taking you to the sign-in page in {secondsLeft} second{secondsLeft === 1 ? '' : 's'}…
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-green-100">
              <div className="h-full bg-green-600 transition-all duration-1000 ease-linear" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <Button asChild className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]">
            <a href={loginHref}>Sign in now</a>
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Choose a new password"
      description={
        <>
          For <span className="font-medium text-stone-800">{state.email}</span>
        </>
      }
      icon={<KeyRound className="h-6 w-6" />}
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {/* Lets password managers save the new password against the right account. */}
        <input type="email" name="email" autoComplete="username" value={state.email} readOnly hidden />

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <Label htmlFor="new-password">New password</Label>
          <div className="relative">
            <Input
              id="new-password"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-11 pr-11"
              autoFocus
              disabled={saving}
              aria-describedby="pw-rules"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-stone-500 hover:text-stone-800"
              aria-label={show ? 'Hide password' : 'Show password'}
            >
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm-password">Confirm new password</Label>
          <Input
            id="confirm-password"
            type={show ? 'text' : 'password'}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="h-11"
            disabled={saving}
          />
        </div>

        <ul id="pw-rules" className="space-y-1 text-sm">
          <Rule ok={longEnough}>At least {MIN_LENGTH} characters</Rule>
          <Rule ok={matches}>Both passwords match</Rule>
        </ul>

        <Button
          type="submit"
          className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]"
          disabled={saving || !longEnough || !matches}
        >
          {saving ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…
            </>
          ) : (
            'Save new password'
          )}
        </Button>
        <p className="text-center text-sm">
          <a href="/login" className="text-stone-600 underline-offset-2 hover:text-[#C8262A] hover:underline">
            Back to sign in
          </a>
        </p>
      </form>
    </AuthShell>
  );
}

function Rule({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className={`flex items-center gap-2 ${ok ? 'text-green-700' : 'text-stone-500'}`}>
      <span
        className={`flex h-4 w-4 items-center justify-center rounded-full border ${ok ? 'border-green-600 bg-green-600 text-white' : 'border-stone-300'}`}
      >
        {ok && <Check className="h-3 w-3" />}
      </span>
      {children}
    </li>
  );
}
