import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Space, Spin } from '@/shared/antd-imports';
import { PlanTrialApiService } from '@/api/admin-center/plan-trial.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';

export function LtdBusinessTrial() {
  const { t } = useTranslation('common');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [state, setState] = useState<'loading' | 'eligible' | 'hidden' | 'starting' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    PlanTrialApiService.checkBusinessTrialEligibility().then(response => {
      if (active) setState(response.done ? (response.body?.can_start_trial ? 'eligible' : 'hidden') : 'error');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [attempt]);

  async function startTrial() {
    setState('starting');
    try {
      const response = await PlanTrialApiService.startBusinessTrial();
      if (!response.done) {
        setState('error');
        return;
      }
      trackMixpanelEvent('ltd_business_trial_started', { source: 'billing_card' });
      window.location.reload();
    } catch {
      setState('error');
    }
  }

  if (state === 'hidden') return null;
  if (state === 'loading') return <Spin size="small" />;
  if (state === 'error') return (
    <Alert type="warning" showIcon message={t('trialRequestFailed', { defaultValue: 'Unable to confirm your trial status.' })}
      action={<Button onClick={() => { setState('loading'); setAttempt(value => value + 1); }}>
        {t('retry', { defaultValue: 'Try again' })}
      </Button>} />
  );
  return (
    <Space wrap>
      <Button type="primary" loading={state === 'starting'} onClick={startTrial}>
        {t('ltdBusinessTrial', { defaultValue: 'Try Business free for 14 days' })}
      </Button>
    </Space>
  );
}
