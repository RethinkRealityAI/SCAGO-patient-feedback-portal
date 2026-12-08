import type { ReactNode } from 'react';

/**
 * Branded frame for the sign-in, forgot-password and set-new-password pages:
 * SCAGO logo, a card with a red accent bar, and a help footer.
 */
export default function AuthShell({
  eyebrow = 'SCAGO Portal',
  title,
  description,
  icon,
  tone = 'brand',
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  tone?: 'brand' | 'success';
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-[calc(100vh-3rem)] flex-col items-center justify-center py-6">
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-[radial-gradient(ellipse_at_top,rgba(200,38,42,0.10),transparent_60%),linear-gradient(to_bottom,#fafaf9,#f5f5f4)]"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/scago-logo.png"
        alt="SCAGO - Sickle Cell Awareness Group of Ontario"
        width={540}
        height={120}
        className="mb-6 h-auto w-48 sm:w-56"
      />
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl shadow-stone-900/5">
        <div className="h-1.5 bg-[#C8262A]" />
        <div className="px-6 pb-7 pt-7 sm:px-8">
          <div className="mb-6 text-center">
            {icon && (
              <div
                className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full ${tone === 'success' ? 'bg-green-100 text-green-700' : 'bg-[#C8262A]/10 text-[#C8262A]'}`}
              >
                {icon}
              </div>
            )}
            <p className="text-xs font-bold uppercase tracking-[0.08em] text-[#C8262A]">{eyebrow}</p>
            <h1 className="mt-1 text-2xl font-bold text-stone-900">{title}</h1>
            {description && <div className="mt-2 text-sm leading-relaxed text-stone-600">{description}</div>}
          </div>
          {children}
        </div>
      </div>
      <p className="mt-6 max-w-md px-4 text-center text-xs leading-relaxed text-stone-500">
        Need help? Email{' '}
        <a className="font-medium text-stone-700 underline-offset-2 hover:underline" href="mailto:tech@sicklecellanemia.ca">
          tech@sicklecellanemia.ca
        </a>
        <br />
        Sickle Cell Awareness Group of Ontario
      </p>
    </div>
  );
}
