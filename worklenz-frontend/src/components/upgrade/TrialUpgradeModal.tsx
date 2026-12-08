import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  CheckCircleOutlined,
  Col,
  CrownOutlined,
  Flex,
  Modal,
  Row,
  Tag,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import { PlanTrialApiService } from '@/api/admin-center/plan-trial.api.service';
import { useAuthService } from '@/hooks/useAuth';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';
import { isAppSumoUser, isOnBusinessTrial } from '@/utils/subscription-utils';

export type TrialUpgradeAudience =
  | 'trial_eligible'
  | 'ltd_with_trial'
  | 'ltd_without_trial'
  | 'trial_used';

export interface TrialUpgradeModalProps {
  open: boolean;
  onClose: () => void;
  source?: string;
  audienceOverride?: TrialUpgradeAudience;
  trialEligible?: boolean;
  isLtdUser?: boolean;
  hasUsedTrial?: boolean;
  onStartTrial?: () => Promise<void> | void;
  onViewPlans?: () => void;
  isStartingTrial?: boolean;
}

const BUSINESS_FEATURES = [
  { key: 'utilization', defaultValue: 'Resource & team utilization' },
  { key: 'margins', defaultValue: 'Project budgets & margins' },
  { key: 'clientPortal', defaultValue: 'Client portal & invoicing' },
  { key: 'customFields', defaultValue: 'Custom fields & templates' },
  { key: 'billableTime', defaultValue: 'Billable hours & rate cards' },
  { key: 'permissions', defaultValue: 'Advanced roles & permissions' },
];

export const TrialUpgradeModal: React.FC<TrialUpgradeModalProps> = ({
  open,
  onClose,
  source = 'trial_upgrade_modal',
  audienceOverride,
  trialEligible,
  isLtdUser,
  hasUsedTrial,
  onStartTrial,
  onViewPlans,
  isStartingTrial = false,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const authService = useAuthService();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();
  const [internalLoading, setInternalLoading] = useState(false);

  const currentSession = authService.getCurrentSession();

  const audience = useMemo<TrialUpgradeAudience>(() => {
    if (audienceOverride) return audienceOverride;

    const ltd = isLtdUser ?? isAppSumoUser(currentSession);
    const eligible =
      trialEligible ?? (!hasUsedTrial && !isOnBusinessTrial(currentSession));

    if (ltd && eligible) return 'ltd_with_trial';
    if (ltd && !eligible) return 'ltd_without_trial';
    if (!ltd && eligible) return 'trial_eligible';
    return 'trial_used';
  }, [audienceOverride, currentSession, hasUsedTrial, isLtdUser, trialEligible]);

  const loading = isStartingTrial || internalLoading;

  const handleStartTrial = async () => {
    if (onStartTrial) {
      await onStartTrial();
      return;
    }

    setInternalLoading(true);
    try {
      const response = await PlanTrialApiService.startBusinessTrial();
      if (response.done) {
        message.success(
          t('trialUpgradeModal.trialStarted', {
            defaultValue: 'Your 14-day Business trial has started.',
          })
        );
        onClose();
      } else {
        message.error(
          response.message ||
            t('trialUpgradeModal.trialStartFailed', {
              defaultValue: 'Unable to start Business trial.',
            })
        );
      }
    } catch {
      message.error(
        t('trialUpgradeModal.trialStartFailed', {
          defaultValue: 'Unable to start Business trial.',
        })
      );
    } finally {
      setInternalLoading(false);
    }
  };

  const handleOpenPlans = () => {
    onClose();
    if (onViewPlans) {
      onViewPlans();
      return;
    }
    void openUpgradeForCurrentUser(source);
  };

  const getCtaConfig = (): {
    primaryLabel: string;
    onPrimary: () => void;
    secondaryLabel: string;
    onSecondary: () => void;
    badgeText?: string;
  } => {
    switch (audience) {
      case 'trial_eligible':
        return {
          primaryLabel: t('trialUpgradeModal.startFreeTrial', {
            defaultValue: 'Start 14-day free trial',
          }),
          onPrimary: () => void handleStartTrial(),
          secondaryLabel: t('trialUpgradeModal.comparePlans', {
            defaultValue: 'Compare plans',
          }),
          onSecondary: handleOpenPlans,
        };
      case 'ltd_with_trial':
        return {
          badgeText: t('trialUpgradeModal.ltdMemberOffer', {
            defaultValue: 'Life Time Deal member offer',
          }),
          primaryLabel: t('trialUpgradeModal.startLtdTrial', {
            defaultValue: 'Try Business free for 14 days',
          }),
          onPrimary: () => void handleStartTrial(),
          secondaryLabel: t('trialUpgradeModal.seeLtdUpgrade', {
            defaultValue: 'See Life Time Deal upgrade',
          }),
          onSecondary: handleOpenPlans,
        };
      case 'ltd_without_trial':
        return {
          badgeText: t('trialUpgradeModal.ltdMemberOffer', {
            defaultValue: 'Life Time Deal member offer',
          }),
          primaryLabel: t('trialUpgradeModal.upgradeLtdPrimary', {
            defaultValue: 'Upgrade Life Time Deal to Business',
          }),
          onPrimary: handleOpenPlans,
          secondaryLabel: t('trialUpgradeModal.maybeLater', {
            defaultValue: 'Maybe later',
          }),
          onSecondary: onClose,
        };
      case 'trial_used':
      default:
        return {
          primaryLabel: t('trialUpgradeModal.upgradeToBusiness', {
            defaultValue: 'Upgrade to Business',
          }),
          onPrimary: handleOpenPlans,
          secondaryLabel: t('trialUpgradeModal.maybeLater', {
            defaultValue: 'Maybe later',
          }),
          onSecondary: onClose,
        };
    }
  };

  const cta = getCtaConfig();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      centered
      width={800}
      zIndex={1050}
      maskClosable={false}
    >
      <Row gutter={[24, 24]} align="middle" style={{ paddingTop: token.paddingXS }}>
        <Col xs={24} md={10}>
          <Flex
            vertical
            justify="space-between"
            gap={16}
            style={{
              padding: token.paddingLG,
              borderRadius: token.borderRadiusLG,
              background: token.colorPrimaryBg,
              border: `1px solid ${token.colorPrimaryBorder}`,
              minHeight: 240,
            }}
          >
            <Flex align="center" justify="space-between">
              <Tag color="blue" style={{ margin: 0 }}>
                {t('trialUpgradeModal.businessBadge', { defaultValue: 'Business' })}
              </Tag>
              <CrownOutlined style={{ fontSize: 20, color: token.colorPrimary }} />
            </Flex>

            <Flex vertical gap={8}>
              <div
                style={{
                  padding: token.paddingSM,
                  borderRadius: token.borderRadius,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                  {t('trialUpgradeModal.previewUtilization', {
                    defaultValue: 'Team utilization',
                  })}
                </Typography.Text>
                <Typography.Text strong style={{ color: token.colorText }}>
                  84% · 12h billable
                </Typography.Text>
              </div>
              <div
                style={{
                  padding: token.paddingSM,
                  borderRadius: token.borderRadius,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                  {t('trialUpgradeModal.previewMargin', {
                    defaultValue: 'Project margin',
                  })}
                </Typography.Text>
                <Typography.Text strong style={{ color: token.colorSuccess }}>
                  +36% on track
                </Typography.Text>
              </div>
            </Flex>
          </Flex>
        </Col>

        <Col xs={24} md={14}>
          <Flex vertical gap={16}>
            <div>
              {cta.badgeText && (
                <Tag color="gold" style={{ marginBottom: 8 }}>
                  {cta.badgeText}
                </Tag>
              )}
              <Typography.Title level={4} style={{ marginBottom: 4 }}>
                {t('trialUpgradeModal.title', {
                  defaultValue: 'Unlock the full Worklenz Business suite',
                })}
              </Typography.Title>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                {t('trialUpgradeModal.subtitle', {
                  defaultValue:
                    'Manage client portals, track project profitability, and balance team workload in one place.',
                })}
              </Typography.Paragraph>
            </div>

            <Row gutter={[12, 8]}>
              {BUSINESS_FEATURES.map(feature => (
                <Col xs={24} sm={12} key={feature.key}>
                  <Flex align="center" gap={8}>
                    <CheckCircleOutlined style={{ color: token.colorSuccess, flexShrink: 0 }} />
                    <Typography.Text style={{ fontSize: 13 }}>
                      {t(`trialUpgradeModal.features.${feature.key}`, {
                        defaultValue: feature.defaultValue,
                      })}
                    </Typography.Text>
                  </Flex>
                </Col>
              ))}
            </Row>

            <Flex gap={8} wrap="wrap" style={{ marginTop: 4 }}>
              <Button type="primary" size="large" loading={loading} onClick={cta.onPrimary}>
                {cta.primaryLabel}
              </Button>
              <Button size="large" onClick={cta.onSecondary} disabled={loading}>
                {cta.secondaryLabel}
              </Button>
            </Flex>
          </Flex>
        </Col>
      </Row>
    </Modal>
  );
};
