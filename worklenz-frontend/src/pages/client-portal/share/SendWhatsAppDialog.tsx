import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CopyOutlined,
  LinkOutlined,
  PhoneOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Flex,
  Input,
  Modal,
  Select,
  Switch,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import {
  useGetPortalSettingsQuery,
  useUpdatePortalClientUserMutation,
} from '@/api/client-portal/portal-access-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import {
  useCreateShareLinkMutation,
  useGetShareLinkRecipientsQuery,
} from '@/api/client-portal/portal-share-api';
import { PortalLoader } from '@/components/client-portal/v2';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import type {
  ShareLinkRecipient,
  ShareLinkTargetType,
} from '@/types/client-portal/v2/share';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { SHARE_NS } from './ClientAccessControl';
import {
  buildWhatsAppUrl,
  defaultTemplateForTarget,
  getFirstName,
  insertLinkIntoMessage,
  normalizePhoneDigits,
  renderMessageTemplate,
  resolveMessageTemplate,
  type TemplateChoice,
} from './share-helpers';

interface SendWhatsAppDialogProps {
  open: boolean;
  onClose: () => void;
  clientId: string;
  targetType?: ShareLinkTargetType | null;
  targetId?: string | null;
  /** Preselect a specific contact when opened from a person's row in ShareClientDialog. */
  initialContactId?: string;
  /** Prefer the `invite` template when opened for sharing access. */
  preferInviteTemplate?: boolean;
  /** Optional fallback item label while recipients load. */
  itemLabel?: string | null;
  /** Optional fallback client name while recipients load. */
  clientName?: string;
  onOpenShare?: () => void;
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
 * Manual WhatsApp hand-off dialog: prepares a message from workspace templates, creates a
 * single-use sign-in link only on click, and opens `wa.me` safely with popup-blocker fallback.
 * An account owner sends the message without a link, because the link signs whoever opens it in as the client.
 */
export const SendWhatsAppDialog = ({
  open,
  onClose,
  clientId,
  targetType = null,
  targetId = null,
  initialContactId,
  preferInviteTemplate = false,
  itemLabel: fallbackItemLabel,
  clientName: fallbackClientName,
  onOpenShare,
}: SendWhatsAppDialogProps) => {
  const { t } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  const { isAdmin: canShareLink } = useAuthStatus();

  const recipientsQuery = useGetShareLinkRecipientsQuery(
    {
      client_id: clientId,
      ...(targetType ? { target_type: targetType } : {}),
      ...(targetId ? { target_id: targetId } : {}),
    },
    { skip: !open || !clientId }
  );
  const settingsQuery = useGetPortalSettingsQuery(undefined, { skip: !open });
  const [createShareLink, { isLoading: isCreatingLink }] = useCreateShareLinkMutation();
  const [updateClientUser, { isLoading: isSavingPhone }] = useUpdatePortalClientUserMutation();

  const payload = recipientsQuery.currentData?.body;
  const recipients = useMemo(() => payload?.recipients ?? [], [payload]);
  const clientName = decodeHtmlEntities(payload?.client_name ?? fallbackClientName ?? '');
  const itemLabel = payload?.item_label ?? fallbackItemLabel ?? '';
  const workspaceName = payload?.workspace_name ?? '';
  const senderName = payload?.sender_name ?? '';
  const messageTemplates = settingsQuery.data?.body?.settings?.message_templates;

  const linkMarker = t('whatsapp.linkMarker', { defaultValue: '[sign-in link]' });

  const [selectedContactId, setSelectedContactId] = useState<string | undefined>(initialContactId);
  const [templateChoice, setTemplateChoice] = useState<TemplateChoice>(() =>
    defaultTemplateForTarget(targetType, preferInviteTemplate)
  );
  const [isLinkWanted, setIsLinkWanted] = useState(true);
  const includeLink = canShareLink && isLinkWanted;
  const [draftMessage, setDraftMessage] = useState('');
  const [hasEditedMessage, setHasEditedMessage] = useState(false);

  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [savedPhones, setSavedPhones] = useState<Record<string, string>>({});

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmittingLink, setIsSubmittingLink] = useState(false);
  const [lastResult, setLastResult] = useState<{
    waUrl: string;
    finalMessage: string;
    linkUrl: string | null;
    signInRequired: boolean;
  } | null>(null);

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  // Reset transient state each time dialog opens or its context changes (must run before recipient selection).
  useEffect(() => {
    requestSeqRef.current += 1;
    setIsSubmittingLink(false);
    if (!open) return;
    setTemplateChoice(defaultTemplateForTarget(targetType, preferInviteTemplate));
    setIsLinkWanted(true);
    setHasEditedMessage(false);
    setErrorMessage(null);
    setLastResult(null);
    setEditingPhone(false);
    setPhoneInput('');
    setSelectedContactId(initialContactId);
  }, [open, clientId, targetType, targetId, preferInviteTemplate, initialContactId]);

  const recipient: ShareLinkRecipient | undefined =
    (selectedContactId
      ? recipients.find(item => item.contact_id === selectedContactId)
      : undefined) ??
    (initialContactId
      ? recipients.find(item => item.contact_id === initialContactId)
      : undefined) ??
    recipients[0];
  const effectivePhone = recipient
    ? savedPhones[recipient.contact_id] ?? recipient.phone ?? ''
    : '';

  const buildRenderedDraft = (
    choice: TemplateChoice,
    targetRecipient: ShareLinkRecipient | undefined,
    withLink: boolean
  ): string => {
    if (!targetRecipient) return '';
    const raw = resolveMessageTemplate(messageTemplates, choice, targetRecipient.language);
    if (!raw) return '';
    return renderMessageTemplate(raw, {
      first_name: getFirstName(targetRecipient.name),
      item: itemLabel,
      workspace: workspaceName,
      your_name: senderName,
      link: withLink ? linkMarker : '',
    }).replace(/[ \t]+\n/g, '\n');
  };

  // Re-render when recipient, template, includeLink or settings load — unless user edited text.
  useEffect(() => {
    if (!open || !recipient || hasEditedMessage) return;
    setDraftMessage(buildRenderedDraft(templateChoice, recipient, includeLink));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recipient?.contact_id, recipient?.language, templateChoice, includeLink, messageTemplates, itemLabel, workspaceName, senderName, linkMarker, hasEditedMessage]);

  const handleRecipientChange = (contactId: string) => {
    requestSeqRef.current += 1;
    setSelectedContactId(contactId);
    setEditingPhone(false);
    setPhoneInput('');
    setErrorMessage(null);
    setLastResult(null);
    setHasEditedMessage(false);
  };

  const handleTemplateChange = (next: TemplateChoice) => {
    setTemplateChoice(next);
    setHasEditedMessage(false);
    setLastResult(null);
    if (recipient) {
      setDraftMessage(buildRenderedDraft(next, recipient, includeLink));
    }
  };

  const handleIncludeLinkChange = (checked: boolean) => {
    setIsLinkWanted(checked);
    setLastResult(null);
    if (!hasEditedMessage && recipient) {
      setDraftMessage(buildRenderedDraft(templateChoice, recipient, checked));
    }
  };

  const handleSavePhone = async () => {
    if (!recipient) return;
    const targetContactId = recipient.contact_id;
    const trimmed = phoneInput.trim();
    if (!normalizePhoneDigits(trimmed)) {
      message.warning(
        t('whatsapp.phoneInvalid', { defaultValue: 'Enter a phone number with digits.' })
      );
      return;
    }
    try {
      await updateClientUser({
        userId: targetContactId,
        body: { phone: trimmed },
      }).unwrap();
      if (!mountedRef.current) return;
      setSavedPhones(prev => ({ ...prev, [targetContactId]: trimmed }));
      setEditingPhone(false);
      setLastResult(null);
      message.success(
        t('whatsapp.phoneSaved', { defaultValue: 'Phone number saved to this contact.' })
      );
    } catch (error) {
      if (!mountedRef.current) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('whatsapp.phoneSaveFailed', { defaultValue: 'Could not save the phone number.' })
        )
      );
    }
  };

  const handleCopyLink = async () => {
    if (!recipient || isCreatingLink || isSubmittingLink || isSavingPhone) return;
    const requestId = ++requestSeqRef.current;
    const isStale = () => !mountedRef.current || requestSeqRef.current !== requestId;
    setErrorMessage(null);
    setLastResult(null);
    setIsSubmittingLink(true);
    try {
      const response = await createShareLink({
        contact_id: recipient.contact_id,
        target_type: targetType ?? null,
        target_id: targetId ?? null,
        channel: 'copy',
        include_link: true,
      }).unwrap();
      if (isStale()) return;
      const url = response.body?.url;
      if (!url) {
        setErrorMessage(
          t('whatsapp.linkMissing', { defaultValue: 'No link was returned.' })
        );
        return;
      }
      const copied = await copyText(url);
      if (isStale()) return;
      if (copied) {
        message.success(
          response.body?.sign_in_required
            ? t('share.linkCopiedSignInRequired', {
                defaultValue:
                  'Link copied. This person has not signed in yet, so their first sign-in needs an email code.',
              })
            : t('share.linkCopied', { defaultValue: 'Sign-in link copied.' })
        );
      } else {
        message.info(url);
      }
    } catch (error) {
      if (isStale()) return;
      setErrorMessage(
        getPortalErrorMessage(
          error,
          t('share.linkFailed', { defaultValue: 'Could not create a sign-in link.' })
        )
      );
    } finally {
      if (!isStale()) setIsSubmittingLink(false);
    }
  };

  const handleOpenWhatsApp = async () => {
    if (!recipient || isCreatingLink || isSubmittingLink || isSavingPhone) return;
    const requestId = ++requestSeqRef.current;
    const isStale = () => !mountedRef.current || requestSeqRef.current !== requestId;
    const requestDraftMessage = draftMessage;
    const requestIncludeLink = includeLink;
    const requestPhone = effectivePhone;
    setErrorMessage(null);
    setLastResult(null);
    setIsSubmittingLink(true);

    // Open synchronously inside the click handler so popup blockers allow the tab.
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;

    try {
      const response = await createShareLink({
        contact_id: recipient.contact_id,
        target_type: targetType ?? null,
        target_id: targetId ?? null,
        channel: 'whatsapp',
        include_link: requestIncludeLink,
      }).unwrap();

      if (isStale()) {
        if (tab && !tab.closed) tab.close();
        return;
      }

      const linkUrl = response.body?.url ?? null;
      const finalMessage =
        requestIncludeLink && linkUrl
          ? insertLinkIntoMessage(requestDraftMessage, linkUrl, linkMarker)
          : requestDraftMessage.split(linkMarker).join('').trim();

      const waUrl = buildWhatsAppUrl(requestPhone, finalMessage);

      if (tab && !tab.closed) {
        tab.location.href = waUrl;
      }

      setLastResult({
        waUrl,
        finalMessage,
        linkUrl,
        signInRequired: Boolean(response.body?.sign_in_required),
      });
    } catch (error) {
      if (tab && !tab.closed) tab.close();
      if (isStale()) return;
      setErrorMessage(
        getPortalErrorMessage(
          error,
          t('whatsapp.sendFailed', { defaultValue: 'Could not create the WhatsApp link.' })
        )
      );
    } finally {
      if (!isStale()) setIsSubmittingLink(false);
    }
  };

  const handleCopyMessage = async () => {
    if (!lastResult) return;
    const ok = await copyText(lastResult.finalMessage);
    if (ok) {
      message.success(t('whatsapp.messageCopied', { defaultValue: 'Message copied.' }));
    } else {
      message.error(t('whatsapp.copyFailed', { defaultValue: 'Could not copy the message.' }));
    }
  };

  const subtitle = itemLabel
    ? t('whatsapp.subtitleWithItem', {
        item: itemLabel,
        client: clientName,
        defaultValue: 'Nudge about: {{item}} · {{client}}',
      })
    : t('whatsapp.subtitleClient', {
        client: clientName,
        defaultValue: 'Client: {{client}}',
      });

  const isBusy = isCreatingLink || isSubmittingLink;
  const firstName = getFirstName(recipient?.name);

  return (
    <Modal
      open={open}
      width={560}
      destroyOnHidden
      onCancel={isBusy ? undefined : onClose}
      title={
        <div>
          <div>{t('whatsapp.title', { defaultValue: 'Send on WhatsApp' })}</div>
          {clientName && (
            <Typography.Text type="secondary" style={{ fontSize: 12.5, fontWeight: 400 }}>
              {subtitle}
            </Typography.Text>
          )}
        </div>
      }
      footer={
        recipients.length === 0 ? (
          <Button onClick={onClose}>{t('common.close', { defaultValue: 'Close' })}</Button>
        ) : (
          <Flex gap={8} justify={canShareLink ? 'space-between' : 'flex-end'} wrap="wrap">
            {canShareLink && (
              <Button
                icon={<LinkOutlined />}
                disabled={!recipient || isBusy || isSavingPhone}
                onClick={() => void handleCopyLink()}
              >
                {t('share.copyLink', { defaultValue: 'Copy link' })}
              </Button>
            )}
            <Flex gap={8} wrap="wrap">
              <Button disabled={isBusy} onClick={onClose}>
                {t('common.cancel', { defaultValue: 'Cancel' })}
              </Button>
              <Button
                type="primary"
                icon={<WhatsAppOutlined />}
                loading={isBusy}
                disabled={!recipient || isSavingPhone}
                onClick={() => void handleOpenWhatsApp()}
              >
                {t('whatsapp.openButton', { defaultValue: 'Open WhatsApp' })}
              </Button>
            </Flex>
          </Flex>
        )
      }
    >
      {recipientsQuery.isLoading ? (
        <div aria-busy="true" style={{ padding: 24 }}>
          <PortalLoader />
        </div>
      ) : recipientsQuery.isError ? (
        <Alert
          type="error"
          showIcon
          message={t('whatsapp.recipientsError', {
            defaultValue: 'Could not load recipients for this item.',
          })}
          action={
            <Button size="small" onClick={() => recipientsQuery.refetch()}>
              {t('common.retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      ) : recipients.length === 0 ? (
        <Alert
          type="info"
          showIcon
          message={t('whatsapp.noRecipients', {
            defaultValue: 'No contacts can open this item yet.',
          })}
          description={t('whatsapp.noRecipientsHint', {
            defaultValue: 'Share the portal with a client contact first.',
          })}
          action={
            onOpenShare && (
              <Button size="small" type="primary" onClick={onOpenShare}>
                {t('share.openShare', { defaultValue: 'Share with client' })}
              </Button>
            )
          }
        />
      ) : (
        <Flex vertical gap={14} style={{ width: '100%', minWidth: 0 }}>
          {errorMessage && <Alert type="error" showIcon message={errorMessage} />}

          {/* Recipient picker */}
          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
              {t('whatsapp.toLabel', { defaultValue: 'To' })}
            </Typography.Text>
            {recipients.length > 1 ? (
              <Select<string>
                style={{ width: '100%' }}
                value={recipient?.contact_id}
                disabled={isBusy}
                onChange={handleRecipientChange}
                aria-label={t('whatsapp.toLabel', { defaultValue: 'To' })}
                options={recipients.map(item => ({
                  value: item.contact_id,
                  label: `${decodeHtmlEntities(item.name)}${
                    savedPhones[item.contact_id] ?? item.phone
                      ? ` · ${savedPhones[item.contact_id] ?? item.phone}`
                      : ''
                  }`,
                }))}
              />
            ) : (
              <Typography.Text>
                {decodeHtmlEntities(recipient?.name ?? '')}{' '}
                <Typography.Text type="secondary">({recipient?.email})</Typography.Text>
              </Typography.Text>
            )}

            {/* Phone display & inline "Add a number" */}
            {recipient && (
              <div style={{ marginTop: 8 }}>
                {editingPhone ? (
                  <Flex gap={8} wrap="wrap" align="center">
                    <Input
                      type="tel"
                      style={{ flex: '1 1 180px', minWidth: 0 }}
                      value={phoneInput}
                      disabled={isBusy || isSavingPhone}
                      onChange={event => setPhoneInput(event.target.value)}
                      placeholder={t('whatsapp.phonePlaceholder', {
                        defaultValue: 'e.g. +1 555 0100',
                      })}
                      aria-label={t('whatsapp.phoneLabel', { defaultValue: 'Phone number' })}
                      maxLength={40}
                    />
                    <Button
                      size="small"
                      type="primary"
                      disabled={isBusy}
                      loading={isSavingPhone}
                      onClick={() => void handleSavePhone()}
                    >
                      {t('whatsapp.savePhone', { defaultValue: 'Save number' })}
                    </Button>
                    <Button
                      size="small"
                      disabled={isBusy || isSavingPhone}
                      onClick={() => setEditingPhone(false)}
                    >
                      {t('common.cancel', { defaultValue: 'Cancel' })}
                    </Button>
                  </Flex>
                ) : (
                  <Flex align="center" gap={8} wrap="wrap">
                    <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
                      <PhoneOutlined aria-hidden />{' '}
                      {effectivePhone
                        ? effectivePhone
                        : t('whatsapp.noPhone', { defaultValue: 'No phone number on file' })}
                    </Typography.Text>
                    <Button
                      type="link"
                      size="small"
                      disabled={isBusy}
                      style={{ padding: 0, height: 'auto' }}
                      onClick={() => {
                        setPhoneInput(effectivePhone);
                        setEditingPhone(true);
                      }}
                    >
                      {effectivePhone
                        ? t('whatsapp.editNumber', { defaultValue: 'Edit number' })
                        : t('whatsapp.addNumber', { defaultValue: 'Add a number' })}
                    </Button>
                  </Flex>
                )}
              </div>
            )}
          </div>

          {canShareLink && recipient?.sign_in_required && (
            <Alert
              type="warning"
              showIcon
              message={t('share.firstSignInTitle', {
                defaultValue: 'First sign-in needs an email code',
              })}
              description={t('share.firstSignInBody', {
                name: firstName || recipient.email,
                defaultValue:
                  '{{name}} has not signed in yet. Opening this link will ask them for a one-time email code first.',
              })}
            />
          )}

          {/* Template selector */}
          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 4 }}>
              {t('whatsapp.templateLabel', { defaultValue: 'Template' })}
            </Typography.Text>
            <Select<TemplateChoice>
              style={{ width: '100%' }}
              value={templateChoice}
              disabled={isBusy}
              onChange={handleTemplateChange}
              aria-label={t('whatsapp.templateLabel', { defaultValue: 'Template' })}
              options={[
                {
                  value: 'approval',
                  label: t('whatsapp.templateApproval', { defaultValue: 'Approval reminder' }),
                },
                {
                  value: 'invite',
                  label: t('whatsapp.templateInvite', { defaultValue: 'Portal invite' }),
                },
                {
                  value: 'general',
                  label: t('whatsapp.templateGeneral', { defaultValue: 'General message' }),
                },
                {
                  value: 'blank',
                  label: t('whatsapp.templateBlank', { defaultValue: 'Blank message' }),
                },
              ]}
            />
          </div>

          {/* Editable message */}
          <div>
            <Flex justify="space-between" align="center" gap={8} style={{ marginBottom: 4 }}>
              <Typography.Text strong>
                {t('whatsapp.messageLabel', { defaultValue: 'Message' })}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('whatsapp.messageHint', { defaultValue: 'Edit before sending' })}
              </Typography.Text>
            </Flex>
            <Input.TextArea
              rows={4}
              value={draftMessage}
              disabled={isBusy}
              onChange={event => {
                setHasEditedMessage(true);
                setLastResult(null);
                setDraftMessage(event.target.value);
              }}
              aria-label={t('whatsapp.messageLabel', { defaultValue: 'Message' })}
              maxLength={2000}
            />
            {includeLink && (
              <Typography.Text
                type="secondary"
                style={{ display: 'block', fontSize: 11.5, marginTop: 4 }}
              >
                {t('whatsapp.markerNote', {
                  marker: linkMarker,
                  defaultValue:
                    'The sign-in link is created only when you click Open WhatsApp and replaces {{marker}} (or is added at the end).',
                })}
              </Typography.Text>
            )}
          </div>

          {canShareLink && (
            <>
              {/* Include link toggle */}
              <Flex justify="space-between" align="center" gap={12}>
                <div style={{ minWidth: 0 }}>
                  <Typography.Text strong style={{ display: 'block' }}>
                    {t('whatsapp.includeLink', { defaultValue: 'Include a sign-in link' })}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('whatsapp.includeLinkHint', {
                      defaultValue: 'Works once, within 24 hours.',
                    })}
                  </Typography.Text>
                </div>
                <Switch
                  checked={includeLink}
                  disabled={isBusy}
                  onChange={handleIncludeLinkChange}
                  aria-label={t('whatsapp.includeLink', { defaultValue: 'Include a sign-in link' })}
                />
              </Flex>

              {/* Staff security note */}
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 12,
                  color: token.colorTextSecondary,
                }}
              >
                {t('whatsapp.securityNote', {
                  name: firstName || t('whatsapp.thisPerson', { defaultValue: 'this person' }),
                  defaultValue:
                    'Whoever opens the link first is signed in as {{name}}, and that device stays signed in for 30 days. Payments and account changes still need an email code.',
                })}
              </div>
            </>
          )}

          {/* Popup-blocker fallback & copy message shown after generating */}
          {lastResult && (
            <Alert
              type="success"
              showIcon
              message={t('whatsapp.readyTitle', { defaultValue: 'WhatsApp link ready' })}
              description={
                <Flex vertical gap={8}>
                  <span>
                    {t('whatsapp.readyBody', {
                      defaultValue:
                        'If WhatsApp did not open automatically, use the link below or copy the message.',
                    })}
                  </span>
                  <Flex gap={8} wrap="wrap">
                    <Button
                      size="small"
                      type="primary"
                      icon={<WhatsAppOutlined />}
                      href={lastResult.waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('whatsapp.fallbackLink', { defaultValue: 'Open WhatsApp link' })}
                    </Button>
                    <Button
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => void handleCopyMessage()}
                    >
                      {t('whatsapp.copyMessage', { defaultValue: 'Copy message' })}
                    </Button>
                  </Flex>
                </Flex>
              }
            />
          )}
        </Flex>
      )}
    </Modal>
  );
};
