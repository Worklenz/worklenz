import { Button, Flex, Result } from '@/shared/antd-imports';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/** Landing page for the link in the verification email. */
const EmailVerifiedPage = () => {
  const { t } = useTranslation('auth/auth-common');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isVerified = searchParams.get('status') === 'success';

  return (
    <Flex vertical align="center" justify="center" style={{ minHeight: '100vh' }}>
      <Result
        status={isVerified ? 'success' : 'warning'}
        title={
          isVerified
            ? t('emailVerifiedTitle', { defaultValue: 'Email confirmed' })
            : t('emailVerifyInvalidTitle', { defaultValue: 'This link is invalid or has expired' })
        }
        subTitle={
          isVerified
            ? t('emailVerifiedSubtitle', { defaultValue: 'Thanks, your email address is now verified.' })
            : t('emailVerifyInvalidSubtitle', {
                defaultValue: 'Sign in and request a new verification email.',
              })
        }
        extra={
          <Button type="primary" onClick={() => navigate('/auth/authenticating')}>
            {t('continue', { defaultValue: 'Continue' })}
          </Button>
        }
      />
    </Flex>
  );
};

export default EmailVerifiedPage;
