import React from 'react';
import { useTranslation } from 'react-i18next';
import { Card, Collapse, Flex, Tag, Typography, theme } from '@/shared/antd-imports';
import { MCP_ACTION_COUNT, MCP_ACTION_LABELS, MCP_CAPABILITIES } from './mcp-capabilities';
import { AccessTag, useCapabilityText } from './McpPromptList';

const McpCapabilities: React.FC = () => {
  const { t } = useTranslation('settings/ai-assistants');
  const { token } = theme.useToken();
  const { goalTitle } = useCapabilityText();

  return (
    <Card size="small" styles={{ body: { padding: 4 } }}>
      <Collapse
        ghost
        expandIconPosition="end"
        items={[
          {
            key: 'actions',
            label: (
              <Flex align="center" gap={8} wrap="wrap">
                <Typography.Text strong style={{ fontSize: 15 }}>
                  {t('capabilities.title', { defaultValue: 'What can your AI assistant do?' })}
                </Typography.Text>
                <Tag style={{ marginInlineEnd: 0 }}>
                  {t('capabilities.actionCount', {
                    total: MCP_ACTION_COUNT,
                    defaultValue: '{{total}} actions',
                  })}
                </Tag>
              </Flex>
            ),
            children: (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                  gap: 12,
                }}
              >
                {MCP_CAPABILITIES.map(group => (
                  <div
                    key={group.key}
                    style={{
                      padding: 12,
                      borderRadius: token.borderRadiusLG,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Flex align="center" justify="space-between" gap={8} wrap="wrap">
                      <Typography.Text strong>{goalTitle(group)}</Typography.Text>
                      <AccessTag item={group} />
                    </Flex>
                    <ul
                      style={{
                        margin: '8px 0 0',
                        paddingInlineStart: 18,
                        color: token.colorTextSecondary,
                        lineHeight: 1.9,
                      }}
                    >
                      {group.tools.map(tool => (
                        <li key={tool}>
                          {t(`capabilities.actions.${tool}`, {
                            defaultValue: MCP_ACTION_LABELS[tool],
                          })}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
};

export default McpCapabilities;
