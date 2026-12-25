import React from 'react';
import { Card, Flex, Space, Typography } from '@/shared/antd-imports';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/v2';
import { SignedInDevices } from '@/components/SignedInDevices';

/** Old Account tabs that moved directly into Settings. */
const SECTION_FOR_TAB: Record<string, string> = {
  notifications: 'notifications',
  profile: 'profile',
};

/**
 * Account page: hosts the Signed-in devices section (`/account` and `/account/devices`) and keeps
 * old `/account/profile` and `/account/notifications` links redirecting into Settings.
 */
export const AccountPage: React.FC = () => {
  const { t } = useTranslation();
  const { tab } = useParams();

  if (tab && SECTION_FOR_TAB[tab]) {
    return <Navigate to={`/settings/${SECTION_FOR_TAB[tab]}`} replace />;
  }

  return (
    <div>
      <PageHeader
        title={t('account.title', { defaultValue: 'Account' })}
        subtitle={t('account.subtitle', {
          defaultValue: 'Manage signed-in devices and jump to your account preferences.',
        })}
      />
      <Flex vertical gap={16}>
        <SignedInDevices />
        <Card title={t('account.preferencesTitle', { defaultValue: 'Preferences' })}>
          <Space wrap size={[16, 8]}>
            <Link to="/settings/profile">
              <Typography.Text>{t('settings.nav.profile', { defaultValue: 'Profile' })}</Typography.Text>
            </Link>
            <Link to="/settings/notifications">
              <Typography.Text>{t('settings.nav.notifications', { defaultValue: 'Notifications' })}</Typography.Text>
            </Link>
            <Link to="/settings/organization">
              <Typography.Text>{t('settings.nav.organization', { defaultValue: 'Organization' })}</Typography.Text>
            </Link>
          </Space>
        </Card>
      </Flex>
    </div>
  );
};

export default AccountPage;
