import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Modal, Typography, theme } from '@/shared/antd-imports';
import { CrownOutlined } from '@/shared/antd-imports';
import { PlanTrialApiService } from '@/api/admin-center/plan-trial.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';
import { MixpanelBillingEvents } from '@/types/mixpanel-events.types';

interface TrialEndModalProps {
  open: boolean;
  planName?: string;
  onClose: () => void;
  onRestore?: () => void;
}

export const TrialEndModal: React.FC<TrialEndModalProps> = ({
  open,
  planName = 'Free',
  onClose,
  onRestore,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();
  const hasMarkedSeenRef = useRef(false);

  useEffect(() => {
    if (open && !hasMarkedSeenRef.current) {
      hasMarkedSeenRef.current = true;
      trackMixpanelEvent(MixpanelBillingEvents.TRIAL_END_SCREEN_VIEWED, {
        plan_name: planName,
      });
      void PlanTrialApiService.markTrialEndScreenSeen().catch(() => {
        // Non-fatal: avoid blocking modal interactions if tracking fails
      });
    }
    if (!open) {
      hasMarkedSeenRef.current = false;
    }
  }, [open, planName, trackMixpanelEvent]);

  const handleRestore = () => {
    trackMixpanelEvent(MixpanelBillingEvents.TRIAL_END_RESTORE_CLICKED, {
      plan_name: planName,
    });
    onRestore?.();
    onClose();
    void openUpgradeForCurrentUser('trial_end');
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
      <Flex vertical align="center" gap={16} style={{ textAlign: 'center', paddingTop: token.paddingXS }}>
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
            {t('trialEnd.title', { defaultValue: 'Your Business trial ended' })}
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {t('trialEnd.subtitle', {
              defaultValue: 'Upgrade to restore Business features or continue on your current plan.',
            })}
          </Typography.Paragraph>
        </div>

        <Flex vertical gap={8} style={{ width: '100%' }}>
          <Button type="primary" size="large" block onClick={handleRestore}>
            {t('trialEnd.restoreBusiness', { defaultValue: 'Restore Business' })}
          </Button>
          <Button size="large" block onClick={onClose}>
            {t('trialEnd.continueOnPlan', {
              defaultValue: 'Continue on {{plan}}',
              plan: planName,
            })}
          </Button>
        </Flex>
      </Flex>
    </Modal>
  );
};
