import { useTranslation } from 'react-i18next';
import { Button, CloseOutlined, Flex, Typography, theme } from '@/shared/antd-imports';
import type { InstallPromptController } from './useInstallPrompt';

interface InstallBannerProps {
  installPrompt: InstallPromptController;
}

/** Dismissible banner on the phone home page inviting the user to add the portal to their home screen. */
export const InstallBanner = ({ installPrompt }: InstallBannerProps) => {
  const { t } = useTranslation();
  const { token } = theme.useToken();

  if (!installPrompt.shouldShowBanner) return null;

  return (
    <section
      aria-label={t('home.install.title', { defaultValue: 'Add to your home screen' })}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '12px 14px',
        marginBottom: 16,
        borderRadius: token.borderRadiusLG,
        background: token.colorPrimaryBg,
        border: `1px solid ${token.colorPrimaryBorder}`,
      }}
    >
      <img
        src="/icon-192.png"
        alt=""
        aria-hidden
        width={36}
        height={36}
        style={{ borderRadius: 8, flexShrink: 0, background: '#fff' }}
      />
      <Flex vertical gap={2} style={{ flex: 1, minWidth: 0 }}>
        <Typography.Text strong style={{ fontSize: 13, lineHeight: 1.3 }}>
          {t('home.install.title', { defaultValue: 'Add to your home screen' })}
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.35 }}>
          {t('home.install.bannerBody', {
            defaultValue: 'Open it like an app, straight from your home screen.',
          })}
        </Typography.Text>
      </Flex>
      <Flex align="center" gap={4} style={{ flexShrink: 0 }}>
        <Button type="primary" size="small" onClick={installPrompt.openSheet} style={{ minHeight: 36 }}>
          {t('home.install.addButton', { defaultValue: 'Add' })}
        </Button>
        <Button
          type="text"
          size="small"
          icon={<CloseOutlined />}
          onClick={installPrompt.dismissBanner}
          aria-label={t('home.install.dismiss', { defaultValue: 'Dismiss install banner' })}
          style={{ minWidth: 36, minHeight: 36, color: token.colorTextSecondary }}
        />
      </Flex>
    </section>
  );
};
