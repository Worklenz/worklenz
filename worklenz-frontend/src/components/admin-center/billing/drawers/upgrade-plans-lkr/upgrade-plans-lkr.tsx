import { Button, Card, Col, Flex, Row, Segmented, Tag, Typography, message } from '@/shared/antd-imports';
import React, { useState } from 'react';
import './upgrade-plans-lkr.css';
import { CheckCircleFilled } from '@/shared/antd-imports';
import { RootState } from '@/app/store';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';
import { timeZoneCurrencyMap } from '@/utils/timeZoneCurrencyMap';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { toggleUpgradeModal, fetchBillingInfo } from '@features/admin-center/admin-center.slice';
import { useAuthService } from '@/hooks/useAuth';
import { adminCenterApiService } from '@/api/admin-center/admin-center.api.service';
import logger from '@/utils/errorLogger';
import { setSession } from '@/utils/session-helper';
import { authApiService } from '@/api/auth/auth.api.service';
import { setUser } from '@/features/user/userSlice';
import { billingApiService, type ILkrTierPricing } from '@/api/admin-center/billing.api.service';
import { SeatStepper } from '../upgrade-plans-per-user/PerUserUpgradePlans';
import { verifyAuthentication } from '@/features/auth/authSlice';
import { isAppSumoUser } from '@/utils/subscription-utils';
import { ILocalPlans } from '@/shared/constants';

type PaidPlanKey = 'pro' | 'startup';
type BillingPeriod = 'month' | 'year';

const EMPTY_TIER: ILkrTierPricing = {
  display_name: '',
  price: 0,
  per_user: false,
  monthly_per_user_price: 0,
  annual_per_user_price: 0,
  max_users: null,
};

const formatLkr = (amount: number): string =>
  `LKR ${Math.round(amount).toLocaleString('en-US')}`;

/** A tier can be bought online once it has a price: per user, or the legacy flat monthly one. */
const isTierSellable = (tier: ILkrTierPricing): boolean =>
  tier.per_user ? tier.monthly_per_user_price > 0 : tier.price > 0;

const UpgradePlansLKR: React.FC = () => {
  const dispatch = useAppDispatch();
  const themeMode = useAppSelector((state: RootState) => state.themeReducer.mode);
  const { t } = useTranslation(['admin-center/current-bill', 'pricing-modal']);
  const { t: tp } = useTranslation('per-user-pricing');
  const billingInfo = useAppSelector((state: RootState) => state.adminCenterReducer.billingInfo);
  const isLoadingBillingInfo = useAppSelector(
    (state: RootState) => state.adminCenterReducer.loadingBillingInfo
  );
  const activeUsers = Math.max(1, billingInfo?.total_used ?? 1);
  // Per-user checkout needs the team's real usage: before it loads, `activeUsers` is a 1-seat
  // placeholder the server would reject as below the active-user count.
  const isUsageLoaded = billingInfo?.total_used != null;
  const [hasRequestedUsage, setHasRequestedUsage] = useState(false);
  const userTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const userCurrency = timeZoneCurrencyMap[userTimeZone] || 'LKR';

  const [selectedPlan, setSelectedPlan] = useState<ILocalPlans[keyof ILocalPlans]>(ILocalPlans.ANNUAL);
  const [switchingToFreePlan, setSwitchingToFreePlan] = useState(false);
  const [directPayLoading, setDirectPayLoading] = useState<boolean>(false);
  const [checkoutPlan, setCheckoutPlan] = useState<'pro' | 'startup' | null>(null);
  const [directPayError, setDirectPayError] = useState<string | null>(null);
  const [savedCardFailed, setSavedCardFailed] = useState<{ card_id: string; card_brand: string; card_number_masked: string } | null>(null);
  const [removingCard, setRemovingCard] = useState(false);

  const [lkrPricingLoading, setLkrPricingLoading] = useState<boolean>(true);
  const [lkrPricingError, setLkrPricingError] = useState<string | null>(null);
  const [freePrice] = useState<number>(0);
  const [proTier, setProTier] = useState<ILkrTierPricing>(EMPTY_TIER);
  const [businessTier, setBusinessTier] = useState<ILkrTierPricing>(EMPTY_TIER);
  const [period, setPeriod] = useState<BillingPeriod>('year');
  const [seats, setSeats] = useState<number>(activeUsers);
  const [seatsEdited, setSeatsEdited] = useState(false);

  // The drawer can open outside the billing page, before billing info has been fetched.
  React.useEffect(() => {
    if (!isUsageLoaded && !isLoadingBillingInfo) dispatch(fetchBillingInfo());
    setHasRequestedUsage(true);
    // Mount only: a failed load is retried from the button below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const hasUsageLoadFailed = hasRequestedUsage && !isLoadingBillingInfo && !isUsageLoaded;

  // Never leave the seat count below the team's usage (billing info can arrive after mount).
  React.useEffect(() => {
    if (!seatsEdited) setSeats(activeUsers);
    else setSeats(current => Math.max(current, activeUsers));
  }, [activeUsers, seatsEdited]);

  const currentSession = useAuthService().getCurrentSession();

  const hasLtdCodes = currentSession?.redeemed_codes_count !== undefined
    ? currentSession.redeemed_codes_count > 0
    : isAppSumoUser(currentSession ?? null);

  const hasValidPricing = isTierSellable(businessTier);
  const hasValidProPricing = isTierSellable(proTier);
  const hasPerUserTier = proTier.per_user || businessTier.per_user;
  /** A per-user tier cannot be bought until usage has loaded and set the seat minimum. */
  const isAwaitingUsage = (planKey: PaidPlanKey): boolean =>
    tierOf(planKey).per_user && !isUsageLoaded;
  const tierOf = (planKey: PaidPlanKey): ILkrTierPricing => (planKey === 'pro' ? proTier : businessTier);

  // Yearly billing is offered only when every per-user tier on sale has a yearly price.
  const isYearlyAvailable = [proTier, businessTier]
    .filter(tier => tier.per_user && isTierSellable(tier))
    .every(tier => tier.annual_per_user_price > 0);
  const planTerm: BillingPeriod = isYearlyAvailable && period === 'year' ? 'year' : 'month';

  /** What one user pays per billing period. */
  const periodUnitPrice = (tier: ILkrTierPricing): number =>
    planTerm === 'year' ? tier.annual_per_user_price : tier.monthly_per_user_price;

  /** The amount the checkout will charge for the tier (the server recomputes it). */
  const checkoutAmount = (tier: ILkrTierPricing): number =>
    tier.per_user ? periodUnitPrice(tier) * seats : tier.price;

  const plans = {
    free: {
      title: t('freePlan'),
      price: freePrice,
      subtitle: t('freeSubtitle'),
      tagline: 'Best for personal use',
      features: [
        t('freeText01'),
        t('freeText02'),
        t('freeText03'),
      ],
      tag: selectedPlan === ILocalPlans.FREE ? t('currentPlan') : undefined,
    },
    pro: {
      title: t('pro', { defaultValue: 'Pro' }),
      price: proTier.price,
      tagline: 'Best for small teams',
      features: [
        t('unlimitedProjects', { defaultValue: 'Unlimited Projects' }),
        t('timeTracking', { defaultValue: 'Time Tracking & Analytics' }),
        t('projectTemplates', { defaultValue: 'Project Templates & Phases' }),
        t('ganttReadOnly', { defaultValue: 'Gantt Charts (Read-only)' }),
        t('customFields', { defaultValue: 'Custom Fields & Subtasks' }),
        t('projectInsights', { defaultValue: 'Project Insights & Reports' }),
      ],
      tag: t('tag', { defaultValue: 'Most Popular' }),
    },
    startup: {
      title: t('business'),
      price: businessTier.price,
      tagline: 'Best for growing teams',
      features: [
        t('everythingInPro', { defaultValue: 'Everything in Pro, plus:' }),
        t('fullGanttCharts', { defaultValue: 'Full Gantt Charts' }),
        t('projectHealth', { defaultValue: 'Project Health Monitoring' }),
        t('clientPortal', { defaultValue: 'Client Portal' }),
        t('financeTracking', { defaultValue: 'Finance & Billable Tracking' }),
        t('scheduler', { defaultValue: 'Advanced Scheduler' }),
      ],
      tag: 'Recommended',
    },
  };

  const cardStyles = {
    checkIcon: { color: '#52c41a', fontSize: '16px' },
    title: {
      fontWeight: 600,
      fontSize: '18px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
    },
    price: { fontSize: '32px', fontWeight: 700, margin: 0, lineHeight: 1.1 },
    subtitle: { fontSize: '14px', fontWeight: 500 },
    featuresContainer: { textAlign: 'left' as const, marginTop: '20px' },
    featureText: { fontSize: '14px', lineHeight: 1.5 },
  };

  const getCardStyle = (isSelected: boolean) => ({
    height: '100%',
    cursor: 'pointer',
    border: isSelected ? '2px solid #1890ff' : '1px solid #d9d9d9',
    boxShadow: isSelected
      ? '0 4px 12px rgba(24, 144, 255, 0.15)'
      : '0 1px 2px 0 rgba(0,0,0,0.03)',
    transition: 'all 0.2s',
    display: 'flex' as const,
    flexDirection: 'column' as const,
  });

  const handlePlanSelect = (plan: keyof typeof plans) => {
    if (plan === 'free') setSelectedPlan(ILocalPlans.FREE);
    else if (plan === 'pro') setSelectedPlan(ILocalPlans.PRO_ANNUAL);
    else setSelectedPlan(ILocalPlans.ANNUAL);
  };

  const isPlanSelected = (planKey: 'free' | 'pro' | 'startup') => {
    if (planKey === 'free') return selectedPlan === ILocalPlans.FREE;
    if (planKey === 'pro') return selectedPlan === ILocalPlans.PRO_ANNUAL || selectedPlan === ILocalPlans.PRO_MONTHLY;
    return selectedPlan === ILocalPlans.ANNUAL || selectedPlan === ILocalPlans.MONTHLY;
  };

  const switchToFreePlan = async () => {
    const teamId = currentSession?.team_id;
    if (!teamId) return;
    try {
      setSwitchingToFreePlan(true);
      const res = await adminCenterApiService.switchToFreePlan(teamId);
      if (res.done) {
        dispatch(fetchBillingInfo());
        dispatch(toggleUpgradeModal());
        const authorizeResponse = await authApiService.verify();
        if (authorizeResponse.authenticated) {
          setSession(authorizeResponse.user);
          dispatch(setUser(authorizeResponse.user));
          window.location.href = '/worklenz/admin-center/billing';
        }
      }
    } catch (error) {
      logger.error('Error switching to free plan', error);
    } finally {
      setSwitchingToFreePlan(false);
    }
  };

  React.useEffect(() => {
    const loadLkrPricing = async () => {
      try {
        setLkrPricingLoading(true);
        setLkrPricingError(null);
        const response = await billingApiService.getLkrPricing();
        if (response.done && response.body) {
          const { pro, business } = response.body;
          setProTier(pro ?? EMPTY_TIER);
          setBusinessTier(business ?? EMPTY_TIER);
        } else {
          setLkrPricingError('Failed to load pricing');
        }
      } catch (error) {
        logger.error('Failed to load LKR pricing', error);
        setLkrPricingError('Failed to load pricing');
      } finally {
        setLkrPricingLoading(false);
      }
    };
    loadLkrPricing();
  }, []);

  /** Price block of a paid card: per user (with the total for the chosen seats), or legacy flat. */
  const renderPrice = (planKey: PaidPlanKey, tagline: string) => {
    const tier = tierOf(planKey);
    const perMonth = tier.per_user
      ? periodUnitPrice(tier) / (planTerm === 'year' ? 12 : 1)
      : tier.price;
    return (
      <>
        <Typography.Title level={1} style={cardStyles.price}>
          {formatLkr(perMonth)}
        </Typography.Title>
        <Typography.Text type="secondary" style={cardStyles.subtitle}>
          {tier.per_user
            ? tp('perUserPerMonth', { defaultValue: 'per user / month' })
            : tp('lkr.perMonth', { defaultValue: '/month' })}
        </Typography.Text>
        {tier.per_user && planTerm === 'year' && (
          <Typography.Text type="secondary" style={{ fontSize: '12px', display: 'block' }}>
            {tp('billedAnnually', {
              total: formatLkr(tier.annual_per_user_price),
              defaultValue: 'billed annually ({{total}} per user / year)',
            })}
          </Typography.Text>
        )}
        {tier.per_user && (
          <Typography.Text strong style={{ fontSize: '13px', display: 'block', marginTop: '4px' }}>
            {tp(planTerm === 'year' ? 'totalAnnual' : 'totalMonthly', {
              count: seats,
              total: formatLkr(checkoutAmount(tier)),
              defaultValue:
                planTerm === 'year'
                  ? '{{total}} per year for {{count}} users'
                  : '{{total}} per month for {{count}} users',
            })}
          </Typography.Text>
        )}
        <Typography.Text type="secondary" style={{ fontSize: '14px', marginTop: '8px', display: 'block' }}>
          {tagline}
        </Typography.Text>
      </>
    );
  };

  const renderFeature = (text: string, index: number) => (
    <div key={index} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '12px' }}>
      <CheckCircleFilled style={cardStyles.checkIcon} />
      <Typography.Text style={cardStyles.featureText}>{text}</Typography.Text>
    </div>
  );

  const initializeDirectPayCheckout = async (planKey?: 'pro' | 'startup') => {
    try {
      setDirectPayLoading(true);
      setDirectPayError(null);

      const effectivePlan = planKey ?? (
        selectedPlan === ILocalPlans.PRO_ANNUAL || selectedPlan === ILocalPlans.PRO_MONTHLY ? 'pro' : 'startup'
      );
      const tier = tierOf(effectivePlan);
      const amount = checkoutAmount(tier);

      if (!amount || amount <= 0) {
        throw new Error('Invalid pricing. Please contact support.');
      }
      if (tier.per_user && tier.max_users && seats > tier.max_users) {
        throw new Error(
          tp('lkr.maxUsers', {
            count: tier.max_users,
            defaultValue: 'This plan supports up to {{count}} users. Reduce the number of users to continue.',
          })
        );
      }
      const checkoutOptions = tier.per_user ? { seats, billingType: planTerm } : {};

      const response = await billingApiService.createCardAddSession(
        amount,
        false,
        effectivePlan,
        checkoutOptions
      );

      if (!response.done || !response.body) {
        throw new Error(response.message || 'Failed to create card add session');
      }

      // Owner already has a saved card — charge it directly
      if (response.body.existingCard) {
        const { card_id, wallet_id, card_number_masked, card_brand } = response.body.existingCard;
        const orderId = `WL${new Date().toISOString().slice(2, 10).replace(/-/g, '')}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
        const payResult = await billingApiService.payWithCard(
          String(wallet_id),
          String(card_id),
          orderId,
          amount,
          'LKR',
          effectivePlan,
          checkoutOptions
        );
        if (!payResult.done) {
          setSavedCardFailed({ card_id: String(card_id), card_brand, card_number_masked });
          throw new Error(payResult.message || `Payment with ${card_brand} ${card_number_masked} failed. Please top up your card or use a different card.`);
        }
        message.success(`Payment successful with ${card_brand} ${card_number_masked}`);
        dispatch(verifyAuthentication());
        // Reload billing info so the plan details show the new charge and seats.
        dispatch(fetchBillingInfo());
        dispatch(toggleUpgradeModal());
        setDirectPayLoading(false);
        setCheckoutPlan(null);
        return;
      }

      const { sessionData } = response.body;
      if (!sessionData) throw new Error('Invalid session data received from server');

      const dpBaseUrl = response.body.stage === 'PROD'
        ? 'https://gateway.directpay.lk'
        : 'https://test-gateway.directpay.lk';

      let paymentUrl = '';
      if (sessionData?.data?.token) {
        paymentUrl = `${dpBaseUrl}/${sessionData.data.token}`;
      } else if (sessionData?.data?.link) {
        paymentUrl = sessionData.data.link;
      } else if (sessionData?.link) {
        paymentUrl = sessionData.link;
      } else if (sessionData?.redirect_url) {
        paymentUrl = sessionData.redirect_url;
      } else if (sessionData?.url) {
        paymentUrl = sessionData.url;
      }

      if (!paymentUrl) throw new Error('No payment URL available from session data');

      // Store pending plan so billing page can charge card after DirectPay redirects back
      // Keyed by checkout session so two tabs cannot overwrite each other's selection.
      const pendingKey = response.body.orderId ? `dp_pending_plan:${response.body.orderId}` : 'dp_pending_plan';
      localStorage.setItem(pendingKey, JSON.stringify({ plan: effectivePlan, amount, ...(checkoutOptions.seats ? { seats: checkoutOptions.seats, period: planTerm } : {}) }));
      window.location.href = paymentUrl;
    } catch (error: any) {
      setDirectPayLoading(false);
      setCheckoutPlan(null);
      const errorMessage = error?.message || 'Failed to initialize DirectPay checkout';
      setDirectPayError(errorMessage);
      message.error(errorMessage);
      logger.error('Error initializing DirectPay checkout', error);
    }
  };

  const handleRemoveSavedCard = async () => {
    if (!savedCardFailed) return;
    try {
      setRemovingCard(true);
      await billingApiService.deleteCard(savedCardFailed.card_id);
      setSavedCardFailed(null);
      setDirectPayError(null);
      message.info('Saved card removed. You can now add a new card.');
    } catch {
      message.error('Failed to remove card. Please contact support.');
    } finally {
      setRemovingCard(false);
    }
  };

  const handleUpgradeNow = async (e: React.MouseEvent, planKey: 'pro' | 'startup') => {
    e.stopPropagation();
    handlePlanSelect(planKey);
    setCheckoutPlan(planKey);
    const valid = planKey === 'pro' ? hasValidProPricing : hasValidPricing;
    if (valid) {
      await initializeDirectPayCheckout(planKey);
    } else {
      window.open('mailto:sales@worklenz.com', '_blank');
    }
    setCheckoutPlan(null);
  };

  return (
    <div className="upgrade-plans">
      <Typography.Title level={2} style={{ textAlign: 'center' as const, marginBottom: '2rem' }}>
        {t('modalTitle')}
      </Typography.Title>

      {lkrPricingLoading && (
        <Typography.Paragraph style={{ marginBottom: '1rem' }}>
          {t('loadingPricing', { defaultValue: 'Loading pricing...' })}
        </Typography.Paragraph>
      )}

      {lkrPricingError && (
        <Typography.Paragraph type="danger" style={{ marginBottom: '1rem' }}>
          {t('pricingError', { defaultValue: lkrPricingError })}
        </Typography.Paragraph>
      )}

      {directPayError && (
        <Typography.Paragraph type="danger" style={{ marginBottom: savedCardFailed ? '0.5rem' : '1rem' }}>
          {directPayError}
        </Typography.Paragraph>
      )}

      {savedCardFailed && (
        <div style={{ marginBottom: '1rem' }}>
          <Button
            size="small"
            loading={removingCard}
            onClick={handleRemoveSavedCard}
          >
            Use a different card
          </Button>
        </div>
      )}

      {hasPerUserTier && hasUsageLoadFailed && (
        <Flex align="center" gap={8} wrap style={{ marginBottom: '1rem' }}>
          <Typography.Text type="danger">
            {tp('lkr.usageLoadFailed', {
              defaultValue: 'We could not load your active users, so checkout is unavailable.',
            })}
          </Typography.Text>
          <Button size="small" onClick={() => dispatch(fetchBillingInfo())}>
            {tp('retryOffer', { defaultValue: 'Try again' })}
          </Button>
        </Flex>
      )}

      {hasPerUserTier && (
        <Flex justify="center" align="center" gap={24} wrap style={{ marginBottom: '1.5rem' }}>
          {isYearlyAvailable && (
            <Segmented<BillingPeriod>
              aria-label={tp('billingPeriod', { defaultValue: 'Billing period' })}
              value={planTerm}
              onChange={setPeriod}
              options={[
                { label: tp('monthly', { defaultValue: 'Monthly' }), value: 'month' },
                { label: tp('annual', { defaultValue: 'Annual' }), value: 'year' },
              ]}
            />
          )}
          <Flex align="center" gap={8} wrap>
            <Typography.Text id="lkr-seats-label">
              {tp('seats', { defaultValue: 'Users' })}
            </Typography.Text>
            <SeatStepper
              value={seats}
              min={activeUsers}
              max={Math.max(10000, activeUsers)}
              labelId="lkr-seats-label"
              onChange={next => {
                setSeatsEdited(true);
                setSeats(next);
              }}
            />
            <Typography.Text type="secondary">
              {tp('seatsHelp', {
                count: activeUsers,
                defaultValue: 'Minimum {{count}} (your current active users)',
              })}
            </Typography.Text>
          </Flex>
        </Flex>
      )}

      <Row justify="center" gutter={[24, 32]}>
        {/* Free Plan */}
        {!hasLtdCodes && (
          <Col xs={24} sm={20} md={8} lg={8} xl={8} style={{ minWidth: 260, maxWidth: 320 }}>
            <Card
              hoverable
              style={getCardStyle(isPlanSelected('free'))}
              onClick={() => handlePlanSelect('free')}
              title={
                <div style={cardStyles.title}>
                  {plans.free.title}
                  {plans.free.tag && <Tag color="orange">{plans.free.tag}</Tag>}
                </div>
              }
              styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', padding: 0 } }}
            >
              <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ marginBottom: '16px' }}>
                    <Typography.Title level={1} style={cardStyles.price}>
                      {userCurrency} {plans.free.price}
                    </Typography.Title>
                    <Typography.Text type="secondary" style={cardStyles.subtitle}>/month</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: '14px', marginTop: '8px', display: 'block' }}>
                      {plans.free.tagline}
                    </Typography.Text>
                  </div>
                  <div style={cardStyles.featuresContainer}>
                    {plans.free.features.map((f, index) => renderFeature(f, index))}
                  </div>
                </div>
                <div style={{ marginTop: 'auto', paddingTop: '20px', textAlign: 'center' as const }}>
                  <Button
                    type="primary"
                    size="large"
                    loading={switchingToFreePlan}
                    onClick={(e) => { e.stopPropagation(); switchToFreePlan(); }}
                    style={{ width: '100%' }}
                  >
                    {t('switchToFreePlan')}
                  </Button>
                </div>
              </div>
            </Card>
          </Col>
        )}

        {/* Pro Plan */}
        <Col xs={24} sm={20} md={8} lg={8} xl={8} style={{ minWidth: 260, maxWidth: 320 }}>
          <Card
            hoverable
            style={getCardStyle(isPlanSelected('pro'))}
            onClick={() => handlePlanSelect('pro')}
            title={
              <div style={cardStyles.title}>
                {plans.pro.title}
                <Tag color="blue">{plans.pro.tag}</Tag>
              </div>
            }
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', padding: 0 } }}
          >
            <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1 }}>
              <div style={{ flex: 1 }}>
                <div style={{ marginBottom: '16px' }}>
                  {hasValidProPricing ? (
                    renderPrice('pro', plans.pro.tagline)
                  ) : (
                    <div style={{ textAlign: 'center' as const }}>
                      <Typography.Title level={3} style={{ margin: 0, color: '#8c8c8c' }}>Contact Sales</Typography.Title>
                      <Typography.Text type="secondary" style={{ fontSize: '14px' }}>Custom pricing available</Typography.Text>
                    </div>
                  )}
                </div>
                <div style={cardStyles.featuresContainer}>
                  {plans.pro.features.map((f, index) => renderFeature(f, index))}
                </div>
              </div>
              <div style={{ marginTop: 'auto', paddingTop: '20px', textAlign: 'center' as const }}>
                <Button
                  type="primary"
                  size="large"
                  loading={directPayLoading && checkoutPlan === 'pro'}
                  disabled={isAwaitingUsage('pro')}
                  onClick={(e) => handleUpgradeNow(e, 'pro')}
                  style={{ width: '100%' }}
                >
                  {hasValidProPricing
                    ? t('upgradeNow', { defaultValue: 'Upgrade Now' })
                    : t('contactSales', { defaultValue: 'Contact Sales' })}
                </Button>
              </div>
            </div>
          </Card>
        </Col>

        {/* Business Plan */}
        <Col xs={24} sm={20} md={8} lg={8} xl={8} style={{ minWidth: 260, maxWidth: 320 }}>
          <Card
            hoverable
            style={getCardStyle(isPlanSelected('startup'))}
            onClick={() => handlePlanSelect('startup')}
            title={
              <div style={cardStyles.title}>
                {plans.startup.title}
                <Tag color="volcano">{plans.startup.tag}</Tag>
              </div>
            }
            styles={{ body: { display: 'flex', flexDirection: 'column', height: '100%', padding: 0 } }}
          >
            <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', height: '100%', flex: 1 }}>
              <div style={{ flex: 1 }}>
                <div style={{ marginBottom: '16px' }}>
                  {hasValidPricing ? (
                    renderPrice('startup', plans.startup.tagline)
                  ) : (
                    <div style={{ textAlign: 'center' as const }}>
                      <Typography.Title level={3} style={{ margin: 0, color: '#8c8c8c' }}>Contact Sales</Typography.Title>
                      <Typography.Text type="secondary" style={{ fontSize: '14px' }}>Custom pricing available</Typography.Text>
                    </div>
                  )}
                </div>
                <div style={cardStyles.featuresContainer}>
                  {plans.startup.features.map((f, index) => renderFeature(f, index))}
                </div>
              </div>
              <div style={{ marginTop: 'auto', paddingTop: '20px', textAlign: 'center' as const }}>
                <Button
                  type="primary"
                  size="large"
                  loading={directPayLoading && checkoutPlan === 'startup'}
                  disabled={isAwaitingUsage('startup')}
                  onClick={(e) => handleUpgradeNow(e, 'startup')}
                  style={{ width: '100%' }}
                >
                  {hasValidPricing
                    ? t('upgradeNow', { defaultValue: 'Upgrade Now' })
                    : t('contactSales', { defaultValue: 'Contact Sales' })}
                </Button>
              </div>
            </div>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default UpgradePlansLKR;
