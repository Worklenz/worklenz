import React from 'react';
import { useTranslation } from 'react-i18next';
import { CopyOutlined } from '@ant-design/icons';
import { Button, Flex, Tag, Typography, theme } from '@/shared/antd-imports';
import { IMcpCapability } from './mcp-capabilities';

export const useCapabilityText = () => {
  const { t } = useTranslation('settings/ai-assistants');
  return {
    goalTitle: (item: IMcpCapability) =>
      t(`capabilities.goals.${item.key}.title`, { defaultValue: item.title }),
    goalPrompt: (item: IMcpCapability) =>
      t(`capabilities.goals.${item.key}.prompt`, { defaultValue: item.prompt }),
  };
};

export const AccessTag: React.FC<{ item: IMcpCapability }> = ({ item }) => {
  const { t } = useTranslation('settings/ai-assistants');
  return (
    <Tag color={item.access === 'write' ? 'gold' : 'green'} style={{ marginInlineEnd: 0 }}>
      {item.access === 'write'
        ? t('table.readWrite', { defaultValue: 'Read & write' })
        : t('table.readOnly', { defaultValue: 'Read only' })}
    </Tag>
  );
};

interface CopyPromptProps {
  item: IMcpCapability;
  onCopyPrompt: (goal: string, prompt: string) => void;
}

export const CopyPromptButton: React.FC<CopyPromptProps> = ({ item, onCopyPrompt }) => {
  const { t } = useTranslation('settings/ai-assistants');
  const { goalTitle, goalPrompt } = useCapabilityText();
  return (
    <Button
      type="text"
      size="small"
      icon={<CopyOutlined />}
      aria-label={`${t('capabilities.copyPrompt', { defaultValue: 'Copy example' })}: ${goalTitle(item)}`}
      onClick={() => onCopyPrompt(item.key, goalPrompt(item))}
    />
  );
};

interface McpPromptListProps {
  items: IMcpCapability[];
  onCopyPrompt: (goal: string, prompt: string) => void;
}

const McpPromptList: React.FC<McpPromptListProps> = ({ items, onCopyPrompt }) => {
  const { token } = theme.useToken();
  const { goalPrompt } = useCapabilityText();

  return (
    <Flex vertical gap={8}>
      {items.map(item => (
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
          <AccessTag item={item} />
          <CopyPromptButton item={item} onCopyPrompt={onCopyPrompt} />
        </Flex>
      ))}
    </Flex>
  );
};

export default McpPromptList;
