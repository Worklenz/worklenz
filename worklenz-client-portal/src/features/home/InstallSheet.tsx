import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Drawer, Flex, Modal, Typography, theme } from '@/shared/antd-imports';
import { useResponsive } from '@/hooks/useResponsive';
import type { InstallPromptController } from './useInstallPrompt';

interface InstallSheetProps {
  installPrompt: InstallPromptController;
  workspaceName: string;
  logoUrl?: string | null;
}

/**
 * Sheet/modal guiding the user to add the client portal to their home screen.
 * Shows the native install button on Chromium when available, 3 steps on iPhone Safari,
 * and browser menu instructions otherwise. Never rendered in standalone mode.
 */
export const InstallSheet = ({ installPrompt, workspaceName, logoUrl }: InstallSheetProps) => {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const [isPrompting, setIsPrompting] = useState(false);

  if (installPrompt.isStandalone) return null;

  const title = t('home.install.sheetTitle', {
    workspace: workspaceName,
    defaultValue: 'Add {{workspace}} to your home screen',
  });

  const handleInstall = async () => {
    setIsPrompting(true);
    try {
      await installPrompt.promptInstall();
    } finally {
      setIsPrompting(false);
    }
  };

  const renderSteps = (steps: string[]) => (
    <ol
      style={{
        margin: 0,
        paddingInlineStart: 20,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        color: token.colorText,
        fontSize: 14,
        lineHeight: 1.5,
      }}
    >
      {steps.map((step, index) => (
        <li key={index} style={{ paddingInlineStart: 4 }}>
          {step}
        </li>
      ))}
    </ol>
  );

  const body = (
    <Flex
      vertical
      gap={16}
      style={{ paddingBottom: isMobile ? 'env(safe-area-inset-bottom, 0px)' : 0 }}
    >
      <Flex align="center" gap={12}>
        <img
          src={logoUrl || '/icon-192.png'}
          alt=""
          aria-hidden
          width={44}
          height={44}
          style={{
            borderRadius: 10,
            objectFit: 'contain',
            flexShrink: 0,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: '#fff',
          }}
        />
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Typography.Text strong style={{ fontSize: 15 }}>
            {workspaceName}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('home.install.bannerBody', {
              defaultValue: 'Open it like an app, straight from your home screen.',
            })}
          </Typography.Text>
        </Flex>
      </Flex>

      {installPrompt.platform === 'chromium' && installPrompt.canPrompt ? (
        <Button
          type="primary"
          size="large"
          block
          loading={isPrompting}
          onClick={() => void handleInstall()}
          style={{ minHeight: 44 }}
        >
          {t('home.install.installButton', { defaultValue: 'Install app' })}
        </Button>
      ) : installPrompt.platform === 'ios-safari' ? (
        <Flex vertical gap={10}>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('home.install.iosIntro', { defaultValue: 'On iPhone Safari:' })}
          </Typography.Text>
          {renderSteps([
            t('home.install.iosStep1', { defaultValue: 'Tap the Share button.' }),
            t('home.install.iosStep2', { defaultValue: 'Choose Add to Home Screen.' }),
            t('home.install.iosStep3', { defaultValue: 'Tap Add.' }),
          ])}
        </Flex>
      ) : (
        <Flex vertical gap={10}>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('home.install.otherIntro', { defaultValue: 'From your browser menu:' })}
          </Typography.Text>
          {renderSteps([
            t('home.install.otherStep1', { defaultValue: 'Open your browser menu.' }),
            t('home.install.otherStep2', { defaultValue: 'Choose Install app or Add to Home screen.' }),
            t('home.install.otherStep3', { defaultValue: 'Confirm to add the shortcut.' }),
          ])}
        </Flex>
      )}

      {!isMobile && (
        <Button block onClick={installPrompt.closeSheet} style={{ minHeight: 44 }}>
          {t('common.close', { defaultValue: 'Close' })}
        </Button>
      )}
    </Flex>
  );

  if (isMobile) {
    return (
      <Drawer
        rootClassName="portal-bottom-sheet"
        placement="bottom"
        height="auto"
        open={installPrompt.isSheetOpen}
        onClose={installPrompt.closeSheet}
        title={title}
        styles={{
          body: { padding: 16 },
          footer: { padding: '12px 16px', paddingBottom: 'calc(12px + env(safe-area-inset-bottom, 0px))' },
        }}
        footer={
          <Button block onClick={installPrompt.closeSheet} style={{ minHeight: 44 }}>
            {t('common.close', { defaultValue: 'Close' })}
          </Button>
        }
      >
        {body}
      </Drawer>
    );
  }

  return (
    <Modal
      open={installPrompt.isSheetOpen}
      onCancel={installPrompt.closeSheet}
      footer={null}
      centered
      width={420}
      title={title}
    >
      {body}
    </Modal>
  );
};
