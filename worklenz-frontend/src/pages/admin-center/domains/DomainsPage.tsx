import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import { CopyOutlined, DeleteOutlined, ReloadOutlined } from '@/shared/antd-imports';
import type { ColumnsType } from 'antd/es/table';
import WorklenzPageHeader from '@/components/common/WorklenzPageHeader';
import { domainsApiService } from '@/api/admin-center/domains.api.service';
import {
  DomainJoinPolicy,
  DomainStatus,
  IJoinRequest,
  IOrganizationDomain,
} from '@/types/admin-center/domains.types';
import logger from '@/utils/errorLogger';

const STATUS_COLORS: Record<DomainStatus, string> = {
  VERIFIED: 'success',
  PENDING: 'warning',
  FAILED: 'error',
};

interface IActionResult {
  done: boolean;
  body?: unknown;
}

const formatDate = (value: string | null): string =>
  value ? new Date(value).toLocaleDateString() : '-';

export const DomainsPage: React.FC = () => {
  const { t } = useTranslation('admin-center/domains');
  const { token } = theme.useToken();

  const [domains, setDomains] = useState<IOrganizationDomain[]>([]);
  const [isLoadingDomains, setIsLoadingDomains] = useState(true);
  const [domainsError, setDomainsError] = useState(false);
  const [requests, setRequests] = useState<IJoinRequest[]>([]);
  const [isLoadingRequests, setIsLoadingRequests] = useState(true);
  const [requestsError, setRequestsError] = useState(false);

  const [newDomain, setNewDomain] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const genericError = t('genericError', {
    defaultValue: 'Something went wrong. Please try again.',
  });

  /** Translates the server's refusal code. Its message is English only, so it is never shown. */
  const getRefusalText = ({ body }: IActionResult): string => {
    const messages: Record<string, string> = {
      INVALID: t('errorInvalid', { defaultValue: 'Enter a valid domain, for example acme.com.' }),
      PUBLIC_PROVIDER: t('errorPublicProvider', {
        defaultValue: 'Public email providers such as gmail.com cannot be claimed.',
      }),
      PUBLIC_SUFFIX: t('errorPublicSuffix', {
        defaultValue: "This domain cannot be claimed. Use your company's own domain.",
      }),
      TAKEN: t('errorTaken', {
        defaultValue: 'This domain is already verified by another organization.',
      }),
      DUPLICATE: t('errorDuplicate', { defaultValue: 'This domain was already added.' }),
      DNS_RECORD_NOT_FOUND: t('errorDnsRecordNotFound', {
        defaultValue: 'We could not find the DNS record yet. DNS changes can take up to 48 hours.',
      }),
      DNS_LOOKUP_FAILED: t('errorDnsLookupFailed', {
        defaultValue: 'We could not look up the DNS record. Please try again in a few minutes.',
      }),
      NO_LONGER_VALID: t('errorNoLongerValid', {
        defaultValue: 'This request is no longer valid for your domain settings.',
      }),
      TEAM_CHANGED: t('errorTeamChanged', {
        defaultValue: 'Your current team has changed. Check the team and approve again.',
      }),
      SEAT_LIMIT_EXCEEDED: t('errorSeatLimit', {
        defaultValue: 'Your plan has no free seats. Add seats or upgrade, then approve again.',
      }),
      INVITE_REFUSED: t('errorInviteRefused', {
        defaultValue:
          'This person could not be added to your team. Check your subscription and your permissions, then try again.',
      }),
    };
    const code = (body as { code?: string } | null | undefined)?.code;
    return (code && messages[code]) || genericError;
  };

  const loadDomains = useCallback(async () => {
    setIsLoadingDomains(true);
    setDomainsError(false);
    try {
      const res = await domainsApiService.getDomains();
      if (res.done) setDomains(res.body ?? []);
      else setDomainsError(true);
    } catch (error) {
      logger.error('Failed to load domains', error);
      setDomainsError(true);
    } finally {
      setIsLoadingDomains(false);
    }
  }, []);

  const loadRequests = useCallback(async () => {
    setIsLoadingRequests(true);
    setRequestsError(false);
    try {
      const res = await domainsApiService.getJoinRequests();
      if (res.done) setRequests(res.body ?? []);
      else setRequestsError(true);
    } catch (error) {
      logger.error('Failed to load join requests', error);
      setRequestsError(true);
    } finally {
      setIsLoadingRequests(false);
    }
  }, []);

  useEffect(() => {
    void loadDomains();
    void loadRequests();
  }, [loadDomains, loadRequests]);

  /** Runs an action returning an IServerResponse-like result and reports the outcome. */
  const runAction = async (
    id: string | null,
    action: () => Promise<IActionResult>,
    successText: string,
    onSuccess: () => Promise<void> | void,
    onRefused?: () => Promise<void> | void
  ): Promise<boolean> => {
    setBusyId(id);
    try {
      const res = await action();
      if (res.done) {
        void message.success(successText);
        await onSuccess();
        return true;
      }
      void message.error(getRefusalText(res));
      await onRefused?.();
    } catch (error) {
      logger.error('Domain action failed', error);
      void message.error(genericError);
    } finally {
      setBusyId(null);
    }
    return false;
  };

  const handleAdd = async () => {
    const domain = newDomain.trim().toLowerCase();
    if (!domain) return;
    setIsAdding(true);
    const ok = await runAction(
      null,
      () => domainsApiService.addDomain({ domain, verification_method: 'DNS_TXT' }),
      t('domainAdded', { defaultValue: 'Domain added.' }),
      loadDomains
    );
    if (ok) setNewDomain('');
    setIsAdding(false);
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      void message.success(t('copied', { defaultValue: 'Copied to clipboard' }));
    } catch {
      void message.error(t('copyFailed', { defaultValue: 'Could not copy' }));
    }
  };

  const renderCopyRow = (label: string, value: string) => (
    <Flex align="center" gap={8} wrap="wrap">
      <Typography.Text type="secondary" style={{ minWidth: 56 }}>
        {label}
      </Typography.Text>
      <Typography.Text code style={{ wordBreak: 'break-all' }}>
        {value}
      </Typography.Text>
      <Tooltip title={t('copy', { defaultValue: 'Copy' })}>
        <Button
          type="text"
          size="small"
          icon={<CopyOutlined />}
          aria-label={t('copyValue', { label, defaultValue: 'Copy {{label}}' })}
          onClick={() => handleCopy(value)}
        />
      </Tooltip>
    </Flex>
  );

  const statusLabel = (status: DomainStatus) =>
    ({
      VERIFIED: t('statusVerified', { defaultValue: 'Verified' }),
      PENDING: t('statusPending', { defaultValue: 'Pending' }),
      FAILED: t('statusFailed', { defaultValue: 'Failed' }),
    })[status];

  const domainColumns: ColumnsType<IOrganizationDomain> = [
    {
      title: t('domain', { defaultValue: 'Domain' }),
      dataIndex: 'domain',
      key: 'domain',
      render: (_: string, record) => (
        <Flex vertical gap={8}>
          <Typography.Text strong>{record.domain}</Typography.Text>
          {record.status !== 'VERIFIED' && record.dns_record && (
            <Card
              size="small"
              style={{ background: token.colorFillQuaternary }}
              styles={{ body: { padding: 12 } }}
            >
              <Flex vertical gap={4}>
                <Typography.Text>
                  {t('dnsInstructions', {
                    defaultValue: 'Add this TXT record at your DNS provider, then click Verify.',
                  })}
                </Typography.Text>
                {renderCopyRow(t('dnsName', { defaultValue: 'Name' }), record.dns_record.name)}
                {renderCopyRow(t('dnsType', { defaultValue: 'Type' }), record.dns_record.type)}
                {renderCopyRow(t('dnsValue', { defaultValue: 'Value' }), record.dns_record.value)}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('dnsHint', {
                    defaultValue: 'DNS changes can take up to 48 hours to propagate.',
                  })}
                </Typography.Text>
              </Flex>
            </Card>
          )}
        </Flex>
      ),
    },
    {
      title: t('status', { defaultValue: 'Status' }),
      dataIndex: 'status',
      key: 'status',
      render: (value: DomainStatus) => <Tag color={STATUS_COLORS[value]}>{statusLabel(value)}</Tag>,
    },
    {
      title: t('joinPolicy', { defaultValue: 'Join policy' }),
      dataIndex: 'join_policy',
      key: 'join_policy',
      render: (value: DomainJoinPolicy, record) =>
        record.status === 'VERIFIED' ? (
          <Select<DomainJoinPolicy>
            value={value}
            style={{ minWidth: 180 }}
            disabled={busyId === record.id}
            aria-label={t('joinPolicy', { defaultValue: 'Join policy' })}
            options={[
              {
                value: 'REQUEST',
                label: t('policyRequest', { defaultValue: 'Allow join requests' }),
              },
              { value: 'OFF', label: t('policyOff', { defaultValue: 'Off' }) },
            ]}
            onChange={next =>
              runAction(
                record.id,
                () => domainsApiService.updateJoinPolicy(record.id, next),
                t('policyUpdated', { defaultValue: 'Join policy updated.' }),
                loadDomains
              )
            }
          />
        ) : (
          <Typography.Text type="secondary">-</Typography.Text>
        ),
    },
    {
      title: t('actions', { defaultValue: 'Actions' }),
      key: 'actions',
      render: (_: unknown, record) => (
        <Space>
          {record.status !== 'VERIFIED' && (
            <Button
              size="small"
              loading={busyId === record.id}
              onClick={() =>
                runAction(
                  record.id,
                  () => domainsApiService.verifyDomain(record.id),
                  t('domainVerified', { defaultValue: 'Domain verified.' }),
                  loadDomains,
                  // A refused attempt can still change the status, e.g. an expired claim fails.
                  loadDomains
                )
              }
            >
              {t('verify', { defaultValue: 'Verify' })}
            </Button>
          )}
          <Popconfirm
            title={t('deleteConfirmTitle', { defaultValue: 'Remove this domain?' })}
            description={t('deleteConfirmDescription', {
              defaultValue:
                'People with this email domain will no longer be able to request to join.',
            })}
            okText={t('delete', { defaultValue: 'Delete' })}
            cancelText={t('cancel', { defaultValue: 'Cancel' })}
            okButtonProps={{ danger: true }}
            onConfirm={() =>
              runAction(
                record.id,
                () => domainsApiService.deleteDomain(record.id),
                t('domainDeleted', { defaultValue: 'Domain removed.' }),
                loadDomains
              )
            }
          >
            <Tooltip title={t('delete', { defaultValue: 'Delete' })}>
              <Button
                danger
                size="small"
                icon={<DeleteOutlined />}
                aria-label={t('deleteDomain', {
                  domain: record.domain,
                  defaultValue: 'Delete {{domain}}',
                })}
              />
            </Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const requestColumns: ColumnsType<IJoinRequest> = [
    {
      title: t('requestName', { defaultValue: 'Name' }),
      dataIndex: 'name',
      key: 'name',
      render: (value: string | null) => value || '-',
    },
    { title: t('requestEmail', { defaultValue: 'Email' }), dataIndex: 'email', key: 'email' },
    {
      title: t('requestedOn', { defaultValue: 'Requested' }),
      dataIndex: 'created_at',
      key: 'created_at',
      responsive: ['md'],
      render: (value: string) => formatDate(value),
    },
    {
      title: t('actions', { defaultValue: 'Actions' }),
      key: 'actions',
      render: (_: unknown, record) => (
        <Space>
          <Popconfirm
            title={t('approveConfirmTitle', { defaultValue: 'Approve this request?' })}
            description={t('approveConfirmDescription', {
              team: record.target_team_name ?? '',
              defaultValue:
                'This sends an invitation to join {{team}}. Switch teams first if you want to invite them elsewhere.',
            })}
            okText={t('approve', { defaultValue: 'Approve' })}
            cancelText={t('cancel', { defaultValue: 'Cancel' })}
            onConfirm={() =>
              runAction(
                record.id,
                () => domainsApiService.approveJoinRequest(record.id, record.target_team_id),
                t('requestApproved', { defaultValue: 'Request approved. An invitation was sent.' }),
                loadRequests,
                loadRequests
              )
            }
          >
            <Button type="primary" size="small" loading={busyId === record.id}>
              {t('approve', { defaultValue: 'Approve' })}
            </Button>
          </Popconfirm>
          <Popconfirm
            title={t('rejectConfirmTitle', { defaultValue: 'Reject this request?' })}
            okText={t('reject', { defaultValue: 'Reject' })}
            cancelText={t('cancel', { defaultValue: 'Cancel' })}
            okButtonProps={{ danger: true }}
            onConfirm={() =>
              runAction(
                record.id,
                () => domainsApiService.rejectJoinRequest(record.id),
                t('requestRejected', { defaultValue: 'Request rejected.' }),
                loadRequests
              )
            }
          >
            <Button danger size="small" disabled={busyId === record.id}>
              {t('reject', { defaultValue: 'Reject' })}
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Flex vertical gap={16} style={{ width: '100%' }}>
      <WorklenzPageHeader
        title={t('title', { defaultValue: 'Domains' })}
        style={{ padding: '16px 0 0' }}
      />
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('description', {
          defaultValue:
            'Claim your company email domain so colleagues who sign up with it can request to join your workspace. Public providers such as gmail.com cannot be claimed.',
        })}
      </Typography.Paragraph>

      <Card title={t('verifiedDomains', { defaultValue: 'Verified domains' })}>
        <Flex vertical gap={16}>
          <Flex gap={12} wrap="wrap" align="center">
            <Input
              style={{ maxWidth: 280 }}
              value={newDomain}
              placeholder={t('domainPlaceholder', { defaultValue: 'example.com' })}
              aria-label={t('domain', { defaultValue: 'Domain' })}
              onChange={e => setNewDomain(e.target.value)}
              onPressEnter={handleAdd}
            />
            <Button
              type="primary"
              loading={isAdding}
              disabled={!newDomain.trim()}
              onClick={handleAdd}
            >
              {t('addDomain', { defaultValue: 'Add domain' })}
            </Button>
          </Flex>

          {domainsError && (
            <Alert
              type="error"
              showIcon
              message={t('loadDomainsError', { defaultValue: 'Could not load domains.' })}
              action={
                <Button size="small" onClick={loadDomains}>
                  {t('retry', { defaultValue: 'Retry' })}
                </Button>
              }
            />
          )}

          <Table<IOrganizationDomain>
            rowKey="id"
            loading={isLoadingDomains}
            dataSource={domains}
            columns={domainColumns}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{
              emptyText: (
                <Empty
                  description={t('noDomains', {
                    defaultValue: 'No domains yet. Add your company domain to get started.',
                  })}
                />
              ),
            }}
          />
        </Flex>
      </Card>

      <Card
        title={t('joinRequests', { defaultValue: 'Join requests' })}
        extra={
          <Tooltip title={t('refresh', { defaultValue: 'Refresh' })}>
            <Button
              icon={<ReloadOutlined />}
              aria-label={t('refresh', { defaultValue: 'Refresh' })}
              onClick={loadRequests}
            />
          </Tooltip>
        }
      >
        <Flex vertical gap={16}>
          {requestsError && (
            <Alert
              type="error"
              showIcon
              message={t('loadRequestsError', { defaultValue: 'Could not load join requests.' })}
              action={
                <Button size="small" onClick={loadRequests}>
                  {t('retry', { defaultValue: 'Retry' })}
                </Button>
              }
            />
          )}
          <Table<IJoinRequest>
            rowKey="id"
            loading={isLoadingRequests}
            dataSource={requests}
            columns={requestColumns}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{
              emptyText: (
                <Empty description={t('noRequests', { defaultValue: 'No pending requests' })} />
              ),
            }}
          />
        </Flex>
      </Card>
    </Flex>
  );
};

export default DomainsPage;
