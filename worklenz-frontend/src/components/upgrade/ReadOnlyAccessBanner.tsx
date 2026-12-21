import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, theme } from '@/shared/antd-imports';
import { useAuthService } from '@/hooks/useAuth';

export const ReadOnlyAccessBanner: React.FC = () => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const authService = useAuthService();
  const currentSession = authService.getCurrentSession();

  if (!currentSession?.is_read_only) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        width: '100%',
        padding: `${token.paddingXS}px ${token.paddingMD}px`,
      }}
    >
      <Alert
        type="warning"
        showIcon
        banner
        message={t('readOnlyAccessBanner', {
          defaultValue: 'Your access is read-only — ask your admin',
        })}
        style={{
          borderRadius: token.borderRadius,
        }}
      />
    </div>
  );
};
