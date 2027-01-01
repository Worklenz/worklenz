import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnsType } from 'antd/es/table';
import { CopyOutlined, KeyOutlined, PlusOutlined } from '@ant-design/icons';

import { apiKeysApiService } from '@/api/api-keys/api-keys.api.service';
import config from '@/config/env';
import { useAuthService } from '@/hooks/useAuth';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Popconfirm,
  Skeleton,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from '@/shared/antd-imports';
import { IApiKey, ITeamApiKey } from '@/types/api-keys/api-key.types';
import { copyToClipboard } from '@/utils/copy-to-clipboard';
import logger from '@/utils/errorLogger';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { canUseFeature } from '@/utils/subscription-utils';
import { ApiKeyStatus, getApiKeyStatus, getPublicApiBaseUrl } from './api-key-utils';
import CreateApiKeyModal from './CreateApiKeyModal';

type ApiKeyRow = IApiKey & Partial<ITeamApiKey>;

const STATUS_COLOR: Record<ApiKeyStatus, string | undefined> = {
  active: 'green',
  expired: undefined,
  revoked: undefined,
};

const formatDate = (iso: string, withTime = false): string =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    ...(withTime && { timeStyle: 'short' }),
  });

const ApiKeysSettings = () => {
  const { t } = useTranslation('settings/api-keys');
  const [messageApi, contextHolder] = message.useMessage();
  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const isGuest = session?.is_guest === true;
  const isAdmin = !isGuest && authService.isOwnerOrAdmin();
  const canCreate = !isGuest && canUseFeature(session, 'public_api');

  const [ownKeys, setOwnKeys] = useState<IApiKey[] | null>(null);
  const [teamKeys, setTeamKeys] = useState<ITeamApiKey[]>([]);
  const [isLoading, setIsLoading] = useState(!isGuest);
  const [hasError, setHasError] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  // Only the newest request may update the page, so a slow one can't bring back a revoked key.
  const latestRequest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    setIsLoading(true);
    setHasError(false);
    try {
      const [own, team] = await Promise.all([
        apiKeysApiService.listOwn(),
        isAdmin ? apiKeysApiService.listTeam() : null,
      ]);
      if (request !== latestRequest.current) return;
      if (!own.done || (team && !team.done)) throw new Error('API key list was not returned');
      setOwnKeys(own.body ?? []);
      setTeamKeys(team?.body ?? []);
    } catch (error) {
      if (request !== latestRequest.current) return;
      logger.error('Failed to load API keys', error);
      setHasError(true);
    }
    setIsLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    if (isGuest) return undefined;
    void refresh();
    return () => {
      latestRequest.current += 1;
    };
  }, [isGuest, refresh]);

  const handleRevoke = async (row: ApiKeyRow) => {
    setRevokingId(row.id);
    try {
      const response = await apiKeysApiService.revoke(row.id);
      if (!response.done) throw new Error('API key was not revoked');
      messageApi.success(t('messages.revoked', { defaultValue: 'API key revoked.' }));
    } catch (error) {
      logger.error('Failed to revoke API key', error);
      messageApi.error(
        t('errors.revokeFailed', {
          defaultValue: 'Could not revoke the API key. Please try again.',
        })
      );
    } finally {
      setRevokingId(null);
    }
    // Also after a failure: someone else may have revoked the key already.
    await refresh();
  };

  const baseUrl = getPublicApiBaseUrl(config.apiUrl);

  const handleCopyUrl = async () => {
    if (await copyToClipboard(baseUrl)) {
      messageApi.success(t('copied', { defaultValue: 'Copied' }));
    } else {
      messageApi.error(
        t('errors.copyFailed', {
          defaultValue: 'Could not copy. Please select the text and copy it yourself.',
        })
      );
    }
  };

  const statusLabel: Record<ApiKeyStatus, string> = {
    active: t('status.active', { defaultValue: 'Active' }),
    expired: t('status.expired', { defaultValue: 'Expired' }),
    revoked: t('status.revoked', { defaultValue: 'Revoked' }),
  };
  const neverLabel = t('never', { defaultValue: 'Never' });
  const revokeLabel = t('table.revoke', { defaultValue: 'Revoke' });

  const buildColumns = (includeMember: boolean): ColumnsType<ApiKeyRow> => [
    {
      title: t('table.name', { defaultValue: 'Name' }),
      key: 'name',
      render: (_, row) => (
        <Flex vertical>
          <Typography.Text strong style={{ maxWidth: 260 }} ellipsis={{ tooltip: row.name }}>
            {row.name}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12, fontFamily: 'monospace' }}>
            {row.key_prefix}…
          </Typography.Text>
        </Flex>
      ),
    },
    ...(includeMember
      ? [
          {
            title: t('table.member', { defaultValue: 'Member' }),
            key: 'member',
            render: (_: unknown, row: ApiKeyRow) => (
              <Flex vertical>
                <Flex gap={6} align="center">
                  <Typography.Text>
                    {decodeHtmlEntities(row.user_name ?? '') || row.user_email}
                  </Typography.Text>
                  {row.is_own && <Tag color="blue">{t('table.you', { defaultValue: 'You' })}</Tag>}
                </Flex>
                {row.user_name && row.user_email && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {row.user_email}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
        ]
      : []),
    {
      title: t('table.access', { defaultValue: 'Access' }),
      key: 'access',
      render: (_, row) =>
        row.scopes.includes('write')
          ? t('readWrite', { defaultValue: 'Read and write' })
          : t('readOnly', { defaultValue: 'Read only' }),
    },
    {
      title: t('table.status', { defaultValue: 'Status' }),
      key: 'status',
      render: (_, row) => {
        const status = getApiKeyStatus(row);
        return <Tag color={STATUS_COLOR[status]}>{statusLabel[status]}</Tag>;
      },
    },
    {
      title: t('table.created', { defaultValue: 'Created' }),
      key: 'created',
      render: (_, row) => formatDate(row.created_at),
    },
    {
      title: t('table.lastUsed', { defaultValue: 'Last used' }),
      key: 'lastUsed',
      render: (_, row) => (row.last_used_at ? formatDate(row.last_used_at, true) : neverLabel),
    },
    {
      title: t('table.expires', { defaultValue: 'Expires' }),
      key: 'expires',
      render: (_, row) => (row.expires_at ? formatDate(row.expires_at) : neverLabel),
    },
    {
      title: t('table.actions', { defaultValue: 'Actions' }),
      key: 'actions',
      align: 'right',
      render: (_, row) =>
        getApiKeyStatus(row) === 'active' ? (
          <Popconfirm
            title={t('revoke.title', { defaultValue: 'Revoke this API key?' })}
            description={t('revoke.description', {
              defaultValue: 'Anything that uses this key will stop working. You cannot undo this.',
            })}
            okText={revokeLabel}
            cancelText={t('cancel', { defaultValue: 'Cancel' })}
            okButtonProps={{ danger: true }}
            onConfirm={() => handleRevoke(row)}
          >
            <Button
              danger
              size="small"
              loading={revokingId === row.id}
              aria-label={`${revokeLabel} ${row.name}`}
            >
              {revokeLabel}
            </Button>
          </Popconfirm>
        ) : null,
    },
  ];

  const renderTable = (rows: ApiKeyRow[], includeMember: boolean) => (
    <Table<ApiKeyRow>
      rowKey="id"
      size="middle"
      loading={isLoading}
      dataSource={rows}
      columns={buildColumns(includeMember)}
      pagination={rows.length > 10 ? { pageSize: 10, showSizeChanger: false } : false}
      scroll={{ x: 'max-content' }}
      locale={{
        emptyText: (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              includeMember
                ? t('empty.team', { defaultValue: 'Nobody in this team has an API key.' })
                : t('empty.own', { defaultValue: 'You have no API keys in this team.' })
            }
          />
        ),
      }}
    />
  );

  const renderKeys = () => {
    if (hasError) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('errors.loadFailed', { defaultValue: 'Could not load the API keys.' })}
          action={
            <Button size="small" onClick={() => void refresh()}>
              {t('errors.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
      );
    }
    if (!ownKeys) return <Skeleton active paragraph={{ rows: 4 }} />;
    if (!isAdmin) return renderTable(ownKeys, false);
    return (
      <Tabs
        items={[
          {
            key: 'own',
            label: t('tabs.own', { defaultValue: 'My keys' }),
            children: renderTable(ownKeys, false),
          },
          {
            key: 'team',
            label: t('tabs.team', { defaultValue: 'All team keys' }),
            children: renderTable(teamKeys, true),
          },
        ]}
      />
    );
  };

  return (
    <Flex vertical gap={16}>
      {contextHolder}
      <Flex justify="space-between" align="flex-start" gap={12} wrap>
        <div style={{ flex: '1 1 280px' }}>
          <Typography.Title level={4} style={{ marginTop: 0, marginBottom: 4 }}>
            <KeyOutlined aria-hidden style={{ marginInlineEnd: 8 }} />
            {t('title', { defaultValue: 'API keys' })}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('subtitle', {
              defaultValue: 'Use an API key to connect other tools and scripts to this team.',
            })}
          </Typography.Text>
        </div>
        {canCreate && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setIsCreateOpen(true)}>
            {t('create.title', { defaultValue: 'Create API key' })}
          </Button>
        )}
      </Flex>

      {isGuest ? (
        <Alert
          type="warning"
          showIcon
          message={t('guestAlert', { defaultValue: 'Guests cannot create API keys.' })}
        />
      ) : (
        <>
          {!canCreate && (
            <Alert
              type="info"
              showIcon
              message={t('planAlert.description', {
                defaultValue: 'Your plan does not include API access.',
              })}
            />
          )}
          <Card size="small">
            <Flex align="center" gap={8} wrap>
              <Typography.Text type="secondary">
                {t('baseUrl', { defaultValue: 'API address' })}
              </Typography.Text>
              <Typography.Text code style={{ overflowWrap: 'anywhere' }}>
                {baseUrl}
              </Typography.Text>
              <Button size="small" icon={<CopyOutlined />} onClick={() => void handleCopyUrl()}>
                {t('copy', { defaultValue: 'Copy' })}
              </Button>
            </Flex>
            <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
              {t('headerHint', { defaultValue: 'Send the key with every request in this header:' })}{' '}
              <Typography.Text code>{'Authorization: Bearer <key>'}</Typography.Text>
            </Typography.Paragraph>
          </Card>
          <Card>{renderKeys()}</Card>
        </>
      )}

      {/* Outside the list states, so a failed refresh can't close it and lose a new key. */}
      {isCreateOpen && (
        <CreateApiKeyModal
          onClose={() => setIsCreateOpen(false)}
          onCreated={() => void refresh()}
        />
      )}
    </Flex>
  );
};

export default ApiKeysSettings;
