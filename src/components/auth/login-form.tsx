'use client';

import { useEffect, useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { signIn, resetPassword, getUserRole } from '@/lib/firebase-auth';
import AuthShell from '@/components/auth/auth-shell';
import { RESET_EMAIL_KEY } from '@/components/auth/auth-action-handler';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Lock, Mail, Loader2, AlertCircle, CheckCircle, KeyRound, MailCheck } from 'lucide-react';

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [resetMode, setResetMode] = useState(searchParams.get('mode') === 'reset');
  const [resetSentTo, setResetSentTo] = useState('');

  // Arriving from the "Password updated" page: confirm it and prefill the email.
  useEffect(() => {
    if (searchParams.get('reset') !== 'success') return;
    setSuccess('Your password has been updated. Sign in with your new password.');
    try {
      const saved = sessionStorage.getItem(RESET_EMAIL_KEY);
      if (saved) {
        setEmail(saved);
        sessionStorage.removeItem(RESET_EMAIL_KEY);
      }
    } catch {
      /* ignore */
    }
  }, [searchParams]);
  
  // Get the redirect URL from query parameters
  const redirectUrl = searchParams.get('redirect');

  const resolveSafeRedirectTarget = (rawRedirect: string | null): string | null => {
    if (!rawRedirect) return null;

    let decoded = rawRedirect;
    try {
      decoded = decodeURIComponent(rawRedirect);
    } catch {
      // Keep original if query value was not URI-encoded.
    }

    const trimmed = decoded.trim();
    if (!trimmed.startsWith('/')) return null;
    if (trimmed.startsWith('//')) return null;
    if (trimmed.includes('..')) return null;
    if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/api/auth')) return null;
    return trimmed;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);

    if (resetMode) {
      // Password reset flow
      const result = await resetPassword(email);
      setLoading(false);

      if (result.error) {
        setError(result.error);
      } else {
        setResetSentTo(email.trim());
      }
    } else {
      // Login flow
      const result = await signIn(email, password);
      
      if (result.error) {
        setLoading(false);
        setError(result.error);
        setPassword('');
      } else if (result.user) {
        const userEmail = result.user.email;
        if (!userEmail) {
          setLoading(false);
          setError('No email found for user');
          return;
        }

        // Create server session cookie immediately to avoid race conditions
        try {
          // Force refresh the ID token to ensure latest claims
          const idToken = await result.user.getIdToken(true);
          const sessionResponse = await fetch('/api/auth/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          });
          
          // Ensure session cookie is set before proceeding
          if (!sessionResponse.ok) {
            console.error('Failed to create session cookie');
          }
          
          // Wait longer to ensure cookie is fully set and available for next request
          // The cookie needs to be in the response headers before navigation
          await new Promise(resolve => setTimeout(resolve, 300));
        } catch (error) {
          console.error('Error creating session:', error);
        }

        // Check user role from custom claims (single source of truth)
        let role: 'super-admin' | 'admin' | 'mentor' | 'participant' | null = null;
        try {
          // Get role from custom claims
          role = await getUserRole(userEmail);
          console.log('[Login] User role from custom claims:', role);

          if (!role) {
            console.error('[Login] No role found - user may need role assignment');
            setLoading(false);
            setError('No role assigned to this account. Your administrator needs to assign a role (participant, mentor, admin, or super-admin) in the User Management panel. Please contact your administrator.');
            return;
          }
        } catch (error) {
          console.error('[Login] Error detecting user role:', error);
          setLoading(false);
          setError('Failed to determine account permissions');
          return;
        }

        // Handle redirect URL if present
        if (redirectUrl) {
          const safeDestination = resolveSafeRedirectTarget(redirectUrl);
          if (safeDestination) {
            console.log('[Login] Redirecting to:', safeDestination, 'from redirect parameter');
            window.location.href = safeDestination;
            return;
          }
          console.warn('[Login] Ignoring unsafe redirect parameter:', redirectUrl);
        }

        // Get the appropriate default redirect URL based on role and permissions
        try {
          const redirectResponse = await fetch('/api/auth/redirect-url');
          if (redirectResponse.ok) {
            const { redirectUrl: defaultRedirect } = await redirectResponse.json();
            const safeDefaultRedirect = resolveSafeRedirectTarget(defaultRedirect) || '/profile';
            console.log('[Login] Redirecting to:', safeDefaultRedirect, 'based on role and permissions');
            window.location.href = safeDefaultRedirect;
            return;
          }
        } catch (error) {
          console.error('[Login] Error getting redirect URL:', error);
        }

        // Fallback redirect based on role
        if (role === 'super-admin') {
          console.log('[Login] Super admin detected, redirecting to /admin');
          window.location.href = '/admin';
          return;
        }

        if (role === 'admin') {
          console.log('[Login] Admin detected, redirecting to /profile (fallback)');
          window.location.href = '/profile';
          return;
        }

        if (role === 'mentor' || role === 'participant') {
          console.log('[Login] Participant/Mentor detected, redirecting to /profile');
          window.location.href = '/profile';
          return;
        }

        // Final fallback
        console.warn('[Login] Unexpected role, redirecting to profile');
        window.location.href = '/profile';
        return;
      } else {
        setLoading(false);
      }
    }
  };

  const switchMode = (toReset: boolean) => {
    setResetMode(toReset);
    setResetSentTo('');
    setError('');
    setSuccess('');
    setPassword('');
  };

  if (resetMode && resetSentTo) {
    return (
      <AuthShell
        title="Check your email"
        icon={<MailCheck className="h-6 w-6" />}
        description={
          <>
            If there&apos;s a SCAGO Portal account for <span className="font-medium text-stone-800">{resetSentTo}</span>, we&apos;ve
            sent it a link to choose a new password.
          </>
        }
      >
        <div className="space-y-4">
          <ul className="space-y-1.5 rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-600">
            <li>The email comes from <span className="font-medium text-stone-800">SCAGO Portal</span> and can take a few minutes.</li>
            <li>Not there? Check your junk or spam folder.</li>
            <li>The link works once, for 1 hour.</li>
          </ul>
          <Button className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]" onClick={() => switchMode(false)} type="button">
            Back to sign in
          </Button>
          <p className="text-center text-sm text-stone-600">
            Wrong address?{' '}
            <button
              type="button"
              className="font-medium text-[#C8262A] underline-offset-2 hover:underline"
              onClick={() => setResetSentTo('')}
            >
              Try again
            </button>
          </p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={resetMode ? 'Forgot your password?' : 'Sign in'}
      description={
        resetMode
          ? "Enter the email you use for the portal and we'll send you a link to choose a new password."
          : 'Welcome back. Sign in to access your portal.'
      }
      icon={resetMode ? <KeyRound className="h-6 w-6" /> : <Lock className="h-6 w-6" />}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {success && (
          <Alert className="border-green-200 bg-green-50 text-green-800">
            <CheckCircle className="h-4 w-4 !text-green-700" />
            <AlertDescription>{success}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <div className="relative">
            <Mail className="absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11 pl-10"
              required
              disabled={loading}
              autoFocus={resetMode}
            />
          </div>
        </div>

        {!resetMode && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">Password</Label>
              <button
                type="button"
                className="text-sm font-medium text-[#C8262A] underline-offset-2 hover:underline disabled:opacity-50"
                onClick={() => switchMode(true)}
                disabled={loading}
              >
                Forgot password?
              </button>
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11 pl-10"
                required
                disabled={loading}
                autoFocus={Boolean(email) && !resetMode}
              />
            </div>
          </div>
        )}

        <Button type="submit" className="h-11 w-full bg-[#C8262A] text-base hover:bg-[#a91f23]" disabled={loading}>
          {loading ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {resetMode ? 'Sending…' : 'Signing in…'}
            </>
          ) : resetMode ? (
            'Send reset link'
          ) : (
            'Sign in'
          )}
        </Button>

        {resetMode && (
          <p className="text-center text-sm">
            <button
              type="button"
              className="text-stone-600 underline-offset-2 hover:text-[#C8262A] hover:underline"
              onClick={() => switchMode(false)}
              disabled={loading}
            >
              Back to sign in
            </button>
          </p>
        )}
      </form>

      {!resetMode && (
        <p className="mt-6 border-t border-stone-100 pt-5 text-center text-sm text-stone-600">
          Don&apos;t have an account?{' '}
          <Button
            variant="link"
            onClick={() => router.push('/yep-register')}
            className="h-auto p-0 font-medium text-[#C8262A]"
            type="button"
          >
            Register here
          </Button>
        </p>
      )}
    </AuthShell>
  );
}
