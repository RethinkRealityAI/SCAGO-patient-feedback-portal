import { describe, expect, it } from 'vitest';
import { accountInviteEmail, passwordResetEmail, safeContinuePath, toPortalActionLink } from './branded-email';

const FB =
  'https://scago-feedback.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=ABC_123-x&apiKey=KEY&lang=en';

describe('toPortalActionLink', () => {
  it('moves the code onto the portal page and drops the api key', () => {
    const link = toPortalActionLink(FB, 'https://portal.test')!;
    const u = new URL(link);
    expect(u.origin + u.pathname).toBe('https://portal.test/auth/action');
    expect(u.searchParams.get('mode')).toBe('resetPassword');
    expect(u.searchParams.get('oobCode')).toBe('ABC_123-x');
    expect(u.searchParams.get('apiKey')).toBeNull();
  });

  it('keeps a safe continue path and drops unsafe ones', () => {
    expect(new URL(toPortalActionLink(FB, 'https://p.test', { continuePath: '/profile?welcome=true' })!).searchParams.get('continue')).toBe(
      '/profile?welcome=true',
    );
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil', '/login', '/a/../b', '/auth/action']) {
      expect(new URL(toPortalActionLink(FB, 'https://p.test', { continuePath: bad })!).searchParams.get('continue')).toBeNull();
    }
  });

  it('returns null when there is no code', () => {
    expect(toPortalActionLink('https://x.test/?mode=resetPassword', 'https://p.test')).toBeNull();
    expect(toPortalActionLink('not a url', 'https://p.test')).toBeNull();
  });
});

describe('safeContinuePath', () => {
  it('accepts plain paths only', () => {
    expect(safeContinuePath('/profile')).toBe('/profile');
    expect(safeContinuePath(null)).toBeNull();
    expect(safeContinuePath('profile')).toBeNull();
  });
});

describe('emails', () => {
  it('reset email names the portal, never the Firebase project', () => {
    const e = passwordResetEmail({ name: 'Amal Kahil', email: 'a@b.ca', link: 'https://p.test/auth/action?oobCode=1', origin: 'https://p.test' });
    expect(e.subject).toBe('Reset your SCAGO Portal password');
    expect(e.html).toContain('Hi Amal,');
    expect(e.html).toContain('https://p.test/brand/scago-logo.png');
    expect(e.html + e.text).not.toMatch(/project-\d+/);
    expect(e.text).toContain('https://p.test/auth/action?oobCode=1');
  });

  it('escapes names in the HTML', () => {
    const e = passwordResetEmail({ name: '<b>x</b>', email: 'a@b.ca', link: 'https://p.test/a', origin: 'https://p.test' });
    expect(e.html).not.toContain('<b>x</b>');
  });

  it('invite email has its own subject', () => {
    expect(accountInviteEmail({ link: 'https://p.test/a', origin: 'https://p.test' }).subject).toBe('Your SCAGO Portal account is ready');
    expect(accountInviteEmail({ link: 'https://p.test/a', origin: 'https://p.test', isReset: true }).subject).toBe('Set your SCAGO Portal password');
  });
});
