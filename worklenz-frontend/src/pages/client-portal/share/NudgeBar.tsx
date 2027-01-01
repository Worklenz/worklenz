import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LinkOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { Button, Flex, Modal, Select, Typography, message } from '@/shared/antd-imports';
import { useGetPortalSettingsQuery } from '@/api/client-portal/portal-access-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import {
  useCreateShareLinkMutation,
  useLazyGetShareLinkRecipientsQuery,
} from '@/api/client-portal/portal-share-api';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import type {
  LastNudge,
  ShareLinkRecipient,
  ShareLinkTargetType,
} from '@/types/client-portal/v2/share';
import { SHARE_NS } from './ClientAccessControl';
import { SendWhatsAppDialog } from './SendWhatsAppDialog';
import { isNudgedToday, isWhatsAppEventEnabled } from './share-helpers';

interface NudgeBarProps {
  clientId: string;
  targetType: ShareLinkTargetType;
  targetId: string;
  itemLabel?: string | null;
  clientName?: string;
  lastNudge?: LastNudge | null;
}

const copyText = async (value: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
};

/**
 * Compact nudge strip for items waiting on the client (Inbox detail, Approval detail, Change request detail).
 * Hides "Send on WhatsApp" when `client_whatsapp_events` disables the matching event; "Copy link" stays.
 * An account owner has no "Copy link": the link signs whoever opens it in as the client.
 */
export const NudgeBar = ({
  clientId,
  targetType,
  targetId,
  itemLabel,
  clientName,
  lastNudge,
}: NudgeBarProps) => {
  const { t } = useTranslation(SHARE_NS);
  const { isAdmin } = useAuthStatus();
  const settingsQuery = useGetPortalSettingsQuery();
  const [createShareLink, { isLoading: isCopying }] = useCreateShareLinkMutation();
  const [fetchRecipients, { isFetching: isLoadingRecipients }] =
    useLazyGetShareLinkRecipientsQuery();

  const [whatsAppOpen, setWhatsAppOpen] = useState(false);
  const [pickerRecipients, setPickerRecipients] = useState<ShareLinkRecipient[] | null>(null);
  const [selectedContactId, setSelectedContactId] = useState<string | undefined>();

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    requestSeqRef.current += 1;
    setWhatsAppOpen(false);
    setPickerRecipients(null);
    setSelectedContactId(undefined);
  }, [clientId, targetType, targetId]);

  const showWhatsApp = isWhatsAppEventEnabled(
    settingsQuery.data?.body?.settings?.client_whatsapp_events,
    targetType
  );
  const nudgedToday = isNudgedToday(lastNudge);

  const issueCopyLink = async (contactId: string, existingRequestId?: number) => {
    const requestId = existingRequestId ?? ++requestSeqRef.current;
    const isStale = () => !mountedRef.current || requestSeqRef.current !== requestId;
    try {
      const response = (
        await createShareLink({
          contact_id: contactId,
          target_type: targetType,
          target_id: targetId,
          channel: 'copy',
          include_link: true,
        }).unwrap()
      ).body;

      if (isStale()) return;

      if (!response?.url) {
        message.error(t('share.linkFailed', { defaultValue: 'Could not create a sign-in link.' }));
        return;
      }

      const ok = await copyText(response.url);
      if (isStale()) return;
      if (ok) {
        message.success(
          response.sign_in_required
            ? t('share.linkCopiedSignInRequired', {
                defaultValue:
                  'Link copied. This person has not signed in yet, so their first sign-in needs an email code.',
              })
            : t('share.linkCopied', { defaultValue: 'Sign-in link copied.' })
        );
      } else {
        message.info(response.url);
      }
      setPickerRecipients(null);
    } catch (error) {
      if (isStale()) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('share.linkFailed', { defaultValue: 'Could not create a sign-in link.' })
        )
      );
    }
  };

  const handleCopyClick = async () => {
    const requestId = ++requestSeqRef.current;
    const isStale = () => !mountedRef.current || requestSeqRef.current !== requestId;
    try {
      const result = (
        await fetchRecipients({
          client_id: clientId,
          target_type: targetType,
          target_id: targetId,
        }).unwrap()
      ).body;
      if (isStale()) return;
      const list = result?.recipients ?? [];
      if (list.length === 0) {
        message.info(
          t('whatsapp.noRecipients', { defaultValue: 'No contacts can open this item yet.' })
        );
        return;
      }
      if (list.length === 1) {
        await issueCopyLink(list[0].contact_id, requestId);
        return;
      }
      setSelectedContactId(list[0].contact_id);
      setPickerRecipients(list);
    } catch (error) {
      if (isStale()) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('whatsapp.recipientsError', {
            defaultValue: 'Could not load recipients for this item.',
          })
        )
      );
    }
  };

  return (
    <>
      <Flex align="center" gap={8} wrap="wrap">
        {nudgedToday && lastNudge && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('nudge.nudgedTodayBy', {
              name: lastNudge.by_name,
              defaultValue: 'Nudged today by {{name}}',
            })}
          </Typography.Text>
        )}
        {showWhatsApp && (
          <Button
            size="small"
            icon={<WhatsAppOutlined />}
            onClick={() => setWhatsAppOpen(true)}
          >
            {t('nudge.sendWhatsApp', { defaultValue: 'Send on WhatsApp' })}
          </Button>
        )}
        {isAdmin && (
          <Button
            size="small"
            icon={<LinkOutlined />}
            loading={isCopying || isLoadingRecipients}
            onClick={() => void handleCopyClick()}
          >
            {t('share.copyLink', { defaultValue: 'Copy link' })}
          </Button>
        )}
      </Flex>

      {whatsAppOpen && (
        <SendWhatsAppDialog
          open
          onClose={() => setWhatsAppOpen(false)}
          clientId={clientId}
          targetType={targetType}
          targetId={targetId}
          itemLabel={itemLabel}
          clientName={clientName}
        />
      )}

      <Modal
        open={pickerRecipients !== null}
        title={t('nudge.pickRecipientTitle', { defaultValue: 'Copy link for' })}
        okText={t('share.copyLink', { defaultValue: 'Copy link' })}
        cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
        confirmLoading={isCopying}
        onCancel={() => {
          requestSeqRef.current += 1;
          setPickerRecipients(null);
        }}
        onOk={() => selectedContactId && void issueCopyLink(selectedContactId)}
        destroyOnHidden
      >
        <Select<string>
          style={{ width: '100%' }}
          value={selectedContactId}
          onChange={setSelectedContactId}
          aria-label={t('whatsapp.toLabel', { defaultValue: 'To' })}
          options={(pickerRecipients ?? []).map(item => ({
            value: item.contact_id,
            label: `${item.name} (${item.email})`,
          }))}
        />
      </Modal>
    </>
  );
};
