import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Card,
  Col,
  Dropdown,
  Flex,
  LockOutlined,
  MoreOutlined,
  Row,
  Typography,
  theme,
} from '@/shared/antd-imports';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';
import { MixpanelBillingEvents } from '@/types/mixpanel-events.types';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';

const DISMISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DISMISS_KEY = 'worklenz_locked_business_widgets_dismissed_at';

const isWidgetGroupDismissed = (): boolean => {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp)) return false;
    return Date.now() - timestamp < DISMISS_TTL_MS;
  } catch {
    return false;
  }
};

const markWidgetGroupDismissed = (): void => {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    // Ignore localStorage errors
  }
};

interface SampleWidgetConfig {
  key: 'team_utilization' | 'project_margin' | 'client_portal_activity';
  titleDefault: string;
  sampleRows: Array<{ label: string; value: string }>;
}

const SAMPLE_WIDGETS: SampleWidgetConfig[] = [
  {
    key: 'team_utilization',
    titleDefault: 'Team utilization',
    sampleRows: [
      { label: 'Design', value: '82%' },
      { label: 'Engineering', value: '91%' },
      { label: 'Product', value: '74%' },
    ],
  },
  {
    key: 'project_margin',
    titleDefault: 'Project margin',
    sampleRows: [
      { label: 'Website Redesign', value: '+38%' },
      { label: 'Mobile App', value: '+29%' },
      { label: 'Brand Sprint', value: '+44%' },
    ],
  },
  {
    key: 'client_portal_activity',
    titleDefault: 'Client portal activity',
    sampleRows: [
      { label: 'Approvals pending', value: '2' },
      { label: 'Invoices viewed', value: '4' },
      { label: 'Client replies', value: '3' },
    ],
  },
];

export const LockedBusinessWidgets: React.FC = () => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const authService = useAuthService();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();

  const currentSession = authService.getCurrentSession();
  const hasBusiness = hasBusinessFeatureAccess(currentSession);
  const [dismissed, setDismissed] = useState(() => isWidgetGroupDismissed());
  const viewedTrackedRef = useRef(false);

  const shouldRender = !hasBusiness && !dismissed;

  useEffect(() => {
    if (shouldRender && !viewedTrackedRef.current) {
      viewedTrackedRef.current = true;
      trackMixpanelEvent(MixpanelBillingEvents.LOCKED_WIDGET_VIEWED, {
        widgets: SAMPLE_WIDGETS.map(w => w.key),
      });
    }
  }, [shouldRender, trackMixpanelEvent]);

  const handleDismiss30Days = useCallback(() => {
    markWidgetGroupDismissed();
    setDismissed(true);
  }, []);

  const handleUnlockClick = useCallback(
    (widgetKey: SampleWidgetConfig['key']) => {
      trackMixpanelEvent(MixpanelBillingEvents.LOCKED_WIDGET_CTA_CLICKED, {
        widget: widgetKey,
      });
      void openUpgradeForCurrentUser(`locked_widget_${widgetKey}`);
    },
    [openUpgradeForCurrentUser, trackMixpanelEvent]
  );

  if (!shouldRender) {
    return null;
  }

  return (
    <div style={{ marginTop: token.marginMD }}>
      <Row gutter={[16, 16]}>
        {SAMPLE_WIDGETS.map(widget => (
          <Col xs={24} md={8} key={widget.key}>
            <Card
              size="small"
              style={{
                borderRadius: token.borderRadiusLG,
                borderColor: token.colorBorderSecondary,
                background: token.colorBgContainer,
              }}
              title={
                <Typography.Text strong style={{ fontSize: 13 }}>
                  {t(`lockedWidgets.${widget.key}.title`, {
                    defaultValue: widget.titleDefault,
                  })}
                </Typography.Text>
              }
              extra={
                <Dropdown
                  trigger={['click']}
                  menu={{
                    items: [
                      {
                        key: 'dismiss_30d',
                        label: t('lockedWidgets.hideFor30Days', {
                          defaultValue: 'Hide for 30 days',
                        }),
                        onClick: handleDismiss30Days,
                      },
                    ],
                  }}
                >
                  <Button
                    type="text"
                    size="small"
                    icon={<MoreOutlined />}
                    aria-label={t('lockedWidgets.menuAria', {
                      defaultValue: 'Widget options',
                    })}
                  />
                </Dropdown>
              }
            >
              <div style={{ position: 'relative', minHeight: 112 }}>
                <Flex
                  vertical
                  gap={8}
                  aria-hidden="true"
                  style={{
                    filter: 'blur(4px)',
                    userSelect: 'none',
                    pointerEvents: 'none',
                    opacity: 0.65,
                  }}
                >
                  {widget.sampleRows.map(row => (
                    <Flex key={row.label} justify="space-between" align="center">
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {row.label}
                      </Typography.Text>
                      <Typography.Text strong style={{ fontSize: 12 }}>
                        {row.value}
                      </Typography.Text>
                    </Flex>
                  ))}
                </Flex>

                <Flex
                  vertical
                  align="center"
                  justify="center"
                  gap={8}
                  style={{
                    position: 'absolute',
                    inset: 0,
                  }}
                >
                  <LockOutlined style={{ fontSize: 16, color: token.colorTextSecondary }} />
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => handleUnlockClick(widget.key)}
                  >
                    {t('lockedWidgets.unlockCta', {
                      defaultValue: 'Unlock with Business',
                    })}
                  </Button>
                </Flex>
              </div>
            </Card>
          </Col>
        ))}
      </Row>
    </div>
  );
};
