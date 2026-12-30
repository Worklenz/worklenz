import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Typography, message, theme } from '@/shared/antd-imports';
import { CopyOutlined } from '@ant-design/icons';

interface InvitationLinkModalProps {
  open: boolean;
  /** The sign-in link: shown when the email could not be delivered, or when staff asked to create one. */
  link: string;
  email: string;
  /**
   * `created`: staff asked for a link to share. `emailFailed`: the invitation email did not go out.
   * `shared`: a one-time link that could not be copied automatically.
   */
  reason?: 'created' | 'emailFailed' | 'shared';
  /** For `shared`: this person has never signed in, so their first sign-in needs an email code. */
  isFirstSignIn?: boolean;
  onClose: () => void;
}

export const InvitationLinkModal = ({
  open,
  link,
  email,
  reason = 'emailFailed',
  isFirstSignIn = false,
  onClose,
}: InvitationLinkModalProps) => {
  const { t } = useTranslation('client-portal-v2');
  const { token } = theme.useToken();

  const getDescription = () => {
    if (reason === 'created') {
      return t('signInLinkDescription', {
        email,
        defaultValue:
          'Opening this link emails a 6-digit code to {{email}}, and entering it signs them in. There is no password. The link works for 7 days and replaces any earlier link.',
      });
    }
    if (reason === 'shared') {
      return isFirstSignIn
        ? t('sharedLinkFirstSignInDescription', {
            email,
            defaultValue:
              'The link could not be copied automatically. Copy it and send it to {{email}} only. It works once, within 24 hours. This person has not signed in yet, so their first sign-in needs an email code.',
          })
        : t('sharedLinkDescription', {
            email,
            defaultValue:
              'The link could not be copied automatically. Copy it and send it to {{email}} only. It works once, within 24 hours, and signs them in.',
          });
    }
    return t('invitationLinkDescription', {
      email,
      defaultValue:
        'The email to {{email}} could not be sent. Share this link with them instead. Opening it emails them a 6-digit code. It expires after 7 days.',
    });
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      message.success(t('invitationLinkCopied', { defaultValue: 'Sign-in link copied.' }));
    } catch {
      message.error(t('invitationLinkCopyFailed', { defaultValue: 'Could not copy the link.' }));
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={
        reason === 'created'
          ? t('signInLinkTitle', { defaultValue: 'Sign-in link' })
          : t('invitationLinkTitle', { defaultValue: 'Share the sign-in link' })
      }
      width={560}
      destroyOnHidden
      footer={[
        <Button key="close" onClick={onClose}>
          {t('close', { defaultValue: 'Close' })}
        </Button>,
        <Button key="copy" type="primary" icon={<CopyOutlined />} onClick={copyLink}>
          {t('invitationLinkCopy', { defaultValue: 'Copy link' })}
        </Button>,
      ]}
    >
      <Typography.Paragraph type="secondary">
        {getDescription()}
      </Typography.Paragraph>
      <div
        style={{
          padding: 12,
          wordBreak: 'break-all',
          borderRadius: token.borderRadius,
          background: token.colorFillQuaternary,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text>{link}</Typography.Text>
      </div>
    </Modal>
  );
};
