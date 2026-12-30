import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EditOutlined, InfoCircleOutlined, UndoOutlined } from '@ant-design/icons';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { Alert, Button, Flex, Input, Modal, Tag, Typography, theme } from '@/shared/antd-imports';
import type { MessageTemplateKey, MessageTemplates, PortalSettingsV2 } from '@/types/client-portal/v2';
import { SectionCard } from './SectionCard';

export const MAX_TEMPLATE_LENGTH = 1000;

export const TEMPLATE_PLACEHOLDERS = [
  '{first_name}',
  '{item}',
  '{link}',
  '{workspace}',
  '{your_name}',
] as const;

export const DEFAULT_MESSAGE_TEMPLATES: Record<MessageTemplateKey, string> = {
  invite: 'Hi {first_name}, here is your link to the {workspace} client portal: {link}',
  approval: 'Hi {first_name}, {item} is ready for your approval. Review it here: {link}',
  general: 'Hi {first_name}, you have an update in the {workspace} client portal: {link}',
};

interface TemplateDefinition {
  key: MessageTemplateKey;
  titleKey: string;
  titleDefault: string;
  descriptionKey: string;
  descriptionDefault: string;
  channelsKey: string;
  channelsDefault: string;
  bodyKey: string;
}

const TEMPLATE_DEFINITIONS: TemplateDefinition[] = [
  {
    key: 'invite',
    titleKey: 'templates.invite.title',
    titleDefault: 'Portal invite',
    descriptionKey: 'templates.invite.description',
    descriptionDefault: 'Used when inviting a person or sharing their portal link.',
    channelsKey: 'templates.channels.whatsappOnly',
    channelsDefault: 'WhatsApp',
    bodyKey: 'templates.invite.defaultBody',
  },
  {
    key: 'approval',
    titleKey: 'templates.approval.title',
    titleDefault: 'Approval reminder',
    descriptionKey: 'templates.approval.description',
    descriptionDefault: 'Used when nudging someone to review an approval.',
    channelsKey: 'templates.channels.whatsappOnly',
    channelsDefault: 'WhatsApp',
    bodyKey: 'templates.approval.defaultBody',
  },
  {
    key: 'general',
    titleKey: 'templates.general.title',
    titleDefault: 'General message',
    descriptionKey: 'templates.general.description',
    descriptionDefault: 'Used for general updates sent from the portal.',
    channelsKey: 'templates.channels.whatsappOnly',
    channelsDefault: 'WhatsApp',
    bodyKey: 'templates.general.defaultBody',
  },
];

export interface TemplateSampleValues {
  first_name: string;
  item: string;
  link: string;
  workspace: string;
  your_name: string;
}

export const renderTemplatePreview = (
  templateText: string,
  samples: TemplateSampleValues
): string => {
  const hasLink = templateText.includes('{link}');
  const replaced = templateText
    .replaceAll('{first_name}', samples.first_name)
    .replaceAll('{item}', samples.item)
    .replaceAll('{link}', samples.link)
    .replaceAll('{workspace}', samples.workspace)
    .replaceAll('{your_name}', samples.your_name);

  if (!hasLink && replaced.trim().length > 0) {
    return `${replaced.trim()} ${samples.link}`;
  }
  return replaced;
};

interface MessageTemplatesSectionProps {
  settings: PortalSettingsV2;
  onChange: (patch: Partial<PortalSettingsV2>) => void;
}

export const MessageTemplatesSection: React.FC<MessageTemplatesSectionProps> = ({
  settings,
  onChange,
}) => {
  const { t } = useTranslation('client-portal-v2-settings');
  const { token } = theme.useToken();
  const textAreaRef = useRef<TextAreaRef>(null);

  const [editingKey, setEditingKey] = useState<MessageTemplateKey | null>(null);
  const [draftText, setDraftText] = useState('');

  const templates: MessageTemplates = settings.message_templates ?? {
    invite: null,
    approval: null,
    general: null,
  };

  const getDefaultBody = (key: MessageTemplateKey): string => {
    const def = TEMPLATE_DEFINITIONS.find(item => item.key === key);
    return t(def?.bodyKey ?? `templates.${key}.defaultBody`, {
      defaultValue: DEFAULT_MESSAGE_TEMPLATES[key],
    });
  };

  const sampleValues: TemplateSampleValues = {
    first_name: t('templates.samples.firstName', { defaultValue: 'Sam' }),
    item: t('templates.samples.item', { defaultValue: 'Homepage redesign' }),
    link: 'https://portal.worklenz.com/go#abc123',
    workspace: t('templates.samples.workspace', { defaultValue: 'Acme Studio' }),
    your_name: t('templates.samples.yourName', { defaultValue: 'Alex' }),
  };

  const openEditor = (key: MessageTemplateKey) => {
    const custom = templates[key];
    setEditingKey(key);
    setDraftText(custom && custom.length > 0 ? custom : getDefaultBody(key));
  };

  const closeEditor = () => {
    setEditingKey(null);
    setDraftText('');
  };

  const handleUseDefault = (key: MessageTemplateKey) => {
    onChange({
      message_templates: {
        ...templates,
        [key]: null,
      },
    });
  };

  const handleSaveEditor = () => {
    if (!editingKey) return;
    if (draftText.length > MAX_TEMPLATE_LENGTH) return;
    const defaultBody = getDefaultBody(editingKey);
    const nextValue = draftText.trim() === '' || draftText === defaultBody ? null : draftText;
    onChange({
      message_templates: {
        ...templates,
        [editingKey]: nextValue,
      },
    });
    closeEditor();
  };

  const handleInsertPlaceholder = (placeholder: string) => {
    const el = textAreaRef.current?.resizableTextArea?.textArea;
    if (!el) {
      setDraftText(prev => `${prev}${placeholder}`);
      return;
    }
    const start = el.selectionStart ?? draftText.length;
    const end = el.selectionEnd ?? draftText.length;
    const next = `${draftText.slice(0, start)}${placeholder}${draftText.slice(end)}`;
    setDraftText(next);
    const nextCursor = start + placeholder.length;
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const isTooLong = draftText.length > MAX_TEMPLATE_LENGTH;
  const isMissingLink = !draftText.includes('{link}');
  const editingDef = editingKey ? TEMPLATE_DEFINITIONS.find(item => item.key === editingKey) : undefined;
  const editingTitle = editingDef
    ? t(editingDef.titleKey, { defaultValue: editingDef.titleDefault })
    : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Alert
        type="info"
        showIcon
        icon={<InfoCircleOutlined />}
        message={t('templates.helper', {
          defaultValue:
            'Placeholders fill in automatically: {first_name}, {item}, {link}, {workspace}, {your_name}. If {link} is missing, the link is added at the end.',
        })}
      />

      {TEMPLATE_DEFINITIONS.map(def => {
        const customValue = templates[def.key];
        const isCustom = typeof customValue === 'string' && customValue.trim().length > 0;
        const textInUse = isCustom ? customValue : getDefaultBody(def.key);
        const title = t(def.titleKey, { defaultValue: def.titleDefault });

        return (
          <SectionCard
            key={def.key}
            title={
              <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                <Flex align="center" wrap="wrap" gap={8}>
                  <span>{title}</span>
                  <Tag style={{ margin: 0, fontWeight: 400 }}>
                    {t(def.channelsKey, { defaultValue: def.channelsDefault })}
                  </Tag>
                  <Tag color={isCustom ? 'blue' : 'default'} style={{ margin: 0, fontWeight: 400 }}>
                    {isCustom
                      ? t('templates.customBadge', { defaultValue: 'Custom' })
                      : t('templates.defaultBadge', { defaultValue: 'Default' })}
                  </Tag>
                </Flex>
                <Flex gap={8} wrap="wrap">
                  {isCustom && (
                    <Button
                      size="small"
                      icon={<UndoOutlined aria-hidden />}
                      aria-label={t('templates.useDefaultFor', {
                        template: title,
                        defaultValue: 'Use default for {{template}}',
                      })}
                      onClick={() => handleUseDefault(def.key)}
                    >
                      {t('templates.useDefault', { defaultValue: 'Use default' })}
                    </Button>
                  )}
                  <Button
                    size="small"
                    icon={<EditOutlined aria-hidden />}
                    aria-label={t('templates.editFor', {
                      template: title,
                      defaultValue: 'Edit {{template}}',
                    })}
                    onClick={() => openEditor(def.key)}
                  >
                    {t('templates.edit', { defaultValue: 'Edit' })}
                  </Button>
                </Flex>
              </Flex>
            }
            description={t(def.descriptionKey, { defaultValue: def.descriptionDefault })}
          >
            <div
              style={{
                padding: '10px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 13,
                color: token.colorText,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {textInUse}
            </div>
          </SectionCard>
        );
      })}

      <Modal
        open={editingKey !== null}
        onCancel={closeEditor}
        title={t('templates.editorTitle', {
          template: editingTitle,
          defaultValue: 'Edit {{template}}',
        })}
        okText={t('templates.apply', { defaultValue: 'Save template' })}
        cancelText={t('templates.cancel', { defaultValue: 'Cancel' })}
        onOk={handleSaveEditor}
        okButtonProps={{ disabled: isTooLong }}
        width={600}
        destroyOnClose
      >
        <Flex vertical gap={12}>
          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
              {t('templates.messageLabel', { defaultValue: 'Message' })}
            </Typography.Text>
            <Input.TextArea
              ref={textAreaRef}
              value={draftText}
              onChange={event => setDraftText(event.target.value)}
              autoSize={{ minRows: 4, maxRows: 8 }}
              status={isTooLong ? 'error' : undefined}
              aria-label={t('templates.messageLabel', { defaultValue: 'Message' })}
              aria-invalid={isTooLong}
            />
            <Flex justify="space-between" align="center" wrap="wrap" gap={8} style={{ marginTop: 4 }}>
              <Typography.Text
                type={isTooLong ? 'danger' : 'secondary'}
                style={{ fontSize: 12 }}
                role={isTooLong ? 'alert' : undefined}
              >
                {isTooLong
                  ? t('templates.tooLong', {
                      max: MAX_TEMPLATE_LENGTH,
                      defaultValue: 'Message must be {{max}} characters or fewer.',
                    })
                  : isMissingLink
                    ? t('templates.linkAppendedNote', {
                        defaultValue: 'The link is added at the end if {link} is missing.',
                      })
                    : t('templates.emptyClearsNote', {
                        defaultValue: 'Leave blank to use the default message.',
                      })}
              </Typography.Text>
              <Typography.Text
                type={isTooLong ? 'danger' : 'secondary'}
                style={{ fontSize: 12, marginInlineStart: 'auto' }}
              >
                {t('templates.charCounter', {
                  count: draftText.length,
                  max: MAX_TEMPLATE_LENGTH,
                  defaultValue: '{{count}} / {{max}}',
                })}
              </Typography.Text>
            </Flex>
          </div>

          <div>
            <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>
              {t('templates.insertPlaceholder', { defaultValue: 'Insert placeholder at cursor' })}
            </Typography.Text>
            <Flex gap={6} wrap="wrap">
              {TEMPLATE_PLACEHOLDERS.map(placeholder => (
                <Button
                  key={placeholder}
                  size="small"
                  onClick={() => handleInsertPlaceholder(placeholder)}
                >
                  {placeholder}
                </Button>
              ))}
            </Flex>
          </div>

          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>
              {t('templates.previewLabel', { defaultValue: 'Preview' })}
            </Typography.Text>
            <div
              data-testid="template-live-preview"
              style={{
                padding: '10px 12px',
                borderRadius: token.borderRadius,
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                fontSize: 13,
                color: token.colorText,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {draftText.trim().length > 0
                ? renderTemplatePreview(draftText, sampleValues)
                : renderTemplatePreview(editingKey ? getDefaultBody(editingKey) : '', sampleValues)}
            </div>
            {isMissingLink && (
              <Typography.Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
                {t('templates.linkAppendedNote', {
                  defaultValue: 'The link is added at the end if {link} is missing.',
                })}
              </Typography.Text>
            )}
          </div>
        </Flex>
      </Modal>
    </div>
  );
};

export default MessageTemplatesSection;
