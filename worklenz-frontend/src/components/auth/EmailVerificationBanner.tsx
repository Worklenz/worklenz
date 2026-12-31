import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, message, theme } from '@/shared/antd-imports';
import { useAuthService } from '@/hooks/useAuth';
import { authApiService } from '@/api/auth/auth.api.service';

/**
 * Reminds password-based accounts to confirm their email address. Shown only when the server
 * has email verification turned on and the account is not verified yet. Never blocks the app.
 */
export const EmailVerificationBanner: React.FC = () => {
  const { t } = useTranslation('auth/auth-common');
  const { token } = theme.useToken();
  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const [isSending, setIsSending] = useState(false);
  const [wasSent, setWasSent] = useState(false);

  if (!session || !session.email_verification_enabled || session.email_verified !== false) {
    return null;
  }

  const handleResend = async () => {
    setIsSending(true);
    try {
      const response = await authApiService.resendVerificationEmail();
      if (response.done) {
        setWasSent(true);
        message.success(t('verificationEmailSent', { defaultValue: 'Verification email sent.' }));
      } else {
        message.error(
          response.message ||
            t('verificationEmailFailed', { defaultValue: 'Could not send the verification email.' })
        );
      }
    } catch {
      message.error(
        t('verificationEmailFailed', { defaultValue: 'Could not send the verification email.' })
      );
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      style={{ width: '100%', padding: `${token.paddingXS}px ${token.paddingMD}px` }}
    >
      <Alert
        type="info"
        showIcon
        banner
        message={t('verifyEmailBanner', {
          defaultValue: 'Please confirm your email address. Check your inbox for the verification link.',
        })}
        action={
          <Button size="small" loading={isSending} disabled={wasSent} onClick={handleResend}>
            {wasSent
              ? t('verificationEmailSentShort', { defaultValue: 'Sent' })
              : t('resendVerificationEmail', { defaultValue: 'Resend email' })}
          </Button>
        }
        style={{ borderRadius: token.borderRadius }}
      />
    </div>
  );
};
