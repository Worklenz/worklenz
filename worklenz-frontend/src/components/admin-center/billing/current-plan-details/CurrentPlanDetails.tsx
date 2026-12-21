import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { adminCenterApiService } from '@/api/admin-center/admin-center.api.service';
import {
  evt_billing_pause_plan,
  evt_billing_resume_plan,
  evt_billing_add_more_seats,
  evt_upgrade_plan_click,
} from '@/shared/worklenz-analytics-events';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import logger from '@/utils/errorLogger';
import {
  Button,
  Card,
  Flex,
  Modal,
  Space,
  Tooltip,
  Typography,
  Statistic,
  Select,
  Row,
  Col,
  Alert,
  Skeleton,
  message,
} from '@/shared/antd-imports';
import RedeemCodeDrawer from '../drawers/redeem-code-drawer/redeem-code-drawer';
import {
  fetchBillingInfo,
  toggleRedeemCodeDrawer,
  toggleUpgradeModal,
} from '@/features/admin-center/admin-center.slice';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useTranslation } from 'react-i18next';
import { WarningTwoTone, PlusOutlined, TagOutlined } from '@/shared/antd-imports';
import { calculateTimeGap } from '@/utils/calculate-time-gap';
// import UpgradePlansLKR from '../drawers/upgrade-plans-lkr/upgrade-plans-lkr';
// UpgradePlans modal is now handled globally in MainLayout.tsx
import { ISUBSCRIPTION_TYPE, SUBSCRIPTION_STATUS } from '@/shared/constants';
import { billingApiService, type ILkrSubscription } from '@/api/admin-center/billing.api.service';
import { LtdBusinessTrial } from './LtdBusinessTrial';
import { isLtdUpgradePathEnabled, isOnBusinessTrial } from '@/utils/subscription-utils';
import { useAuthService } from '@/hooks/useAuth';

type SubscriptionAction = 'pause' | 'resume';
type SeatOption = { label: string; value: number | string };

const SEAT_COUNT_LIMIT = '100+';
const BILLING_DELAY_MS = 8000;
const LTD_USER_LIMIT = 50;
const APPSUMO_BUSINESS_UNLOCK_CODE_COUNT = 5;
const BUTTON_STYLE = {
  backgroundColor: '#1890ff',
  borderColor: '#1890ff',
};
const STATISTIC_VALUE_STYLE = {
  fontSize: '24px',
  fontWeight: 'bold' as const,
};

const CurrentPlanDetails = () => {
  const dispatch = useAppDispatch();
  const { t, i18n } = useTranslation('admin-center/current-bill');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const currentSession = useAuthService().getCurrentSession();

  const [pausingPlan, setPausingPlan] = useState(false);
  const [cancellingPlan, setCancellingPlan] = useState(false);
  const [addingSeats, setAddingSeats] = useState(false);
  const [isMoreSeatsModalVisible, setIsMoreSeatsModalVisible] = useState(false);
  const [selectedSeatCount, setSelectedSeatCount] = useState<number | string>(1);

  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const { loadingBillingInfo, billingInfo, freePlanSettings, isUpgradeModalOpen } = useAppSelector(
    state => state.adminCenterReducer
  );

  const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const seatCountOptions: SeatOption[] = useMemo(() => {
    const options: SeatOption[] = [
      1, 2, 3, 4, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90,
    ].map(value => ({ label: value.toString(), value }));
    options.push({ label: SEAT_COUNT_LIMIT, value: SEAT_COUNT_LIMIT });
    return options;
  }, []);

  const handleSubscriptionAction = useCallback(
    async (action: SubscriptionAction) => {
      const isResume = action === 'resume';
      const setLoadingState = isResume ? setCancellingPlan : setPausingPlan;
      const apiMethod = isResume
        ? adminCenterApiService.resumeSubscription
        : adminCenterApiService.pauseSubscription;
      const eventType = isResume ? evt_billing_resume_plan : evt_billing_pause_plan;

      try {
        setLoadingState(true);
        const res = await apiMethod();
        if (res.done) {
          setTimeout(() => {
            setLoadingState(false);
            dispatch(fetchBillingInfo());
            trackMixpanelEvent(eventType);
          }, BILLING_DELAY_MS);
          return;
        }
      } catch (error) {
        logger.error(`Error ${action}ing subscription`, error);
        setLoadingState(false);
      }
    },
    [dispatch, trackMixpanelEvent]
  );

  const handleAddMoreSeats = useCallback(() => {
    setIsMoreSeatsModalVisible(true);
  }, []);

  const handlePurchaseMoreSeats = useCallback(async () => {
    if (selectedSeatCount.toString() === SEAT_COUNT_LIMIT || !billingInfo?.total_seats) return;

    try {
      setAddingSeats(true);
      const totalSeats = Number(selectedSeatCount) + (billingInfo?.total_seats || 0);
      const res = await billingApiService.purchaseMoreSeats(totalSeats);
      if (res.done) {
        setIsMoreSeatsModalVisible(false);
        dispatch(fetchBillingInfo());
        trackMixpanelEvent(evt_billing_add_more_seats);
      }
    } catch (error) {
      logger.error('Error adding more seats', error);
    } finally {
      setAddingSeats(false);
    }
  }, [selectedSeatCount, billingInfo?.total_seats, dispatch, trackMixpanelEvent]);

  const handleSwitchPricingModel = useCallback(async () => {
    if (!billingInfo?.subscription_id || !billingInfo?.pricing_model) return;

    const newModel = billingInfo.pricing_model === 'flat_rate' ? 'per_user' : 'flat_rate';
    const currentUsers = billingInfo.actual_users || billingInfo.total_used || 1;

    try {
      const res = await billingApiService.switchPricingModel(
        newModel,
        billingInfo.subscription_id,
        currentUsers
      );
      if (res.done) {
        message.success(
          t('pricingModelSwitched', { defaultValue: 'Pricing model updated successfully' })
        );
        dispatch(fetchBillingInfo());
      } else {
        message.error(
          res.message ||
            t('errorSwitchingPricingModel', { defaultValue: 'Failed to switch pricing model' })
        );
      }
    } catch (error) {
      logger.error('Error switching pricing model', error);
      message.error(
        t('errorSwitchingPricingModel', { defaultValue: 'Failed to switch pricing model' })
      );
    }
  }, [billingInfo, dispatch, t]);

  const calculateRemainingSeats = useMemo(() => {
    if (billingInfo?.total_seats && billingInfo?.total_used) {
      return billingInfo.total_seats - billingInfo.total_used;
    }
    return 0;
  }, [billingInfo?.total_seats, billingInfo?.total_used]);

  // Calculate intelligent default for seat selection based on current usage
  const getDefaultSeatCount = useMemo(() => {
    const currentUsed = billingInfo?.total_used || 0;
    const availableSeats = calculateRemainingSeats;

    // If only 1 user and no available seats, suggest 1 additional seat
    if (currentUsed === 1 && availableSeats === 0) {
      return 1;
    }

    // If they have some users but running low on seats, suggest enough for current users
    if (availableSeats < currentUsed && currentUsed > 0) {
      return Math.max(1, currentUsed - availableSeats);
    }

    // Default fallback
    return Math.max(1, Math.min(5, currentUsed || 1));
  }, [billingInfo?.total_used, calculateRemainingSeats]);

  // Update selected seat count when billing info changes
  useEffect(() => {
    setSelectedSeatCount(getDefaultSeatCount);
  }, [getDefaultSeatCount]);

  // Handle query parameter to open upgrade modal from email links
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('action') === 'upgrade-plans') {
      dispatch(toggleUpgradeModal('billing_card'));
      // Clean up URL to remove the query parameter
      window.history.replaceState(
        {},
        document.title,
        window.location.pathname + window.location.hash
      );
    }
  }, [dispatch]);

  const checkSubscriptionStatus = useCallback(
    (allowedStatuses: string[]) => {
      if (
        !billingInfo?.status ||
        billingInfo.is_ltd_user ||
        billingInfo.subscription_type === ISUBSCRIPTION_TYPE.TRIAL
      )
        return false;
      return allowedStatuses.includes(billingInfo.status);
    },
    [billingInfo?.status, billingInfo?.is_ltd_user]
  );

  const shouldShowRedeemButton = useMemo(() => {
    const validSubscriptionTypes = [
      ISUBSCRIPTION_TYPE.FREE,
      ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL,
      ISUBSCRIPTION_TYPE.TRIAL,
    ] as ISUBSCRIPTION_TYPE[];
    if (validSubscriptionTypes.includes(billingInfo?.subscription_type as ISUBSCRIPTION_TYPE))
      return true;
    return billingInfo?.ltd_users ? billingInfo.ltd_users < LTD_USER_LIMIT : false;
  }, [billingInfo?.subscription_type, billingInfo?.ltd_users]);

  const shouldShowAppSumoBusinessUnlock = useMemo(() => {
    const redeemedCodesCount = billingInfo?.redeemed_codes_count ?? 0;
    const isBusinessPlanActivated = billingInfo?.plan_name === 'Business Plan';
    return (
      billingInfo?.subscription_type === ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL &&
      redeemedCodesCount < APPSUMO_BUSINESS_UNLOCK_CODE_COUNT &&
      !isBusinessPlanActivated
    );
  }, [billingInfo?.subscription_type, billingInfo?.redeemed_codes_count, billingInfo?.plan_name]);

  const showChangeButton = useMemo(() => {
    return checkSubscriptionStatus([SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.PASTDUE]);
  }, [checkSubscriptionStatus]);

  const showPausePlanButton = useMemo(() => {
    return checkSubscriptionStatus([SUBSCRIPTION_STATUS.ACTIVE, SUBSCRIPTION_STATUS.PASTDUE]);
  }, [checkSubscriptionStatus]);

  const showResumePlanButton = useMemo(() => {
    return checkSubscriptionStatus([SUBSCRIPTION_STATUS.PAUSED]);
  }, [checkSubscriptionStatus]);

  const shouldShowAddSeats = useMemo(() => {
    if (!billingInfo) return false;
    return (
      billingInfo.subscription_type === ISUBSCRIPTION_TYPE.PADDLE &&
      billingInfo.status === SUBSCRIPTION_STATUS.ACTIVE
    );
  }, [billingInfo]);

  const shouldShowManagementUrl = useMemo(() => {
    const managementUrl = billingInfo?.cancel_url;
    if (!managementUrl) return false;

    const subscriptionType = billingInfo?.subscription_type || currentSession?.subscription_type;
    return (
      subscriptionType === ISUBSCRIPTION_TYPE.PADDLE ||
      subscriptionType === ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS
    );
  }, [billingInfo?.cancel_url, billingInfo?.subscription_type, currentSession?.subscription_type]);

  const isAppSumoUser = useMemo(() => {
    const planName = billingInfo?.plan_name?.toLowerCase() || '';
    const subscriptionType = currentSession?.subscription_type?.toLowerCase() || '';

    // First check if user is on trial - trial users should never be considered AppSumo users
    if (currentSession?.subscription_type === 'TRIAL') {
      return false;
    }

    return (
      planName.includes('appsumo') ||
      subscriptionType.includes('appsumo') ||
      planName.includes('life_time_deal') ||
      subscriptionType.includes('life_time_deal')
    );
  }, [billingInfo, currentSession]);

  const renderExtra = useCallback(() => {
    if (!billingInfo) return null;

    // LKR subscribers (Pro or Business) always have is_custom=true but still need a renew button
    if (
      billingInfo.subscription_type === ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS ||
      billingInfo.subscription_type === ISUBSCRIPTION_TYPE.ANNUAL_PRO
    ) {
      return (
        <Space>
          <Button
            type="primary"
            onClick={() => {
              trackMixpanelEvent(evt_upgrade_plan_click, {
                user_type: billingInfo.subscription_type?.toLowerCase(),
                current_plan: billingInfo.plan_name,
                subscription_type: billingInfo.subscription_type,
                source: 'admin_center_billing',
              });
              dispatch(toggleUpgradeModal('billing_card'));
            }}
          >
            {t('renewPlan', { defaultValue: 'Renew Plan' })}
          </Button>
        </Space>
      );
    }

    if (billingInfo.is_custom) return null;

    return (
      <Space>
        {showPausePlanButton && (
          <Button
            type="link"
            danger
            loading={pausingPlan}
            onClick={() => handleSubscriptionAction('pause')}
          >
            {t('pausePlan', { defaultValue: 'Pause Plan' })}
          </Button>
        )}

        {showResumePlanButton && (
          <Button
            type="primary"
            loading={cancellingPlan}
            onClick={() => handleSubscriptionAction('resume')}
          >
            {t('resumePlan', { defaultValue: 'Resume Plan' })}
          </Button>
        )}

        {billingInfo.trial_in_progress && (
          <Button
            type="primary"
            onClick={() => {
              trackMixpanelEvent(evt_upgrade_plan_click, {
                user_type: currentSession?.subscription_type?.toLowerCase(),
                current_plan: billingInfo.plan_name,
                subscription_type: billingInfo.subscription_type,
                source: 'admin_center_billing',
              });
              dispatch(toggleUpgradeModal('billing_card'));
            }}
          >
            {t('upgradePlan', { defaultValue: 'Upgrade Plan' })}
          </Button>
        )}

        {billingInfo.subscription_type === ISUBSCRIPTION_TYPE.FREE && (
          <Button
            type="primary"
            onClick={() => {
              trackMixpanelEvent(evt_upgrade_plan_click, {
                user_type: 'free',
                current_plan: billingInfo.plan_name,
                subscription_type: billingInfo.subscription_type,
                source: 'admin_center_billing',
              });
              dispatch(toggleUpgradeModal('billing_card'));
            }}
          >
            {t('upgradePlan', { defaultValue: 'Upgrade Plan' })}
          </Button>
        )}

        {billingInfo.subscription_type === ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL && (
          <Button
            type="primary"
            onClick={() => {
              trackMixpanelEvent(evt_upgrade_plan_click, {
                user_type: 'appsumo',
                current_plan: billingInfo.plan_name,
                subscription_type: billingInfo.subscription_type,
                source: 'admin_center_billing',
              });
              dispatch(toggleUpgradeModal('billing_card'));
            }}
          >
            {t('upgradePlan', { defaultValue: 'Upgrade Plan' })}
          </Button>
        )}

        {showChangeButton && (
          <Button
            type="primary"
            loading={pausingPlan || cancellingPlan}
            onClick={() => dispatch(toggleUpgradeModal('billing_card'))}
          >
            {t('changePlan', { defaultValue: 'Change Plan' })}
          </Button>
        )}
      </Space>
    );
  }, [
    billingInfo,
    showPausePlanButton,
    showResumePlanButton,
    showChangeButton,
    pausingPlan,
    cancellingPlan,
    handleSubscriptionAction,
    dispatch,
    t,
    trackMixpanelEvent,
  ]);

  const renderLtdDetails = useCallback(() => {
    if (!billingInfo || billingInfo.is_custom) return null;
    return (
      <Flex vertical>
        <Typography.Text strong>{billingInfo.plan_name}</Typography.Text>
        <Typography.Text>
          {t('ltdUsers', {
            ltd_users: billingInfo.ltd_users,
            defaultValue: 'You can add up to {{ltd_users}} users.',
          })}
        </Typography.Text>
      </Flex>
    );
  }, [billingInfo, t]);

  const renderLtdWithPaidExpansion = useCallback(() => {
    if (!billingInfo) return null;

    const billingPeriodLabel =
      billingInfo.billing_type === 'year'
        ? t('perSeatYear', { defaultValue: 'per seat/year' })
        : t('perSeatMonth', { defaultValue: 'per seat/month' });

    return (
      <Flex vertical gap={16}>
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">
            {t('includedPlan', { defaultValue: 'Included plan' })}
          </Typography.Text>
          <Typography.Text strong>
            {t('appsumoLifetimeDeal', { defaultValue: 'Life Time Deal' })}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t('includedThroughCodes', {
              defaultValue: 'Included through your redeemed Life Time Deal codes',
            })}
          </Typography.Text>
        </Flex>

        <Flex vertical gap={4}>
          <Typography.Text type="secondary">
            {t('paidAddOn', { defaultValue: 'Paid add-on' })}
          </Typography.Text>
          <Typography.Text strong>
            {billingInfo.paid_plan_name ||
              t('appsumoExpansion', { defaultValue: 'Business Life Time Deal Expansion' })}
          </Typography.Text>
          {billingInfo.unit_price != null && (
            <Typography.Text>
              {billingInfo.default_currency || 'USD'} {billingInfo.unit_price} {billingPeriodLabel}
            </Typography.Text>
          )}
          {billingInfo.paid_subscription_seats != null && (
            <Typography.Text type="secondary">
              {t('paidSeats', {
                count: billingInfo.paid_subscription_seats,
                defaultValue: 'Paid seats: {{count}}',
              })}
            </Typography.Text>
          )}
        </Flex>
      </Flex>
    );
  }, [billingInfo, t]);

  const checkIfTrialExpired = useCallback(() => {
    if (!billingInfo?.trial_expire_date) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const trialExpireDate = new Date(billingInfo.trial_expire_date);
    trialExpireDate.setHours(0, 0, 0, 0);
    return today > trialExpireDate;
  }, [billingInfo?.trial_expire_date]);

  const getExpirationMessage = useCallback(
    (expireDate: string) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const expDate = new Date(expireDate);
      expDate.setHours(0, 0, 0, 0);

      if (expDate.getTime() === today.getTime()) {
        return t('expirestoday', { defaultValue: 'today' });
      } else if (expDate.getTime() === tomorrow.getTime()) {
        return t('expirestomorrow', { defaultValue: 'tomorrow' });
      } else if (expDate < today) {
        const diffTime = Math.abs(today.getTime() - expDate.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        if (diffDays === 1) {
          return t('expiredDayAgo', { days: diffDays, defaultValue: '{{days}} day ago' });
        }
        return t('expiredDaysAgo', { days: diffDays, defaultValue: '{{days}} days ago' });
      } else {
        return calculateTimeGap(expireDate);
      }
    },
    [t]
  );

  const renderTrialDetails = useCallback(() => {
    const isExpired = checkIfTrialExpired();
    const trialExpireDate = billingInfo?.trial_expire_date || '';

    return (
      <Flex vertical>
        <Typography.Text strong>
          {t('trialPlan', { defaultValue: 'Free Trial' })}
          {isExpired && <WarningTwoTone twoToneColor="#faad14" style={{ marginLeft: 8 }} />}
        </Typography.Text>
        <Tooltip
          title={new Intl.DateTimeFormat(i18n.resolvedLanguage ?? 'en', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          }).format(new Date(trialExpireDate))}
        >
          <Typography.Text>
            {isExpired
              ? t('trialExpired', {
                  trial_expire_string: getExpirationMessage(trialExpireDate),
                  defaultValue: 'Your free trial expired {{trial_expire_string}}',
                })
              : t('trialInProgress', {
                  trial_expire_string: getExpirationMessage(trialExpireDate),
                  defaultValue: 'Your free trial expires {{trial_expire_string}}',
                })}
          </Typography.Text>
        </Tooltip>
      </Flex>
    );
  }, [
    billingInfo?.trial_expire_date,
    checkIfTrialExpired,
    getExpirationMessage,
    i18n.resolvedLanguage,
    t,
  ]);

  const renderFreePlan = useCallback(
    () => (
      <Flex vertical>
        <Typography.Text strong>{t('freePlan', { defaultValue: 'Free Plan' })}</Typography.Text>
        <Typography.Text>
          <br />-{' '}
          {freePlanSettings?.team_member_limit === 0
            ? t('unlimitedTeamMembers', { defaultValue: 'Unlimited Team Members' })
            : `${freePlanSettings?.team_member_limit} ${t('teamMembers', { defaultValue: 'Team Members' })}`}
          <br />- {freePlanSettings?.projects_limit} {t('projects', { defaultValue: 'Projects' })}
          <br />- {freePlanSettings?.free_tier_storage} MB{' '}
          {t('storage', { defaultValue: 'Storage' })}
        </Typography.Text>
      </Flex>
    ),
    [freePlanSettings, t]
  );

  const renderPricingModelInfo = useCallback(() => {
    if (!billingInfo?.pricing_model) return null;

    const isFlat = billingInfo.pricing_model === 'flat_rate';

    return (
      <div className="pricing-model-info" style={{ marginTop: '12px', marginBottom: '12px' }}>
        <Row gutter={16}>
          <Col span={12}>
            <Statistic
              title={t('pricingModel', { defaultValue: 'Pricing Model' })}
              value={
                isFlat
                  ? t('flatRate', { defaultValue: 'Flat Rate' })
                  : t('perUser', { defaultValue: 'Per User' })
              }
              valueStyle={{ fontSize: '14px', fontWeight: 500 }}
            />
          </Col>
          <Col span={12}>
            <Statistic
              title={t('monthlyCost', { defaultValue: 'Monthly Cost' })}
              value={
                isFlat
                  ? billingInfo.flat_rate_price
                  : (billingInfo.unit_price || 0) * (billingInfo.total_seats || 0)
              }
              prefix="$"
              valueStyle={{ fontSize: '14px', fontWeight: 500 }}
            />
          </Col>
        </Row>

        {isFlat && billingInfo.flat_rate_max_users && (
          <Alert
            message={t('flatRatePricingDescription', {
              defaultValue: 'Flat rate pricing for up to {{count}} users',
              count: billingInfo.flat_rate_max_users,
            })}
            type="info"
            showIcon
            style={{ marginTop: 8 }}
            banner
          />
        )}
      </div>
    );
  }, [billingInfo, t]);

  const renderPaddleSubscriptionInfo = useCallback(() => {
    return (
      <Flex vertical>
        <Typography.Text strong>{billingInfo?.plan_name}</Typography.Text>

        {billingInfo?.pricing_model === 'flat_rate' ? (
          <Typography.Text>
            {t('flatRateMonthlyPrice', {
              defaultValue: '{{currency}} {{price}} per month',
              currency: billingInfo?.default_currency,
              price: billingInfo?.flat_rate_price,
            })}
            <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
              {t('upToUsers', {
                defaultValue: '(up to {{count}} users)',
                count: billingInfo?.flat_rate_max_users,
              })}
            </Typography.Text>
          </Typography.Text>
        ) : (
          <Flex>
            <Typography.Text>{billingInfo?.default_currency}</Typography.Text>&nbsp;
            <Typography.Text>
              {billingInfo?.billing_type === 'year'
                ? billingInfo.unit_price_per_month
                : billingInfo?.unit_price}
              &nbsp;{t('perMonthPerUser', { defaultValue: 'per user/month' })}
            </Typography.Text>
          </Flex>
        )}

        {renderPricingModelInfo()}

        {shouldShowAddSeats &&
          billingInfo?.total_seats &&
          billingInfo?.pricing_model === 'per_user' && (
            <div style={{ marginTop: '16px' }}>
              <Row gutter={16} align="middle">
                <Col span={6}>
                  <Statistic
                    title={t('totalSeats', { defaultValue: 'Total seats' })}
                    value={billingInfo.total_seats}
                    valueStyle={STATISTIC_VALUE_STYLE}
                  />
                </Col>
                <Col span={8}>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={handleAddMoreSeats}
                    style={BUTTON_STYLE}
                  >
                    {t('addMoreSeats', { defaultValue: 'Add more seats' })}
                  </Button>
                </Col>
                <Col span={6}>
                  <Statistic
                    title={t('availableSeats', { defaultValue: 'Available seats' })}
                    value={calculateRemainingSeats}
                    valueStyle={STATISTIC_VALUE_STYLE}
                  />
                </Col>
              </Row>
            </div>
          )}

        {billingInfo?.pricing_model && billingInfo?.subscription_id && (
          <Button
            type="link"
            onClick={handleSwitchPricingModel}
            style={{ padding: 0, marginTop: 12, textAlign: 'left' }}
          >
            {t('switchTo', { defaultValue: 'Switch to' })}{' '}
            {billingInfo.pricing_model === 'flat_rate'
              ? t('perUser', { defaultValue: 'Per User' })
              : t('flatRate', { defaultValue: 'Flat Rate' })}{' '}
            {t('pricing', { defaultValue: 'pricing' })}
          </Button>
        )}
      </Flex>
    );
  }, [
    billingInfo,
    shouldShowAddSeats,
    handleAddMoreSeats,
    calculateRemainingSeats,
    renderPricingModelInfo,
    t,
  ]);

  const renderCreditSubscriptionInfo = useCallback(() => {
    return (
      <Flex vertical>
        <Typography.Text strong>{t('creditPlan', { defaultValue: 'Credit Plan' })}</Typography.Text>
      </Flex>
    );
  }, [t]);

  const renderCustomSubscriptionInfo = useCallback(() => {
    return (
      <Flex vertical>
        <Typography.Text strong>{t('customPlan', { defaultValue: 'Custom Plan' })}</Typography.Text>
        <Typography.Text>
          {t('planValidTill', {
            date: billingInfo?.valid_till_date,
            defaultValue: 'Your plan is valid till {{date}}',
          })}
        </Typography.Text>
      </Flex>
    );
  }, [billingInfo?.valid_till_date, t]);

  // DirectPay (LKR) subscribers are charged on a card by the license manager, so what they pay
  // each period and for how many users comes from their own subscription, not from billingInfo.
  const [lkrSubscription, setLkrSubscription] = useState<ILkrSubscription | null>(null);
  const [lkrLoadFailed, setLkrLoadFailed] = useState(false);
  const [lkrLoading, setLkrLoading] = useState(false);
  const [lkrReloadKey, setLkrReloadKey] = useState(0);
  const isLkrBilling = !!billingInfo?.is_lkr_billing;
  const lkrValidTill = billingInfo?.valid_till_date;
  const lkrLoadedForRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isLkrBilling) return;
    let cancelled = false;
    // A renewal moves the billing period: drop the previous record so its charge, status and
    // next-payment date are never shown against the new period. Same period (retry) keeps it.
    if (lkrLoadedForRef.current !== lkrValidTill) {
      setLkrSubscription(null);
      lkrLoadedForRef.current = lkrValidTill;
    }
    setLkrLoadFailed(false);
    setLkrLoading(true);
    billingApiService
      .getLkrSubscription()
      .then(res => {
        if (cancelled) return;
        if (res.done) setLkrSubscription(res.body ?? null);
        else setLkrLoadFailed(true);
        setLkrLoading(false);
      })
      .catch(error => {
        if (cancelled) return;
        setLkrLoadFailed(true);
        setLkrLoading(false);
        logger.error('Failed to load the LKR subscription', error);
      });
    return () => {
      cancelled = true;
    };
    // billingInfo is replaced on every fetch, e.g. after a checkout. A seat change can keep the
    // same validity date, so reload on each fetch rather than only when the date moves.
  }, [isLkrBilling, lkrValidTill, lkrReloadKey, billingInfo]);

  const renderLkrSubscriptionDetails = useCallback(
    (sub: ILkrSubscription) => {
      const amount = `${sub.currency} ${sub.rate.toLocaleString('en-US')}`;
      const period = sub.billing_type === 'year' ? 'year' : 'month';
      const seats = sub.pricing_model === 'per_user' ? sub.user_limit : null;
      return (
        <>
          <Typography.Text>
            {t(period === 'year' ? 'lkrChargeYearly' : 'lkrChargeMonthly', {
              amount,
              defaultValue: period === 'year' ? '{{amount}} / year' : '{{amount}} / month',
            })}
          </Typography.Text>
          {seats !== null && (
            <Typography.Text>
              {t('lkrSeats', {
                count: seats,
                used: billingInfo?.total_used ?? 0,
                defaultValue: 'Users: {{used}} of {{count}} paid',
              })}
            </Typography.Text>
          )}
          {sub.status === 'cancelling' && (
            <Typography.Text type="warning">
              {t('lkrCancelling', {
                date: sub.end_date,
                defaultValue: 'Your subscription will not renew and ends on {{date}}',
              })}
            </Typography.Text>
          )}
          {(sub.status === 'past_due' || sub.status === 'suspended') && (
            <Typography.Text type="danger">
              {t('lkrPaymentFailed', {
                defaultValue: 'Your last payment failed. Update your card to keep your plan.',
              })}
            </Typography.Text>
          )}
          {sub.status === 'active' && sub.auto_renew !== false && sub.next_billing_date && (
            <Typography.Text type="secondary">
              {t('lkrNextBilling', {
                date: sub.next_billing_date,
                defaultValue: 'Next payment on {{date}}',
              })}
            </Typography.Text>
          )}
          {sub.card_number_masked && (
            <Typography.Text type="secondary">
              {t('lkrCard', {
                card: `${sub.card_brand ?? ''} ${sub.card_number_masked}`.trim(),
                defaultValue: 'Card: {{card}}',
              })}
            </Typography.Text>
          )}
        </>
      );
    },
    [billingInfo?.total_used, t]
  );

  const renderAnnualBusinessSubscriptionInfo = useCallback(() => {
    return (
      <Flex vertical>
        <Typography.Text strong>{billingInfo?.plan_name}</Typography.Text>
        <Typography.Text>
          {t('planValidTill', {
            date: billingInfo?.valid_till_date,
            defaultValue: 'Your plan is valid till {{date}}',
          })}
        </Typography.Text>
        {billingInfo?.is_lkr_billing && lkrLoading && !lkrSubscription ? (
          <Skeleton active paragraph={{ rows: 2 }} title={false} />
        ) : billingInfo?.is_lkr_billing && lkrLoadFailed && !lkrSubscription ? (
          <Flex align="center" gap={8} wrap>
            <Typography.Text type="danger">
              {t('lkrLoadFailed', {
                defaultValue: 'We could not load your subscription details.',
              })}
            </Typography.Text>
            <Button size="small" onClick={() => setLkrReloadKey(key => key + 1)}>
              {t('lkrRetry', { defaultValue: 'Retry' })}
            </Button>
          </Flex>
        ) : billingInfo?.is_lkr_billing && lkrSubscription ? (
          renderLkrSubscriptionDetails(lkrSubscription)
        ) : (
          billingInfo?.unit_price != null && (
            <Typography.Text>
              {billingInfo.is_lkr_billing
                ? t('unitPriceFlat', {
                    price: billingInfo.unit_price,
                    defaultValue: 'LKR {{price}} / month',
                  })
                : t('unitPrice', {
                    price: billingInfo.unit_price,
                    defaultValue: 'LKR {{price}} / user / month',
                  })}
            </Typography.Text>
          )
        )}
        {!billingInfo?.is_lkr_billing && billingInfo?.total_used != null && (
          <Typography.Text>
            {t('totalUsed', { count: billingInfo.total_used, defaultValue: 'Members: {{count}}' })}
          </Typography.Text>
        )}
      </Flex>
    );
  }, [
    billingInfo?.plan_name,
    billingInfo?.valid_till_date,
    billingInfo?.unit_price,
    billingInfo?.total_used,
    billingInfo?.is_lkr_billing,
    lkrSubscription,
    lkrLoadFailed,
    lkrLoading,
    renderLkrSubscriptionDetails,
    t,
  ]);

  const renderSubscriptionContent = useCallback(() => {
    if (!billingInfo) return null;

    // AppSumo codes remain the account's base entitlement after a Paddle Billing
    // Expansion purchase. Show both parts explicitly instead of combining the LTD
    // name with the paid subscription's per-seat price.
    if (billingInfo.is_ltd_user && billingInfo.billing_provider === 'paddle_billing') {
      return renderLtdWithPaidExpansion();
    }

    // Handle trial users even when subscription_type is null
    if (billingInfo.trial_in_progress) {
      return renderTrialDetails();
    }

    switch (billingInfo.subscription_type) {
      case ISUBSCRIPTION_TYPE.LIFE_TIME_DEAL:
        return renderLtdDetails();
      case ISUBSCRIPTION_TYPE.TRIAL:
        return renderTrialDetails();
      case ISUBSCRIPTION_TYPE.FREE:
        return renderFreePlan();
      case ISUBSCRIPTION_TYPE.PADDLE:
        return renderPaddleSubscriptionInfo();
      case ISUBSCRIPTION_TYPE.CREDIT:
        return renderCreditSubscriptionInfo();
      case ISUBSCRIPTION_TYPE.CUSTOM:
        return renderCustomSubscriptionInfo();
      case ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS:
        return renderAnnualBusinessSubscriptionInfo();
      case ISUBSCRIPTION_TYPE.ANNUAL_PRO:
        // DirectPay (LKR) Pro activates as ANNUAL_PRO; it has the same subscription details.
        return billingInfo.is_lkr_billing ? renderAnnualBusinessSubscriptionInfo() : null;
      default:
        return null;
    }
  }, [
    billingInfo,
    renderLtdDetails,
    renderLtdWithPaidExpansion,
    renderTrialDetails,
    renderFreePlan,
    renderPaddleSubscriptionInfo,
    renderCreditSubscriptionInfo,
    renderCustomSubscriptionInfo,
    renderAnnualBusinessSubscriptionInfo,
  ]);

  // Paddle Classic subscribers are grandfathered: new sales go through Paddle Billing.
  const isLegacyPaddlePlan =
    billingInfo?.subscription_type === ISUBSCRIPTION_TYPE.PADDLE &&
    billingInfo?.billing_provider !== 'paddle_billing';

  const trialEnd = currentSession?.plan_trial_end_date
    ? new Date(currentSession.plan_trial_end_date)
    : null;
  const trialEndLabel = trialEnd && trialEnd.getTime() > Date.now() && isOnBusinessTrial(currentSession)
    ? trialEnd.toLocaleDateString(i18n.language)
    : null;

  const appsumoRedeemedCodesCount = useMemo(
    () => billingInfo?.redeemed_codes_count ?? 0,
    [billingInfo?.redeemed_codes_count]
  );

  return (
    <Card
      style={{ height: '100%' }}
      title={
        <Typography.Text
          style={{
            color: themeMode === 'dark' ? '#ffffffd9' : '#000000d9',
            fontWeight: 500,
            fontSize: '16px',
          }}
        >
          {t('currentPlanDetails', { defaultValue: 'Current Plan Details' })}
        </Typography.Text>
      }
      loading={loadingBillingInfo}
      extra={renderExtra()}
    >
      <Flex vertical>
        {trialEndLabel && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('common:business-trial-active', { defaultValue: 'Business Trial Active' })}
            description={
              <Space direction="vertical" size={0}>
                <span>{t('trialExpireDate', {
                  trial_expire_date: trialEndLabel,
                  defaultValue: 'Valid until {{trial_expire_date}}',
                })}</span>
                {currentSession?.post_trial_plan_name && (
                  <span>{t('common:business-trial-then-plan', {
                    plan: currentSession.post_trial_plan_name,
                    defaultValue: "you'll continue on {{plan}} after that",
                  })}</span>
                )}
              </Space>
            }
          />
        )}
        <div style={{ marginBottom: '14px' }}>{renderSubscriptionContent()}</div>

        {shouldShowManagementUrl && (
          <Flex vertical style={{ marginBottom: 12 }}>
            <Typography.Text strong>
              {t('managementUrl', { defaultValue: 'Management URL' })}
            </Typography.Text>
            <Typography.Link
              href={billingInfo?.cancel_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('updateCardDetails', { defaultValue: 'Update card details' })}
            </Typography.Link>
          </Flex>
        )}

        {isLegacyPaddlePlan && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('legacyPlanTitle', { defaultValue: 'Legacy plan' })}
            description={t('legacyPlanDescription', {
              defaultValue:
                'You are on a plan we no longer sell, and it stays as it is. Switching to a current per-user plan is optional and your existing subscription is only replaced when you confirm.',
            })}
          />
        )}

        {isLtdUpgradePathEnabled() && billingInfo?.is_ltd_user && !trialEndLabel &&
          (currentSession?.owner || currentSession?.is_admin) && <LtdBusinessTrial />}

        {!isLtdUpgradePathEnabled() && shouldShowAppSumoBusinessUnlock && (
          <Alert
            type="info"
            showIcon
            banner
            style={{ marginBottom: 12 }}
            message={t('appsumoBusinessUnlockProgress', {
              count: appsumoRedeemedCodesCount,
              required: APPSUMO_BUSINESS_UNLOCK_CODE_COUNT,
              defaultValue:
                '{{count}} of {{required}} Life Time Deal codes redeemed. Redeem {{required}} codes to unlock Business Plan features.',
            })}
          />
        )}

        {shouldShowRedeemButton && (
          <>
            <Button
              type="link"
              icon={<TagOutlined />}
              style={{ paddingLeft: 0 }}
              onClick={() => dispatch(toggleRedeemCodeDrawer())}
            >
              {t('redeemCode', { defaultValue: 'Redeem Code' })}
            </Button>
            <RedeemCodeDrawer />
          </>
        )}

        <Modal
          title={t('addMoreSeats', { defaultValue: 'Add more seats' })}
          open={isMoreSeatsModalVisible}
          onCancel={() => setIsMoreSeatsModalVisible(false)}
          footer={null}
          width={500}
          centered
        >
          <Flex vertical gap="middle" style={{ marginTop: '8px' }}>
            <Typography.Paragraph
              style={{ fontSize: '16px', margin: '0 0 16px 0', fontWeight: 500 }}
            >
              {billingInfo?.total_used === 1
                ? t('purchaseSeatsTextSingle', {
                    defaultValue: 'Add more seats to invite team members to your workspace.',
                  })
                : t('purchaseSeatsText', {
                    defaultValue: "To continue, you'll need to purchase additional seats.",
                  })}
            </Typography.Paragraph>

            <Typography.Paragraph style={{ margin: '0 0 16px 0' }}>
              {t('currentSeatsText', {
                seats: billingInfo?.total_seats,
                defaultValue: 'You currently have {{seats}} seats available.',
              })}
              {billingInfo?.total_used === 1 && (
                <span style={{ color: '#666', marginLeft: '8px' }}>
                  ({t('singleUserNote', { defaultValue: 'Currently used by 1 team member' })})
                </span>
              )}
            </Typography.Paragraph>

            <Typography.Paragraph style={{ margin: '0 0 24px 0' }}>
              {billingInfo?.total_used === 1
                ? t('selectSeatsTextSingle', {
                    defaultValue: 'Select how many additional seats you need for new team members.',
                  })
                : t('selectSeatsText', {
                    defaultValue: 'Please select the number of additional seats to purchase.',
                  })}
            </Typography.Paragraph>

            <div style={{ marginBottom: '24px' }}>
              <span style={{ color: '#ff4d4f', marginRight: '4px' }}>*</span>
              <span style={{ marginRight: '8px' }}>
                {t('seatsLabel', { defaultValue: 'Seats:' })}
              </span>
              <Select
                value={selectedSeatCount}
                onChange={setSelectedSeatCount}
                options={seatCountOptions}
                style={{ width: '300px' }}
              />
            </div>

            <Flex justify="end">
              {selectedSeatCount.toString() !== SEAT_COUNT_LIMIT ? (
                <Button
                  type="primary"
                  loading={addingSeats}
                  onClick={handlePurchaseMoreSeats}
                  style={{
                    minWidth: '100px',
                    ...BUTTON_STYLE,
                    borderRadius: '2px',
                  }}
                >
                  {t('purchase', { defaultValue: 'Purchase' })}
                </Button>
              ) : (
                <Button type="primary" size="middle">
                  {t('contactSales', { defaultValue: 'Contact sales' })}
                </Button>
              )}
            </Flex>
          </Flex>
        </Modal>
      </Flex>
    </Card>
  );
};

export default CurrentPlanDetails;
