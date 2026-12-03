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
  Modal,
  Popconfirm,
  Skeleton,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import {
  CopyOutlined,
  DisconnectOutlined,
  LinkOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_mcp_connection_revoke,
  evt_mcp_server_url_copy,
  evt_mcp_settings_visit,
  evt_mcp_setup_guide_open,
  evt_mcp_setup_snippet_copy,
} from '@/shared/worklenz-analytics-events';
import { IMcpConnection, IMcpConnectionsPayload } from '@/types/mcp/mcp-oauth.types';
import logger from '@/utils/errorLogger';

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
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void refreshConnections();
    return () => {
      latestRequest.current += 1;
    };
  }, [refreshConnections]);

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
            defaultValue: 'Could not copy the URL. Please copy it manually.',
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

  const claudeCodeCommand = mcpUrl ? `claude mcp add --transport http worklenz ${mcpUrl}` : '';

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
    (includeMember: boolean): ColumnsType<IMcpConnection> => {
      const neverLabel = t('table.neverUsed', { defaultValue: 'Never' });

      const columns: ColumnsType<IMcpConnection> = [
        {
          title: t('table.client', { defaultValue: 'Assistant' }),
          dataIndex: 'client_name',
          key: 'client_name',
          render: (name: string) => (
            <Space size={8}>
              <RobotOutlined style={{ color: token.colorPrimary }} aria-hidden />
              <Typography.Text strong>{name}</Typography.Text>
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

  const myColumns = useMemo(() => buildColumns(false), [buildColumns]);
  const workspaceColumns = useMemo(() => buildColumns(true), [buildColumns]);

  const renderTable = (
    rows: IMcpConnection[],
    columns: ColumnsType<IMcpConnection>,
    emptyText: string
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
          />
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
          <Typography.Title level={4} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('title', { defaultValue: 'AI Assistants (MCP)' })}
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {t('subtitle', {
              defaultValue:
                'Connect Claude, Cursor, ChatGPT, and other MCP-compatible AI assistants to your Worklenz workspace.',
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
          message={t('planAlert.title', { defaultValue: 'Business Plan Required' })}
          description={t('planAlert.description', {
            defaultValue:
              'Connecting AI assistants via Hosted MCP requires a Business plan. Any existing connections listed below can still be reviewed or revoked.',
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
                  <Button
                    type="primary"
                    icon={<CopyOutlined />}
                    onClick={() => void handleCopyUrl()}
                  >
                    {t('endpoint.copy', { defaultValue: 'Copy URL' })}
                  </Button>
                </Space.Compact>
              </Flex>
              <Flex>
                <Button
                  icon={<QuestionCircleOutlined />}
                  onClick={() => {
                    trackMixpanelEvent(evt_mcp_setup_guide_open);
                    setIsGuideOpen(true);
                  }}
                >
                  {t('guide.title', { defaultValue: 'Setup guide: Claude & ChatGPT' })}
                </Button>
              </Flex>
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
                  })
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
            })
          )
        )}
      </Card>

      <Modal
        title={t('guide.title', { defaultValue: 'Setup guide: Claude & ChatGPT' })}
        open={isGuideOpen}
        onCancel={() => setIsGuideOpen(false)}
        footer={null}
        width={600}
      >
        <Tabs
          items={[
            {
              key: 'claude',
              label: 'Claude',
              children: (
                <Flex vertical gap={10}>
                  <Typography.Text strong style={{ fontSize: 13 }}>
                    {t('guide.claude.webTitle', {
                      defaultValue: 'Claude.ai & Claude Desktop',
                    })}
                  </Typography.Text>
                  <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    <li>
                      {t('guide.claude.step1', {
                        defaultValue: 'Open Customize → Connectors → Add custom connector.',
                      })}
                    </li>
                    <li>
                      {t('guide.claude.step2', {
                        defaultValue: 'Paste the MCP Server URL above and click Add / Connect.',
                      })}
                    </li>
                    <li>
                      {t('guide.claude.step3', {
                        defaultValue:
                          'Sign in to Worklenz and select Read only or Read and write access.',
                      })}
                    </li>
                  </ol>
                  <Typography.Text strong style={{ fontSize: 13, marginTop: 4 }}>
                    {t('guide.claude.cliTitle', {
                      defaultValue: 'Claude Code (CLI)',
                    })}
                  </Typography.Text>
                  <Flex
                    align="center"
                    justify="space-between"
                    gap={8}
                    style={{
                      padding: '8px 12px',
                      borderRadius: token.borderRadius,
                      backgroundColor: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>
                      {claudeCodeCommand}
                    </Typography.Text>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() =>
                        void copyText(
                          claudeCodeCommand,
                          t('guide.snippetCopied', {
                            defaultValue: 'Snippet copied to clipboard.',
                          })
                        ).then(copied => {
                          if (copied)
                            trackMixpanelEvent(evt_mcp_setup_snippet_copy, {
                              client: 'claude_code',
                            });
                        })
                      }
                    >
                      {t('guide.copySnippet', { defaultValue: 'Copy' })}
                    </Button>
                  </Flex>
                </Flex>
              ),
            },
            {
              key: 'chatgpt',
              label: 'ChatGPT',
              children: (
                <Flex vertical gap={8}>
                  <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    <li>
                      {t('guide.chatgpt.step1', {
                        defaultValue:
                          'Open ChatGPT Plugins, select the + button, then choose Add custom MCP server.',
                      })}
                    </li>
                    <li>
                      {t('guide.chatgpt.step2', {
                        defaultValue:
                          'Enter a name (e.g. Worklenz) and paste the public HTTPS MCP Server URL under Connection.',
                      })}
                    </li>
                    <li>
                      {t('guide.chatgpt.step3', {
                        defaultValue:
                          'Select OAuth authentication, check "I understand and want to continue", and click Create as a plugin.',
                      })}
                    </li>
                    <li>
                      {t('guide.chatgpt.step4', {
                        defaultValue:
                          'Complete Worklenz sign-in and choose Read only or Read and write access.',
                      })}
                    </li>
                  </ol>
                </Flex>
              ),
            },
          ]}
        />
      </Modal>
    </Flex>
  );
};

export default AiAssistantsSettings;
