import React from 'react';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { Button, CrownOutlined, Flex, Modal, Typography, theme } from '@/shared/antd-imports';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';

interface Day13TrialModalProps {
  open: boolean;
  onClose: () => void;
  trialEndDate?: string | null;
}

export const Day13TrialModal: React.FC<Day13TrialModalProps> = ({
  open,
  onClose,
  trialEndDate,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();

  const formattedEndDate = trialEndDate
    ? dayjs(trialEndDate).format('MMM D, YYYY')
    : undefined;

  const handleKeepBusiness = () => {
    onClose();
    void openUpgradeForCurrentUser('trial_day13_modal');
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      centered
      width={440}
      zIndex={1050}
      maskClosable={false}
    >
      <Flex
        vertical
        align="center"
        gap={16}
        style={{ textAlign: 'center', paddingTop: token.paddingXS }}
      >
        <Flex
          align="center"
          justify="center"
          style={{
            width: 48,
            height: 48,
            borderRadius: '50%',
            background: token.colorWarningBg,
            border: `1px solid ${token.colorWarningBorder}`,
          }}
        >
          <CrownOutlined style={{ fontSize: 22, color: token.colorWarning }} />
        </Flex>

        <div>
          <Typography.Title level={4} style={{ marginBottom: 4 }}>
            {t('day13Modal.title', { defaultValue: 'Your Business trial ends tomorrow' })}
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {formattedEndDate
              ? t('day13Modal.subtitleWithDate', {
                  date: formattedEndDate,
                  defaultValue:
                    'Your Business trial ends on {{date}}. Keep Business to retain your workflows, client portal, and finance tools without interruption.',
                })
              : t('day13Modal.subtitle', {
                  defaultValue:
                    'Keep Business to retain your workflows, client portal, and finance tools without interruption.',
                })}
          </Typography.Paragraph>
        </div>

        <Flex vertical gap={8} style={{ width: '100%' }}>
          <Button type="primary" size="large" block onClick={handleKeepBusiness}>
            {t('day13Modal.keepBusiness', { defaultValue: 'Keep Business' })}
          </Button>
          <Button size="large" block onClick={onClose}>
            {t('day13Modal.maybeLater', { defaultValue: 'Maybe later' })}
          </Button>
        </Flex>
      </Flex>
    </Modal>
  );
};
