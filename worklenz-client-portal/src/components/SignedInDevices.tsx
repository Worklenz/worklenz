import React, { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Popconfirm,
  Skeleton,
  Tag,
  Typography,
  theme,
} from '@/shared/antd-imports';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useMessage } from '@/hooks/useMessage';
import { useFormatters } from '@/hooks/useFormatters';
import { clientPortalApi } from '@/store/api';
import { useDeleteAllSessionsMutation, useDeleteSessionMutation, useGetSessionsQuery } from '@/store/api-v2';
import { clearAuth } from '@/store/slices/authSlice';
import { clearStepUpDrafts } from '@/utils/approvalDraft';
import { clientPortalAPI } from '@/services/api';
import { errorCode, errorMessage } from '@/components/v2';
import type { ClientSession } from '@/types/v2';

/** Lists signed-in devices/sessions from GET /sessions and lets the person sign out one or all of them. */
export const SignedInDevices: React.FC = () => {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const message = useMessage();
  const { dateTime } = useFormatters();

  const { data, isLoading, isError, refetch } = useGetSessionsQuery();
  const [deleteSession] = useDeleteSessionMutation();
  const [deleteAllSessions, { isLoading: signingOutAll }] = useDeleteAllSessionsMutation();
  const [signingOutId, setSigningOutId] = useState<string | null>(null);

  const finishLocalSignOut = () => {
    clearStepUpDrafts();
    clientPortalAPI.clearToken();
    dispatch(clearAuth());
    dispatch(clientPortalApi.util.resetApiState());
    navigate('/auth/login', { replace: true });
  };

  const handleSignOutOne = async (session: ClientSession) => {
    if (signingOutId || signingOutAll) return;
    setSigningOutId(session.id);
    try {
      await deleteSession(session.id).unwrap();
      if (session.current) {
        finishLocalSignOut();
        return;
      }
      void message.success(t('devices.signedOutOne', { defaultValue: 'Device signed out.' }));
    } catch (error) {
      if (errorCode(error) === 'STEP_UP_REQUIRED') return;
      void message.error(
        errorMessage(error) ?? t('devices.signOutFailed', { defaultValue: 'Could not sign out this device. Please try again.' })
      );
    } finally {
      setSigningOutId(null);
    }
  };

  const handleSignOutAll = async () => {
    if (signingOutId || signingOutAll) return;
    try {
      await deleteAllSessions().unwrap();
      void message.success(t('devices.signedOutAll', { defaultValue: 'Signed out of all devices.' }));
      finishLocalSignOut();
    } catch (error) {
      if (errorCode(error) === 'STEP_UP_REQUIRED') return;
      void message.error(
        errorMessage(error) ?? t('devices.signOutAllFailed', { defaultValue: 'Could not sign out of all devices. Please try again.' })
      );
    }
  };

  const sessions = data?.sessions ?? [];

  return (
    <Card
      title={t('devices.title', { defaultValue: 'Signed-in devices' })}
      // Let the button drop below the title on a phone instead of cutting the title off.
      styles={{ header: { paddingBlock: 8 }, title: { whiteSpace: 'normal' } }}
      extra={
        !isLoading && !isError && (
          <Popconfirm
            title={t('devices.confirmAllTitle', { defaultValue: 'Sign out all devices?' })}
            description={t('devices.confirmAllDescription', {
              defaultValue: 'This signs you out everywhere, including this device.',
            })}
            okText={t('devices.signOutAll', { defaultValue: 'Sign out all devices' })}
            okButtonProps={{ danger: true, loading: signingOutAll }}
            cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
            onConfirm={() => void handleSignOutAll()}
          >
            <Button danger size="small" loading={signingOutAll} disabled={Boolean(signingOutId)}>
              {t('devices.signOutAll', { defaultValue: 'Sign out all devices' })}
            </Button>
          </Popconfirm>
        )
      }
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        {t('devices.subtitle', {
          defaultValue: 'Devices stay signed in for 30 days from last use. Sign out any device you do not recognize.',
        })}
      </Typography.Paragraph>

      {isLoading && <Skeleton active paragraph={{ rows: 3 }} />}

      {!isLoading && isError && (
        <Alert
          type="error"
          showIcon
          message={t('devices.loadError', { defaultValue: 'Could not load signed-in devices.' })}
          action={
            <Button size="small" onClick={() => void refetch()}>
              {t('common.retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      )}

      {!isLoading && !isError && sessions.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('devices.empty', { defaultValue: 'No active devices found.' })}
        />
      )}

      {!isLoading && !isError && sessions.length > 0 && (
        <Flex vertical gap={0} role="list" aria-label={t('devices.title', { defaultValue: 'Signed-in devices' })}>
          {sessions.map((session, index) => {
            const methodLabel =
              session.authMethod === 'link'
                ? t('devices.method.link', { defaultValue: 'Shared link' })
                : t('devices.method.otp', { defaultValue: 'Email code' });
            const isLast = index === sessions.length - 1;
            const busy = signingOutId === session.id;

            return (
              <Flex
                key={session.id}
                role="listitem"
                justify="space-between"
                align="center"
                wrap="wrap"
                gap={12}
                style={{
                  padding: '12px 0',
                  borderBottom: isLast ? undefined : `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Flex vertical gap={4} style={{ minWidth: 0, flex: '1 1 200px' }}>
                  <Flex align="center" gap={8} wrap="wrap">
                    <Typography.Text strong>{session.device}</Typography.Text>
                    <Tag>{methodLabel}</Tag>
                    {session.current && (
                      <Tag color="blue">{t('devices.thisDevice', { defaultValue: 'This device' })}</Tag>
                    )}
                  </Flex>
                  <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                    {t('devices.lastUsed', {
                      date: dateTime(session.lastUsedAt),
                      defaultValue: 'Last used {{date}}',
                    })}
                  </Typography.Text>
                </Flex>

                <Popconfirm
                  title={t('devices.confirmOneTitle', { defaultValue: 'Sign out this device?' })}
                  description={
                    session.current
                      ? t('devices.confirmCurrentDescription', {
                          defaultValue: 'You will be signed out on this device and returned to sign in.',
                        })
                      : t('devices.confirmOneDescription', {
                          defaultValue: 'This device will need to sign in again to access the portal.',
                        })
                  }
                  okText={t('devices.signOut', { defaultValue: 'Sign out' })}
                  okButtonProps={{ danger: true, loading: busy }}
                  cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
                  onConfirm={() => void handleSignOutOne(session)}
                >
                  <Button
                    size="small"
                    loading={busy}
                    disabled={signingOutAll || (Boolean(signingOutId) && !busy)}
                    aria-label={t('devices.signOutAria', {
                      device: session.device,
                      defaultValue: 'Sign out {{device}}',
                    })}
                  >
                    {t('devices.signOut', { defaultValue: 'Sign out' })}
                  </Button>
                </Popconfirm>
              </Flex>
            );
          })}
        </Flex>
      )}
    </Card>
  );
};

export default SignedInDevices;
