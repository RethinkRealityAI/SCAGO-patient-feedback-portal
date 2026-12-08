import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import AuthActionHandler from '@/components/auth/auth-action-handler';

export const metadata = { title: 'Reset your password | SCAGO Portal' };

/**
 * The portal's own handler for Firebase account links (password reset and
 * email verification), replacing Firebase's default unbranded page.
 */
export default function AuthActionPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[60vh] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-[#C8262A]" />
        </div>
      }
    >
      <AuthActionHandler />
    </Suspense>
  );
}
