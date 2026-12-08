'use client';

import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  updatePassword as firebaseUpdatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
  User,
  AuthError,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { getIdTokenResult } from 'firebase/auth';
import { auth, db } from './firebase';

export type { User } from 'firebase/auth';

/**
 * Sign in with email and password
 */
export async function signIn(
  email: string,
  password: string
): Promise<{ user?: User; error?: string }> {
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    return { user: userCredential.user };
  } catch (error) {
    const authError = error as AuthError;
    let errorMessage = 'Failed to sign in';

    switch (authError.code) {
      case 'auth/invalid-email':
        errorMessage = 'Invalid email address';
        break;
      case 'auth/user-disabled':
        errorMessage = 'This account has been disabled';
        break;
      case 'auth/user-not-found':
        errorMessage = 'No account found with this email';
        break;
      case 'auth/wrong-password':
        errorMessage = 'Incorrect password';
        break;
      case 'auth/invalid-credential':
        errorMessage = 'Invalid email or password';
        break;
      case 'auth/too-many-requests':
        errorMessage = 'Too many failed attempts. Please try again later';
        break;
      default:
        errorMessage = authError.message;
    }

    console.error('Sign in error:', authError);
    return { error: errorMessage };
  }
}

/**
 * Sign up with email and password
 */
export async function signUp(
  email: string,
  password: string
): Promise<{ user?: User; error?: string }> {
  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    return { user: userCredential.user };
  } catch (error) {
    const authError = error as AuthError;
    let errorMessage = 'Failed to create account';

    switch (authError.code) {
      case 'auth/email-already-in-use':
        errorMessage = 'An account with this email already exists';
        break;
      case 'auth/invalid-email':
        errorMessage = 'Invalid email address';
        break;
      case 'auth/operation-not-allowed':
        errorMessage = 'Email/password accounts are not enabled';
        break;
      case 'auth/weak-password':
        errorMessage = 'Password is too weak. Please use at least 6 characters';
        break;
      default:
        errorMessage = authError.message;
    }

    console.error('Sign up error:', authError);
    return { error: errorMessage };
  }
}

/**
 * Sign out current user
 */
export async function signOut(): Promise<{ error?: string }> {
  try {
    await firebaseSignOut(auth);
    return {};
  } catch (error) {
    console.error('Sign out error:', error);
    return { error: 'Failed to sign out' };
  }
}

/**
 * Send password reset email
 */
export async function resetPassword(email: string): Promise<{ error?: string }> {
  // Preferred path: the portal sends its own branded email (see
  // /api/auth/password-reset). Fall back to Firebase's built-in email only
  // when the site has no email set up or the send failed.
  try {
    const res = await fetch('/api/auth/password-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (data?.ok) return {};
    if (!data?.fallback) return { error: data?.error || 'Failed to send reset email' };
  } catch {
    // Network or server error: fall through to Firebase's own email.
  }

  try {
    await sendPasswordResetEmail(auth, email);
    return {};
  } catch (error) {
    const authError = error as AuthError;
    let errorMessage = 'Failed to send reset email';

    switch (authError.code) {
      case 'auth/invalid-email':
        errorMessage = 'Invalid email address';
        break;
      case 'auth/user-not-found':
        // Same answer as when an account exists: don't reveal who has one.
        return {};
      default:
        errorMessage = authError.message;
    }

    console.error('Password reset error:', authError);
    return { error: errorMessage };
  }
}

/**
 * Check if user is super admin
 */
export async function isUserSuperAdmin(email: string | null): Promise<boolean> {
  if (!email) return false;

  try {
    if (auth.currentUser) {
      const token = await getIdTokenResult(auth.currentUser, true);
      if ((token.claims as any)?.role === 'super-admin') return true;
    }
    return false;
  } catch (error) {
    console.error('Error checking super admin status:', error);
    return false;
  }
}

/**
 * Check if user is admin (super-admin or regular admin)
 */
export async function isUserAdmin(email: string | null): Promise<boolean> {
  if (!email) return false;

  try {
    if (auth.currentUser) {
      const token = await getIdTokenResult(auth.currentUser, true);
      const role = (token.claims as any)?.role;
      if (role === 'super-admin' || role === 'admin') return true;
    }
    return false;
  } catch (error) {
    console.error('Error checking admin status:', error);
    return false;
  }
}

/**
 * Get user role (super-admin, admin, mentor, participant)
 */
export async function getUserRole(email: string | null): Promise<'super-admin' | 'admin' | 'mentor' | 'participant' | null> {
  if (!email) return null;

  try {
    if (auth.currentUser) {
      const token = await getIdTokenResult(auth.currentUser, true);
      const role = (token.claims as any)?.role as string | undefined;

      // Return exact role from custom claims
      if (role === 'super-admin') return 'super-admin';
      if (role === 'admin') return 'admin';
      if (role === 'mentor') return 'mentor';
      if (role === 'participant') return 'participant';
    }

    // No valid role found
    return null;
  } catch (error) {
    console.error('Error getting user role:', error);
    return null;
  }
}

/**
 * Subscribe to auth state changes
 */
export function onAuthChange(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

/**
 * Get current user
 */
export function getCurrentUser(): User | null {
  return auth.currentUser;
}

/**
 * Update password for current user (requires reauthentication)
 */
export async function updatePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ error?: string }> {
  const user = auth.currentUser;
  if (!user || !user.email) {
    return { error: 'No user is currently signed in' };
  }

  try {
    // Reauthenticate user before password change
    const credential = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticateWithCredential(user, credential);

    // Update password
    await firebaseUpdatePassword(user, newPassword);

    // A password change revokes every session that began before it, including
    // the portal's server session cookie, so the next page load would sign the
    // user out. Sign in again with the new password and reissue the cookie.
    try {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, newPassword));
      const idToken = await user.getIdToken(true);
      await fetch('/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
    } catch (sessionError) {
      // The password did change; at worst the user signs in again with it.
      console.warn('Could not refresh the session after a password change:', sessionError);
    }
    return {};
  } catch (error) {
    const authError = error as AuthError;
    let errorMessage = 'Failed to update password';

    switch (authError.code) {
      case 'auth/wrong-password':
      case 'auth/invalid-credential':
      case 'auth/invalid-login-credentials':
        errorMessage = 'Current password is incorrect';
        break;
      case 'auth/weak-password':
        errorMessage = 'New password is too weak. Please use at least 6 characters';
        break;
      case 'auth/requires-recent-login':
        errorMessage = 'Please sign out and sign back in before changing your password';
        break;
      default:
        errorMessage = authError.message;
    }

    console.error('Password update error:', authError);
    return { error: errorMessage };
  }
}

