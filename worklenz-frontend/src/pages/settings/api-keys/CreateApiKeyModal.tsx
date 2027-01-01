import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import dayjs, { Dayjs } from 'dayjs';
import { CheckOutlined, CopyOutlined } from '@ant-design/icons';

import { apiKeysApiService } from '@/api/api-keys/api-keys.api.service';
import {
  Alert,
  Button,
  DatePicker,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Typography,
} from '@/shared/antd-imports';
import { ICreatedApiKey } from '@/types/api-keys/api-key.types';
import { copyToClipboard } from '@/utils/copy-to-clipboard';
import { ApiKeyExpiryChoice, getExpiresAt } from './api-key-utils';

interface CreateApiKeyModalProps {
  onClose: () => void;
  /** Called without the key itself, which must not leave this dialog. */
  onCreated: () => void;
}

interface CreateApiKeyFormValues {
  name: string;
  access: 'read' | 'write';
  expiry: ApiKeyExpiryChoice;
  customDate?: Dayjs | null;
}

const NAME_MAX_LENGTH = 100;

/** Mount only while open: unmounting is what clears the one-time key from memory. */
const CreateApiKeyModal = ({ onClose, onCreated }: CreateApiKeyModalProps) => {
  const { t } = useTranslation('settings/api-keys');
  const [form] = Form.useForm<CreateApiKeyFormValues>();
  const expiry = Form.useWatch('expiry', form);
  const [isSaving, setIsSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [created, setCreated] = useState<Pick<ICreatedApiKey, 'key' | 'name'> | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const handleSubmit = async (values: CreateApiKeyFormValues) => {
    if (isSaving) return;
    setIsSaving(true);
    setErrorText(null);
    try {
      const response = await apiKeysApiService.create({
        name: values.name.trim(),
        scopes: values.access === 'write' ? ['read', 'write'] : ['read'],
        expires_at: getExpiresAt(values.expiry, values.customDate),
      });
      if (!response.done || !response.body?.key) throw new Error('API key was not created');
      setCreated({ key: response.body.key, name: response.body.name });
      onCreated();
    } catch (error) {
      // Not logged: a failed request carries its payload and headers.
      const code = (error as { response?: { data?: { body?: { code?: string } } } })?.response?.data
        ?.body?.code;
      setErrorText(
        code === 'plan_required'
          ? t('planAlert.description', { defaultValue: 'Your plan does not include API access.' })
          : t('errors.createFailed', {
              defaultValue: 'Could not create the API key. Please try again.',
            })
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!created) return;
    setCopyState((await copyToClipboard(created.key)) ? 'copied' : 'failed');
  };

  if (created) {
    return (
      <Modal
        open
        // Closing loses the key for good, so only the Done button closes this step.
        closable={false}
        maskClosable={false}
        keyboard={false}
        title={t('created.title', { defaultValue: 'Copy your API key' })}
        footer={
          <Button type="primary" onClick={onClose}>
            {t('created.done', { defaultValue: 'Done' })}
          </Button>
        }
      >
        <Flex vertical gap={16}>
          <Alert
            type="warning"
            showIcon
            message={t('created.warning', {
              defaultValue: 'You can only see this key now. Copy it and keep it in a safe place.',
            })}
          />
          <Flex vertical gap={8}>
            <Typography.Text strong>{created.name}</Typography.Text>
            {/* Keeps the key out of session recordings. */}
            <Flex gap={8} wrap data-clarity-mask="true" data-sentry-mask="">
              <Input
                readOnly
                value={created.key}
                aria-label={t('created.keyLabel', { defaultValue: 'API key' })}
                onFocus={event => event.target.select()}
                style={{ flex: '1 1 240px', minWidth: 0, fontFamily: 'monospace' }}
              />
              <Button
                icon={copyState === 'copied' ? <CheckOutlined /> : <CopyOutlined />}
                onClick={() => void handleCopy()}
              >
                {copyState === 'copied'
                  ? t('copied', { defaultValue: 'Copied' })
                  : t('copy', { defaultValue: 'Copy' })}
              </Button>
            </Flex>
            <div role="status">
              {copyState === 'failed' && (
                <Typography.Text type="danger">
                  {t('errors.copyFailed', {
                    defaultValue: 'Could not copy. Please select the text and copy it yourself.',
                  })}
                </Typography.Text>
              )}
            </div>
          </Flex>
        </Flex>
      </Modal>
    );
  }

  return (
    <Modal
      open
      title={t('create.title', { defaultValue: 'Create API key' })}
      okText={t('create.submit', { defaultValue: 'Create key' })}
      cancelText={t('cancel', { defaultValue: 'Cancel' })}
      onOk={() => form.submit()}
      onCancel={onClose}
      confirmLoading={isSaving}
      // Closing mid-request could create a key that nobody ever sees.
      cancelButtonProps={{ disabled: isSaving }}
      closable={!isSaving}
      maskClosable={!isSaving}
      keyboard={!isSaving}
    >
      <Form<CreateApiKeyFormValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{ access: 'read', expiry: '90' }}
        onFinish={values => void handleSubmit(values)}
      >
        {errorText && (
          <Alert type="error" showIcon message={errorText} style={{ marginBottom: 16 }} />
        )}
        <Form.Item
          name="name"
          label={t('create.name', { defaultValue: 'Name' })}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('create.nameRequired', { defaultValue: 'Enter a name.' }),
            },
          ]}
        >
          <Input
            autoFocus
            maxLength={NAME_MAX_LENGTH}
            placeholder={t('create.namePlaceholder', { defaultValue: 'For example, Zapier' })}
          />
        </Form.Item>
        <Form.Item
          name="access"
          label={t('table.access', { defaultValue: 'Access' })}
          extra={t('create.accessHint', {
            defaultValue: 'The key can only see and change what you can in this team.',
          })}
        >
          <Radio.Group
            options={[
              { value: 'read', label: t('readOnly', { defaultValue: 'Read only' }) },
              { value: 'write', label: t('readWrite', { defaultValue: 'Read and write' }) },
            ]}
          />
        </Form.Item>
        <Form.Item name="expiry" label={t('table.expires', { defaultValue: 'Expires' })}>
          <Select
            options={[
              { value: '30', label: t('create.in30Days', { defaultValue: 'In 30 days' }) },
              { value: '90', label: t('create.in90Days', { defaultValue: 'In 90 days' }) },
              { value: '365', label: t('create.in1Year', { defaultValue: 'In 1 year' }) },
              { value: 'custom', label: t('create.onDate', { defaultValue: 'On a date' }) },
              { value: 'never', label: t('never', { defaultValue: 'Never' }) },
            ]}
          />
        </Form.Item>
        {expiry === 'custom' && (
          <Form.Item
            name="customDate"
            label={t('create.date', { defaultValue: 'Expiry date' })}
            rules={[
              {
                required: true,
                message: t('create.dateRequired', { defaultValue: 'Choose a date.' }),
              },
            ]}
          >
            <DatePicker
              style={{ width: '100%' }}
              disabledDate={date => date.isBefore(dayjs().startOf('day'))}
            />
          </Form.Item>
        )}
        {expiry === 'never' && (
          <Alert
            type="warning"
            showIcon
            message={t('create.neverWarning', {
              defaultValue: 'This key will work until someone revokes it.',
            })}
          />
        )}
      </Form>
    </Modal>
  );
};

export default CreateApiKeyModal;
