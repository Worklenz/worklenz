import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyOutlined, ExportOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  Modal,
  Result,
  Space,
  Spin,
  Typography,
  theme,
} from '@/shared/antd-imports';
import { IMcpConnection } from '@/types/mcp/mcp-oauth.types';
import { AssistantClientKey, AssistantToolIcon } from './AssistantToolIcon';
import { MCP_CAPABILITIES } from './mcp-capabilities';
import { McpInstallClient, mcpInstallLink } from './mcp-install-links';
import McpPromptList from './McpPromptList';
import McpTroubleshooting from './McpTroubleshooting';

export type McpSnippetClient = 'claude_code' | 'cursor';

interface ConnectGuideModalProps {
  open: boolean;
  mcpUrl: string;
  onClose: () => void;
  onCopyUrl: () => void;
  onCopyName: (name: string) => void;
  onCopySnippet: (client: McpSnippetClient, snippet: string) => void;
  /** A connection that appeared while the guide was open. */
  newConnection: IMcpConnection | null;
  /** Connections already active for the user in this workspace. */
  existingConnections?: IMcpConnection[];
  onSelectClient: (client: string) => void;
  onOpenInstallLink: (client: McpInstallClient) => void;
  onCopyPrompt: (goal: string, prompt: string) => void;
  onOpenTopic: (topic: string) => void;
}

const SERVER_NAME = 'Worklenz';

const matchesSelectedClient = (connection: IMcpConnection, tabKey: string): boolean => {
  const name = connection.client_name.trim().toLowerCase();
  if (tabKey === 'other') return false;
  if (tabKey === 'vscode') {
    return name.includes('vs code') || name.includes('visual studio code') || name.includes('vscode');
  }
  if (tabKey === 'claude') return name.includes('claude') && !name.includes('claude code');
  return name.includes(tabKey.replace('-', ' '));
};

const ConnectGuideModal: React.FC<ConnectGuideModalProps> = ({
  open,
  mcpUrl,
  onClose,
  onCopyUrl,
  onCopyName,
  onCopySnippet,
  newConnection,
  existingConnections,
  onSelectClient,
  onOpenInstallLink,
  onCopyPrompt,
  onOpenTopic,
}) => {
  const { t } = useTranslation('settings/ai-assistants');
  const { token } = theme.useToken();
  const [client, setClient] = useState('claude');

  const claudeCodeCommand = `claude mcp add --transport http worklenz ${mcpUrl}`;
  const cursorConfig = JSON.stringify({ mcpServers: { worklenz: { url: mcpUrl } } }, null, 2);
  const signIn = t('guide.signIn', {
    defaultValue: 'Sign in to Worklenz and choose Read only or Read and write access.',
  });

  const snippet = (client: McpSnippetClient, value: string) => (
    <Flex
      align="flex-start"
      justify="space-between"
      gap={8}
      style={{
        marginTop: 8,
        padding: '8px 12px',
        borderRadius: token.borderRadius,
        background: token.colorFillAlter,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
        {value}
      </pre>
      <Button size="small" icon={<CopyOutlined />} onClick={() => onCopySnippet(client, value)}>
        {t('guide.copySnippet', { defaultValue: 'Copy' })}
      </Button>
    </Flex>
  );

  const steps = (items: React.ReactNode[]) => (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {items.map((item, index) => (
        <li
          key={index}
          style={{ display: 'flex', gap: 12, marginTop: index ? 16 : 0, lineHeight: '22px' }}
        >
          <span
            aria-hidden
            style={{
              width: 22,
              height: 22,
              flex: '0 0 22px',
              borderRadius: '50%',
              textAlign: 'center',
              fontSize: 12,
              fontWeight: 600,
              color: token.colorPrimary,
              background: token.colorPrimaryBg,
            }}
          >
            {index + 1}
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>{item}</div>
        </li>
      ))}
    </ol>
  );

  const manualClaudeSteps = [
    t('guide.claude.step1', {
      defaultValue: 'Open Customize → Connectors → Add custom connector.',
    }),
    <>
      {t('guide.claude.step2', {
        defaultValue: 'Enter a name, paste the MCP Server URL and click Add, then Connect.',
      })}
      <div>
        <Button
          size="small"
          icon={<CopyOutlined />}
          style={{ marginTop: 8 }}
          onClick={() => onCopyName(SERVER_NAME)}
        >
          {t('guide.copyName', { name: SERVER_NAME, defaultValue: 'Copy name: {{name}}' })}
        </Button>
      </div>
    </>,
  ];

  // A one-click link to add the server, with the manual steps kept for when the link does nothing.
  const installTab = (
    client: McpInstallClient,
    appName: string,
    followUp: string,
    manualSteps: React.ReactNode[]
  ) => (
    <>
      {steps([
        <>
          {t('guide.openStep', {
            client: appName,
            defaultValue: 'Open {{client}} with the details already filled in:',
          })}
          <div style={{ marginTop: 8 }}>
            <Button
              type="primary"
              icon={<ExportOutlined />}
              href={mcpInstallLink(client, mcpUrl)}
              target={client === 'claude' ? '_blank' : undefined}
              rel="noopener noreferrer"
              onClick={() => onOpenInstallLink(client)}
            >
              {t('guide.addButton', { client: appName, defaultValue: 'Add to {{client}}' })}
            </Button>
          </div>
        </>,
        followUp,
        signIn,
      ])}
      <Collapse
        ghost
        size="small"
        style={{ marginTop: 12, borderTop: `1px solid ${token.colorBorderSecondary}` }}
        items={[
          {
            key: 'manual',
            label: t('guide.manual', { defaultValue: 'Add it manually instead' }),
            children: steps(manualSteps),
          },
        ]}
      />
    </>
  );

  const tabs = [
    {
      key: 'claude',
      label: 'Claude',
      // Claude can only reach a public HTTPS server, so a local URL gets the manual steps.
      children: mcpUrl.startsWith('https://')
        ? installTab(
            'claude',
            'Claude',
            t('guide.claude.confirmStep', {
              defaultValue: 'In Claude, check the details, click Add, then Connect.',
            }),
            manualClaudeSteps
          )
        : steps([...manualClaudeSteps, signIn]),
    },
    {
      key: 'claude-code',
      label: 'Claude Code',
      children: steps([
        <>
          {t('guide.claudeCode.step1', { defaultValue: 'Run this command in your terminal:' })}
          {snippet('claude_code', claudeCodeCommand)}
        </>,
        t('guide.claudeCode.step2', {
          defaultValue: 'In Claude Code, run /mcp, select worklenz and choose Authenticate.',
        }),
        signIn,
      ]),
    },
    {
      key: 'chatgpt',
      label: 'ChatGPT',
      children: steps([
        t('guide.chatgpt.step1', {
          defaultValue:
            'Open ChatGPT Plugins, select the + button, then choose Add custom MCP server.',
        }),
        t('guide.chatgpt.step2', {
          defaultValue:
            'Enter a name (e.g. Worklenz) and paste the public HTTPS MCP Server URL under Connection.',
        }),
        t('guide.chatgpt.step3', {
          defaultValue:
            'Select OAuth authentication, check "I understand and want to continue", and click Create as a plugin.',
        }),
        signIn,
      ]),
    },
    {
      key: 'cursor',
      label: 'Cursor',
      children: installTab(
        'cursor',
        'Cursor',
        t('guide.cursor.step2', {
          defaultValue: "Open Cursor's MCP settings and start the sign-in for worklenz.",
        }),
        [
          <>
            {t('guide.cursor.step1', {
              defaultValue:
                'Add Worklenz to your Cursor MCP configuration file (~/.cursor/mcp.json):',
            })}
            {snippet('cursor', cursorConfig)}
          </>,
        ]
      ),
    },
    {
      key: 'vscode',
      label: 'VS Code',
      children: installTab(
        'vscode',
        'VS Code',
        t('guide.vscode.confirmStep', {
          defaultValue: 'In VS Code, confirm the installation, then start the server and sign in.',
        }),
        [
          t('guide.vscode.manualStep', {
            defaultValue:
              'Run "MCP: Add Server" from the Command Palette, choose HTTP and paste the MCP Server URL.',
          }),
        ]
      ),
    },
    {
      key: 'other',
      label: t('guide.other.tab', { defaultValue: 'Other' }),
      children: steps([
        t('guide.other.step1', {
          defaultValue:
            'In your assistant, add a remote (Streamable HTTP) MCP server and paste the MCP Server URL.',
        }),
        t('guide.other.step2', {
          defaultValue: 'If asked for an authentication type, choose OAuth.',
        }),
        signIn,
      ]),
    },
  ];

  const selected = tabs.find(tab => tab.key === client) ?? tabs[0];

  const selectClient = (key: string) => {
    if (key === client) return;
    setClient(key);
    onSelectClient(key);
  };

  const sectionLabel = (text: string) => (
    <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
      {text}
    </Typography.Text>
  );

  const existingMatch = existingConnections?.find(connection =>
    matchesSelectedClient(connection, selected.key)
  );

  const grantedPrompts = MCP_CAPABILITIES.filter(
    item => item.featured && (item.access === 'read' || newConnection?.scopes.includes('write'))
  );

  return (
    <Modal
      title={t('guide.title', { defaultValue: 'Connect an AI assistant' })}
      open={open}
      onCancel={onClose}
      footer={null}
      width={640}
    >
      {newConnection ? (
        <Flex vertical gap={12}>
          <Result
            status="success"
            style={{ padding: '12px 0' }}
            title={t('guide.connected.title', {
              client: newConnection.client_name,
              defaultValue: '{{client}} is connected',
            })}
            subTitle={t('guide.connected.tryAsking', {
              defaultValue: 'Go back to your assistant and try asking:',
            })}
          />
          <McpPromptList items={grantedPrompts} onCopyPrompt={onCopyPrompt} />
          <Flex justify="flex-end">
            <Button type="primary" onClick={onClose}>
              {t('guide.connected.done', { defaultValue: 'Done' })}
            </Button>
          </Flex>
        </Flex>
      ) : (
        <Flex vertical gap={20} style={{ marginTop: 16 }}>
          <div>
            {sectionLabel(t('guide.chooseClient', { defaultValue: 'Choose your assistant' }))}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: 8,
              }}
            >
              {tabs.map(tab => {
                const isSelected = tab.key === selected.key;
                return (
                  <Button
                    key={tab.key}
                    aria-pressed={isSelected}
                    icon={<AssistantToolIcon client={tab.key as AssistantClientKey} />}
                    onClick={() => selectClient(tab.key)}
                    style={{
                      height: 40,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      ...(isSelected && {
                        color: token.colorPrimary,
                        borderColor: token.colorPrimary,
                        background: token.colorPrimaryBg,
                        fontWeight: 600,
                      }),
                    }}
                  >
                    {tab.label}
                  </Button>
                );
              })}
            </div>
          </div>

          <div>
            {sectionLabel(t('endpoint.title', { defaultValue: 'MCP Server URL' }))}
            <Space.Compact style={{ width: '100%' }}>
              <Input
                readOnly
                value={mcpUrl}
                aria-label={t('endpoint.title', { defaultValue: 'MCP Server URL' })}
                style={{ fontFamily: 'monospace', minWidth: 0 }}
              />
              <Button icon={<CopyOutlined />} onClick={onCopyUrl}>
                {t('endpoint.copy', { defaultValue: 'Copy URL' })}
              </Button>
            </Space.Compact>
          </div>

          {mcpUrl.startsWith('http://') && (
            <Alert
              type="info"
              showIcon
              message={t('guide.httpsNotice', {
                defaultValue:
                  'Cloud clients like ChatGPT and Claude.ai require a public HTTPS URL (use a tunnel for local testing).',
              })}
            />
          )}

          <div
            // Remounted per assistant, so "Add it manually" starts closed each time.
            key={selected.key}
            style={{
              padding: 16,
              borderRadius: token.borderRadiusLG,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {selected.children}
          </div>

          <div>
            {existingMatch ? (
              <Alert
                type="success"
                showIcon
                message={t('guide.alreadyConnected', {
                  client: existingMatch.client_name,
                  defaultValue:
                    '{{client}} is already connected. Reconnect above to refresh its access, or add another assistant.',
                })}
              />
            ) : (
              <Flex
                align="center"
                gap={12}
                role="status"
                style={{
                  padding: '10px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillAlter,
                }}
              >
                <Spin size="small" />
                <Typography.Text type="secondary">
                  {t('guide.waiting', {
                    defaultValue: 'Waiting for your assistant to connect. This updates on its own.',
                  })}
                </Typography.Text>
              </Flex>
            )}

            <McpTroubleshooting onOpenTopic={onOpenTopic} />
          </div>
        </Flex>
      )}
    </Modal>
  );
};

export default ConnectGuideModal;
