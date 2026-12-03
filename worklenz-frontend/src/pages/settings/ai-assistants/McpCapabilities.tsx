import React from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Collapse, Flex, Table, Typography, theme } from '@/shared/antd-imports';
import { IMcpCapability, MCP_CAPABILITIES } from './mcp-capabilities';
import McpPromptList, { AccessTag, CopyPromptButton, useCapabilityText } from './McpPromptList';

interface McpCapabilitiesProps {
  onCopyPrompt: (goal: string, prompt: string) => void;
}

const McpCapabilities: React.FC<McpCapabilitiesProps> = ({ onCopyPrompt }) => {
  const { t } = useTranslation('settings/ai-assistants');
  const { token } = theme.useToken();

  const { goalTitle, goalPrompt } = useCapabilityText();

  const notes = [
    t('capabilities.notes.permissions', {
      defaultValue:
        'It only sees and does what you are allowed to in Worklenz. Creating projects needs an owner or admin, and costs need finance access.',
    }),
    t('capabilities.notes.deletion', {
      defaultValue:
        'With read and write access, it can permanently delete tasks, phases and sprints.',
    }),
    t('capabilities.notes.limits', {
      defaultValue:
        'It cannot delete projects, manage members or billing, upload files, or edit or delete comments and time logs.',
    }),
  ];

  return (
    <Card size="small" styles={{ body: { padding: 20 } }}>
      <Flex vertical gap={12}>
        <div>
          <Typography.Text strong style={{ fontSize: 15 }}>
            {t('capabilities.title', { defaultValue: 'What can your AI assistant do?' })}
          </Typography.Text>
          <Typography.Paragraph type="secondary" style={{ fontSize: 13, margin: '4px 0 0' }}>
            {t('capabilities.intro', { defaultValue: 'Ask in your own words. For example:' })}
          </Typography.Paragraph>
        </div>

        <McpPromptList
          items={MCP_CAPABILITIES.filter(item => item.featured)}
          onCopyPrompt={onCopyPrompt}
        />

        <Collapse
          ghost
          items={[
            {
              key: 'all',
              label: t('capabilities.showAll', { defaultValue: 'See everything it can do' }),
              children: (
                <Flex vertical gap={12}>
                  <Table<IMcpCapability>
                    rowKey="key"
                    size="small"
                    pagination={false}
                    scroll={{ x: true }}
                    dataSource={MCP_CAPABILITIES}
                    columns={[
                      {
                        key: 'goal',
                        title: t('capabilities.columns.goal', { defaultValue: 'Goal' }),
                        render: (_: unknown, item) => (
                          <Typography.Text strong>{goalTitle(item)}</Typography.Text>
                        ),
                      },
                      {
                        key: 'prompt',
                        title: t('capabilities.columns.example', {
                          defaultValue: 'Ask something like',
                        }),
                        render: (_: unknown, item) => (
                          <Flex align="center" justify="space-between" gap={8}>
                            <span>{goalPrompt(item)}</span>
                            <CopyPromptButton item={item} onCopyPrompt={onCopyPrompt} />
                          </Flex>
                        ),
                      },
                      {
                        key: 'access',
                        title: t('capabilities.columns.access', { defaultValue: 'Access needed' }),
                        render: (_: unknown, item) => <AccessTag item={item} />,
                      },
                    ]}
                  />
                  <div>
                    <Typography.Text strong>
                      {t('capabilities.notes.title', { defaultValue: 'Good to know' })}
                    </Typography.Text>
                    <ul
                      style={{
                        margin: '4px 0 0',
                        paddingInlineStart: 18,
                        color: token.colorTextSecondary,
                      }}
                    >
                      {notes.map(note => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </div>
                </Flex>
              ),
            },
          ]}
        />
      </Flex>
    </Card>
  );
};

export default McpCapabilities;
