import { useEffect, useState } from 'react';
import { Button, Flex, Result } from '@/shared/antd-imports';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { authApiService, EmailVerificationCode } from '@/api/auth/auth.api.service';
import { WorklenzLogoLoader } from '@/components/worklenz-loader/worklenz-loader';
import { EMAIL_VERIFIED_PATH, postLoginRedirectService } from '@/services/post-login-redirect.service';
import logger from '@/utils/errorLogger';

/** Landing page for the link in the verification email. Confirms for the signed-in account only. */
const EmailVerifiedPage = () => {
  const { t } = useTranslation('auth/auth-common');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [outcome, setOutcome] = useState<EmailVerificationCode | 'FAILED' | null>(null);

  useEffect(() => {
    let isCancelled = false;
    const confirm = async () => {
      let code: EmailVerificationCode | 'FAILED' = 'INVALID';
      if (token) {
        try {
          code = (await authApiService.verifyEmail(token)).body?.code ?? 'FAILED';
        } catch (error) {
          logger.error('Failed to confirm the email address', error);
          code = 'FAILED';
        }
      }
      if (!isCancelled) setOutcome(code);
    };
    void confirm();
    return () => {
      isCancelled = true;
    };
  }, [token]);

  if (!outcome) {
    return (
      <Flex vertical align="center" justify="center" style={{ minHeight: '100vh' }}>
        <WorklenzLogoLoader />
      </Flex>
    );
  }

  const handleSignIn = () => {
    postLoginRedirectService.store(`${EMAIL_VERIFIED_PATH}?token=${encodeURIComponent(token)}`);
    navigate('/auth/login');
  };

  const continueButton = (
    <Button type="primary" onClick={() => navigate('/auth/authenticating')}>
      {t('continue', { defaultValue: 'Continue' })}
    </Button>
  );

  const views = {
    VERIFIED: {
      status: 'success' as const,
      title: t('emailVerifiedTitle', { defaultValue: 'Email confirmed' }),
      subTitle: t('emailVerifiedSubtitle', {
        defaultValue: 'Thanks, your email address is now verified.',
      }),
      extra: continueButton,
    },
    INVALID: {
      status: 'warning' as const,
      title: t('emailVerifyInvalidTitle', { defaultValue: 'This link is invalid or has expired' }),
      subTitle: t('emailVerifyInvalidSubtitle', {
        defaultValue: 'Sign in and request a new verification email.',
      }),
      extra: continueButton,
    },
    SIGN_IN_REQUIRED: {
      status: 'info' as const,
      title: t('emailVerifySignInTitle', { defaultValue: 'Sign in to confirm your email' }),
      subTitle: t('emailVerifySignInSubtitle', {
        defaultValue:
          'We will confirm your address right after you sign in. If you did not create a Worklenz account, you can close this page.',
      }),
      extra: (
        <Button type="primary" onClick={handleSignIn}>
          {t('emailVerifySignIn', { defaultValue: 'Sign in' })}
        </Button>
      ),
    },
    WRONG_ACCOUNT: {
      status: 'warning' as const,
      title: t('emailVerifyWrongAccountTitle', {
        defaultValue: 'You are signed in to a different account',
      }),
      subTitle: t('emailVerifyWrongAccountSubtitle', {
        defaultValue: 'Sign in to the account this email was sent for, then open the link again.',
      }),
      extra: continueButton,
    },
    FAILED: {
      status: 'error' as const,
      title: t('emailVerifyFailedTitle', { defaultValue: 'We could not confirm your email' }),
      subTitle: t('emailVerifyFailedSubtitle', {
        defaultValue: 'Please open the link again in a few minutes.',
      }),
      extra: continueButton,
    },
  };

  return (
    <Flex vertical align="center" justify="center" style={{ minHeight: '100vh' }}>
      <Result {...views[outcome]} />
    </Flex>
  );
};

export default EmailVerifiedPage;
