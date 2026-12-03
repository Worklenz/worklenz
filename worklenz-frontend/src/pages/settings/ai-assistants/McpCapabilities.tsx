import React from 'react';
import { useTranslation } from 'react-i18next';
import { CopyOutlined } from '@ant-design/icons';
import { Button, Card, Collapse, Flex, Table, Tag, Typography, theme } from '@/shared/antd-imports';
import { IMcpCapability, MCP_CAPABILITIES } from './mcp-capabilities';

interface McpCapabilitiesProps {
  onCopyPrompt: (goal: string, prompt: string) => void;
}

const McpCapabilities: React.FC<McpCapabilitiesProps> = ({ onCopyPrompt }) => {
  const { t } = useTranslation('settings/ai-assistants');
  const { token } = theme.useToken();

  const goalTitle = (item: IMcpCapability) =>
    t(`capabilities.goals.${item.key}.title`, { defaultValue: item.title });
  const goalPrompt = (item: IMcpCapability) =>
    t(`capabilities.goals.${item.key}.prompt`, { defaultValue: item.prompt });
  const accessTag = (item: IMcpCapability) => (
    <Tag color={item.access === 'write' ? 'gold' : 'green'} style={{ marginInlineEnd: 0 }}>
      {item.access === 'write'
        ? t('table.readWrite', { defaultValue: 'Read & write' })
        : t('table.readOnly', { defaultValue: 'Read only' })}
    </Tag>
  );
  const copyButton = (item: IMcpCapability) => (
    <Button
      type="text"
      size="small"
      icon={<CopyOutlined />}
      aria-label={`${t('capabilities.copyPrompt', { defaultValue: 'Copy example' })}: ${goalTitle(item)}`}
      onClick={() => onCopyPrompt(item.key, goalPrompt(item))}
    />
  );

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

        <Flex vertical gap={8}>
          {MCP_CAPABILITIES.filter(item => item.featured).map(item => (
            <Flex
              key={item.key}
              align="center"
              gap={8}
              wrap="wrap"
              style={{
                padding: '8px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Typography.Text style={{ flex: '1 1 220px' }}>{goalPrompt(item)}</Typography.Text>
              {accessTag(item)}
              {copyButton(item)}
            </Flex>
          ))}
        </Flex>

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
                            {copyButton(item)}
                          </Flex>
                        ),
                      },
                      {
                        key: 'access',
                        title: t('capabilities.columns.access', { defaultValue: 'Access needed' }),
                        render: (_: unknown, item) => accessTag(item),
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
