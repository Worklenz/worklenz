import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Skeleton,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import {
  CopyOutlined,
  DisconnectOutlined,
  LinkOutlined,
  PlusOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_mcp_connection_revoke,
  evt_mcp_connection_success,
  evt_mcp_example_prompt_copy,
  evt_mcp_install_link_click,
  evt_mcp_server_url_copy,
  evt_mcp_settings_visit,
  evt_mcp_setup_guide_client_select,
  evt_mcp_setup_guide_open,
  evt_mcp_setup_snippet_copy,
  evt_mcp_troubleshooting_open,
} from '@/shared/worklenz-analytics-events';
import { IMcpConnection, IMcpConnectionsPayload } from '@/types/mcp/mcp-oauth.types';
import logger from '@/utils/errorLogger';
import ConnectGuideModal, { McpSnippetClient } from './ConnectGuideModal';
import { olderDuplicateIds } from './connection-duplicates';
import McpCapabilities from './McpCapabilities';
import { useNewMcpConnection } from './useNewMcpConnection';

const formatTimestamp = (iso: string | null, neverLabel: string): string => {
  if (!iso) return neverLabel;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return neverLabel;
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
};

export const AiAssistantsSettings: React.FC = () => {
  const { t } = useTranslation('settings/ai-assistants');
  const { token } = theme.useToken();
  const [messageApi, contextHolder] = message.useMessage();
  const { trackMixpanelEvent } = useMixpanelTracking();

  const [data, setData] = useState<IMcpConnectionsPayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [isGuideOpen, setIsGuideOpen] = useState(false);

  // Only the newest list request may update the page, so a slow one can't restore a revoked row.
  const latestRequest = useRef(0);
  const finishedRefreshes = useRef(0);

  const refreshConnections = useCallback(async () => {
    const request = ++latestRequest.current;
    setIsLoading(true);
    setHasError(false);
    try {
      const response = await mcpConnectionsApiService.list();
      if (request !== latestRequest.current) return;
      if (response.done && response.body) {
        setData(response.body);
      } else {
        setHasError(true);
      }
    } catch (error) {
      if (request !== latestRequest.current) return;
      logger.error('Failed to load MCP connections', error);
      setHasError(true);
    }
    finishedRefreshes.current += 1;
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void refreshConnections();
    return () => {
      latestRequest.current += 1;
    };
  }, [refreshConnections]);

  // Background check used while the guide is open: no spinner, no error toast.
  const checkConnections = useCallback(async () => {
    const request = latestRequest.current;
    const finished = finishedRefreshes.current;
    try {
      const response = await mcpConnectionsApiService.list(true);
      // A full refresh that started or finished in the meantime may have newer data.
      const isOutdated =
        request !== latestRequest.current || finished !== finishedRefreshes.current;
      if (isOutdated || !response.done || !response.body) return null;
      setData(response.body);
      return response.body.my_connections;
    } catch (error) {
      logger.error('Failed to check for a new MCP connection', error);
      return null;
    }
  }, []);

  const newConnection = useNewMcpConnection(isGuideOpen, checkConnections, data?.my_connections);

  useEffect(() => {
    if (!newConnection) return;
    trackMixpanelEvent(evt_mcp_connection_success, {
      client_name: newConnection.client_name,
      access: newConnection.scopes.includes('write') ? 'read_write' : 'read_only',
    });
  }, [newConnection, trackMixpanelEvent]);

  useEffect(() => {
    trackMixpanelEvent(evt_mcp_settings_visit);
  }, [trackMixpanelEvent]);

  const mcpUrl = data?.mcp_url;
  const isLocalHttpUrl = !!mcpUrl && mcpUrl.startsWith('http://');

  const copyText = useCallback(
    async (value: string, successText: string) => {
      try {
        await navigator.clipboard.writeText(value);
        messageApi.success(successText);
        return true;
      } catch {
        messageApi.error(
          t('endpoint.copyFailed', {
            defaultValue: 'Could not copy. Please copy it manually.',
          })
        );
        return false;
      }
    },
    [messageApi, t]
  );

  const handleCopyUrl = useCallback(async () => {
    if (!mcpUrl) return;
    const copied = await copyText(
      mcpUrl,
      t('endpoint.copied', { defaultValue: 'MCP server URL copied to clipboard.' })
    );
    if (copied) trackMixpanelEvent(evt_mcp_server_url_copy);
  }, [copyText, mcpUrl, t, trackMixpanelEvent]);

  const openGuide = useCallback(() => {
    trackMixpanelEvent(evt_mcp_setup_guide_open);
    setIsGuideOpen(true);
  }, [trackMixpanelEvent]);

  const snippetCopied = t('guide.snippetCopied', { defaultValue: 'Copied to clipboard.' });

  const handleCopySnippet = useCallback(
    async (client: McpSnippetClient, snippet: string) => {
      if (await copyText(snippet, snippetCopied))
        trackMixpanelEvent(evt_mcp_setup_snippet_copy, { client });
    },
    [copyText, snippetCopied, trackMixpanelEvent]
  );

  const handleCopyPrompt = useCallback(
    async (goal: string, prompt: string) => {
      const copied = await copyText(
        prompt,
        t('capabilities.promptCopied', { defaultValue: 'Example copied to clipboard.' })
      );
      if (copied)
        trackMixpanelEvent(evt_mcp_example_prompt_copy, { goal, source: 'connected_guide' });
    },
    [copyText, t, trackMixpanelEvent]
  );

  const handleRevoke = useCallback(
    async (connection: IMcpConnection) => {
      setRevokingId(connection.id);
      try {
        const response = await mcpConnectionsApiService.revoke(connection.id);
        if (response.done) {
          trackMixpanelEvent(evt_mcp_connection_revoke, {
            client_name: connection.client_name,
            access: connection.scopes.includes('write') ? 'read_write' : 'read_only',
            // Rows in "My Connections" carry no is_own flag; they are always the user's.
            is_own: connection.is_own ?? true,
          });
          messageApi.success(t('messages.revoked', { defaultValue: 'Connection revoked.' }));
          await refreshConnections();
        } else {
          messageApi.error(
            response.message ||
              t('errors.revokeFailed', {
                defaultValue: 'Could not revoke the connection. Please try again.',
              })
          );
        }
      } catch (error) {
        logger.error('Failed to revoke MCP connection', error);
        messageApi.error(
          t('errors.revokeFailed', {
            defaultValue: 'Could not revoke the connection. Please try again.',
          })
        );
      } finally {
        setRevokingId(null);
      }
    },
    [refreshConnections, messageApi, t, trackMixpanelEvent]
  );

  const buildColumns = useCallback(
    (includeMember: boolean, olderIds: Set<string>): ColumnsType<IMcpConnection> => {
      const neverLabel = t('table.neverUsed', { defaultValue: 'Never' });

      const columns: ColumnsType<IMcpConnection> = [
        {
          title: t('table.client', { defaultValue: 'Assistant' }),
          dataIndex: 'client_name',
          key: 'client_name',
          render: (name: string, row: IMcpConnection) => (
            <Space size={8}>
              <RobotOutlined style={{ color: token.colorPrimary }} aria-hidden />
              <Typography.Text strong>{name}</Typography.Text>
              {olderIds.has(row.id) && (
                <Tooltip
                  title={t('table.olderDuplicateHint', {
                    defaultValue:
                      'A newer connection exists for this assistant. Revoke this one if it is no longer used.',
                  })}
                >
                  <Tag tabIndex={0}>{t('table.olderDuplicate', { defaultValue: 'Older' })}</Tag>
                </Tooltip>
              )}
            </Space>
          ),
        },
      ];

      if (includeMember) {
        columns.push({
          title: t('table.member', { defaultValue: 'Member' }),
          key: 'member',
          render: (_: unknown, row: IMcpConnection) => (
            <Space direction="vertical" size={0}>
              <Space size={6}>
                <Typography.Text>{row.user_name || row.user_email}</Typography.Text>
                {row.is_own && <Tag color="blue">{t('table.you', { defaultValue: 'You' })}</Tag>}
              </Space>
              {row.user_name && row.user_email && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {row.user_email}
                </Typography.Text>
              )}
            </Space>
          ),
        });
      }

      columns.push(
        {
          title: t('table.access', { defaultValue: 'Access' }),
          dataIndex: 'scopes',
          key: 'scopes',
          render: (scopes: IMcpConnection['scopes']) => {
            const canWrite = Array.isArray(scopes) && scopes.includes('write');
            return (
              <Tag color={canWrite ? 'gold' : 'green'}>
                {canWrite
                  ? t('table.readWrite', { defaultValue: 'Read & write' })
                  : t('table.readOnly', { defaultValue: 'Read only' })}
              </Tag>
            );
          },
        },
        {
          title: t('table.connectedAt', { defaultValue: 'Connected' }),
          dataIndex: 'created_at',
          key: 'created_at',
          render: (value: string) => (
            <Typography.Text type="secondary">{formatTimestamp(value, neverLabel)}</Typography.Text>
          ),
        },
        {
          title: t('table.lastUsed', { defaultValue: 'Last Used' }),
          dataIndex: 'last_used_at',
          key: 'last_used_at',
          render: (value: string | null) => (
            <Typography.Text type="secondary">{formatTimestamp(value, neverLabel)}</Typography.Text>
          ),
        },
        {
          title: t('table.expires', { defaultValue: 'Expires if unused' }),
          dataIndex: 'refresh_token_expires_at',
          key: 'refresh_token_expires_at',
          render: (value: string) => (
            <Typography.Text type="secondary">{formatTimestamp(value, '-')}</Typography.Text>
          ),
        },
        {
          title: t('table.actions', { defaultValue: 'Actions' }),
          key: 'actions',
          align: 'right',
          render: (_: unknown, row: IMcpConnection) => (
            <Popconfirm
              title={t('table.revokeTitle', { defaultValue: 'Revoke AI assistant access?' })}
              description={t('table.revokeDescription', {
                clientName: row.client_name,
                defaultValue:
                  'This will immediately disconnect {{clientName}} and invalidate its access and refresh tokens.',
              })}
              okText={t('table.confirmRevoke', { defaultValue: 'Revoke' })}
              cancelText={t('table.cancel', { defaultValue: 'Cancel' })}
              okButtonProps={{ danger: true, loading: revokingId === row.id }}
              onConfirm={() => handleRevoke(row)}
            >
              <Button
                danger
                size="small"
                icon={<DisconnectOutlined />}
                loading={revokingId === row.id}
                aria-label={`${t('table.revoke', { defaultValue: 'Revoke' })} ${row.client_name}`}
              >
                {t('table.revoke', { defaultValue: 'Revoke' })}
              </Button>
            </Popconfirm>
          ),
        }
      );

      return columns;
    },
    [handleRevoke, revokingId, t, token.colorPrimary]
  );

  const myColumns = useMemo(
    () => buildColumns(false, olderDuplicateIds(data?.my_connections ?? [])),
    [buildColumns, data?.my_connections]
  );
  const workspaceColumns = useMemo(
    () => buildColumns(true, olderDuplicateIds(data?.workspace_connections ?? [])),
    [buildColumns, data?.workspace_connections]
  );

  const renderTable = (
    rows: IMcpConnection[],
    columns: ColumnsType<IMcpConnection>,
    emptyText: string,
    offerConnect = false
  ) => (
    <Table<IMcpConnection>
      rowKey="id"
      loading={isLoading}
      dataSource={rows}
      columns={columns}
      pagination={rows.length > 10 ? { pageSize: 10 } : false}
      scroll={{ x: true }}
      locale={{
        emptyText: (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<Typography.Text type="secondary">{emptyText}</Typography.Text>}
          >
            {offerConnect && data?.can_use_mcp && !data.is_guest && (
              <Button type="primary" icon={<PlusOutlined />} onClick={openGuide}>
                {t('connect', { defaultValue: 'Connect an assistant' })}
              </Button>
            )}
          </Empty>
        ),
      }}
    />
  );

  if (isLoading && !data) {
    return (
      <Card>
        <Skeleton active paragraph={{ rows: 5 }} />
      </Card>
    );
  }

  if (hasError || !data) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('errors.loadFailed', {
          defaultValue: 'Could not load connected AI assistants.',
        })}
        action={
          <Button size="small" onClick={() => void refreshConnections()}>
            {t('errors.retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }

  return (
    <Flex vertical gap={16}>
      {contextHolder}

      <Flex align="flex-start" gap={12}>
        <Flex
          align="center"
          justify="center"
          aria-hidden
          style={{
            width: 40,
            height: 40,
            flex: '0 0 40px',
            borderRadius: token.borderRadiusLG,
            color: token.colorPrimary,
            background: token.colorPrimaryBg,
            fontSize: 18,
          }}
        >
          <RobotOutlined />
        </Flex>
        <div>
          <Flex align="center" gap={8} wrap style={{ marginBottom: 4 }}>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t('title', { defaultValue: 'AI Assistants (MCP)' })}
            </Typography.Title>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {t('betaTag', { defaultValue: 'BETA' })}
            </Tag>
          </Flex>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {t('subtitle', {
              defaultValue:
                'Connect Claude, ChatGPT, and other MCP-compatible AI assistants to your Worklenz workspace.',
            })}
          </Typography.Paragraph>
        </div>
      </Flex>

      {data.is_guest ? (
        <Alert
          type="warning"
          showIcon
          message={t('guestAlert.title', { defaultValue: 'Unavailable for Guest Accounts' })}
          description={t('guestAlert.description', {
            defaultValue: 'Guest accounts cannot connect external AI assistants to Worklenz.',
          })}
        />
      ) : !data.can_use_mcp ? (
        <Alert
          type="info"
          showIcon
          message={t('planAlert.title', { defaultValue: 'AI Assistants Unavailable' })}
          description={t('planAlert.description', {
            defaultValue:
              'Hosted MCP is not available for this workspace or deployment. Core MCP access is included on Free, Pro, and Business cloud plans. Any existing connections listed below can still be reviewed or revoked.',
          })}
        />
      ) : (
        <Card
          size="small"
          styles={{ body: { padding: 20 } }}
          style={{ borderColor: token.colorBorderSecondary }}
        >
          <Flex vertical gap={16}>
            <Flex align="flex-start" gap={12}>
              <Flex
                align="center"
                justify="center"
                aria-hidden
                style={{
                  width: 36,
                  height: 36,
                  flex: '0 0 36px',
                  borderRadius: token.borderRadius,
                  color: token.colorPrimary,
                  background: token.colorPrimaryBg,
                }}
              >
                <LinkOutlined />
              </Flex>
              <div style={{ minWidth: 0, flex: 1 }}>
                <Typography.Text strong style={{ fontSize: 15 }}>
                  {t('endpoint.title', { defaultValue: 'MCP Server URL' })}
                </Typography.Text>
                <Typography.Paragraph
                  type="secondary"
                  style={{ fontSize: 13, marginTop: 4, marginBottom: 0 }}
                >
                  {t('endpoint.description', {
                    defaultValue:
                      "Add this URL in your AI assistant's MCP settings. You will be asked to sign in and choose Read only or Read & write access.",
                  })}
                </Typography.Paragraph>
              </div>
            </Flex>
            <Flex vertical gap={8}>
              <Flex align="center" gap={8} wrap="wrap">
                <Space.Compact style={{ width: '100%', maxWidth: 620 }}>
                  <Input
                    readOnly
                    value={data.mcp_url}
                    aria-label={t('endpoint.title', { defaultValue: 'MCP Server URL' })}
                    style={{ fontFamily: 'monospace', minWidth: 0 }}
                  />
                  <Button icon={<CopyOutlined />} onClick={() => void handleCopyUrl()}>
                    {t('endpoint.copy', { defaultValue: 'Copy URL' })}
                  </Button>
                </Space.Compact>
              </Flex>
              <Flex>
                <Button type="primary" icon={<PlusOutlined />} onClick={openGuide}>
                  {t('connect', { defaultValue: 'Connect an assistant' })}
                </Button>
              </Flex>
              <Typography.Text
                type="secondary"
                style={{ fontSize: 12, lineHeight: 1.6, marginTop: 4 }}
              >
                {t('planLimits.summary', {
                  defaultValue:
                    'Included on Free, Pro, and Business cloud plans. Daily call limits: Free 200/day, Pro 1,000/day, Business 2,000/day.',
                })}{' '}
                {t('planLimits.budgetNote', {
                  defaultValue: 'Project budget and finance details require the Business plan.',
                })}
              </Typography.Text>
            </Flex>

            {isLocalHttpUrl && (
              <Alert
                type="info"
                showIcon
                message={t('guide.httpsNotice', {
                  defaultValue:
                    'Cloud clients like ChatGPT and Claude.ai require a public HTTPS URL (use a tunnel for local testing).',
                })}
              />
            )}
          </Flex>
        </Card>
      )}

      {/* Also shown when unavailable on the current plan, so users can see what they would get. */}
      {!data.is_guest && <McpCapabilities />}

      <Card>
        {data.is_admin ? (
          <Tabs
            items={[
              {
                key: 'my',
                label: `${t('tabs.myConnections', { defaultValue: 'My Connections' })} (${data.my_connections.length})`,
                children: renderTable(
                  data.my_connections,
                  myColumns,
                  t('empty.my', {
                    defaultValue:
                      'No AI assistants are connected to your account in this workspace.',
                  }),
                  true
                ),
              },
              {
                key: 'workspace',
                label: `${t('tabs.workspaceConnections', { defaultValue: 'Workspace Connections' })} (${data.workspace_connections.length})`,
                children: renderTable(
                  data.workspace_connections,
                  workspaceColumns,
                  t('empty.workspace', {
                    defaultValue: 'No active AI assistant connections in this workspace.',
                  })
                ),
              },
            ]}
          />
        ) : (
          renderTable(
            data.my_connections,
            myColumns,
            t('empty.my', {
              defaultValue: 'No AI assistants are connected to your account in this workspace.',
            }),
            true
          )
        )}
      </Card>

      {mcpUrl && (
        <ConnectGuideModal
          open={isGuideOpen}
          mcpUrl={mcpUrl}
          onClose={() => setIsGuideOpen(false)}
          onCopyUrl={() => void handleCopyUrl()}
          onCopyName={name => void copyText(name, snippetCopied)}
          onCopySnippet={(client, snippet) => void handleCopySnippet(client, snippet)}
          newConnection={newConnection}
          existingConnections={data?.my_connections}
          onSelectClient={client =>
            trackMixpanelEvent(evt_mcp_setup_guide_client_select, { client })
          }
          onOpenInstallLink={client => trackMixpanelEvent(evt_mcp_install_link_click, { client })}
          onCopyPrompt={(goal, prompt) => void handleCopyPrompt(goal, prompt)}
          onOpenTopic={topic => trackMixpanelEvent(evt_mcp_troubleshooting_open, { topic })}
        />
      )}
    </Flex>
  );
};

export default AiAssistantsSettings;
