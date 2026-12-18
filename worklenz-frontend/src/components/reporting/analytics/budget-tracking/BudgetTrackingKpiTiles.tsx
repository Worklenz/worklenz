import React from 'react';
import { useTranslation } from 'react-i18next';
import { theme } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import {
  isRemainingNegative,
  moneyLines,
  overBudgetCurrencies,
  type BudgetTotals,
} from '@/lib/reporting/budget-tracking-totals';
import { MetricCalcHint } from '../MetricCalcHint';
import './budget-tracking-kpi-tiles.css';

interface BudgetTrackingKpiTilesProps {
  totals: BudgetTotals;
  totals: BudgetTotals;
}

const TONES = {
  budget: '#1890ff',
  spent: '#722ed1',
  remaining: '#52c41a',
  over: '#ff4d4f',
  ok: '#52c41a',
} as const;

export const BudgetTrackingKpiTiles: React.FC<BudgetTrackingKpiTilesProps> = ({
  totals,
  totals,
}) => {
  const kpis = totals.kpis;
  const money = (field: 'total_budget' | 'spent' | 'remaining'): string[] =>
    moneyLines(totals, field);
  const remainingNegative = isRemainingNegative(totals);
  const multi = totals.mode === 'per-currency';
  const { t } = useTranslation('reporting-analytics');
  const { token } = theme.useToken();
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const isDark = themeMode === 'dark';
  const borderColor = isDark ? '#303030' : '#f0f0f0';
  const muted = token.colorTextSecondary;

  const tiles = [
    {
      key: 'budget',
      label: t('btStatTotalBudget', { defaultValue: 'Total budget' }),
      value: money('total_budget'),
      value: money('total_budget'),
      sub: t('btStatTotalBudgetSub', { defaultValue: 'across projects with a budget' }),
      tone: TONES.budget,
      tooltip: t('btCalcTotalBudget', {
        defaultValue: 'Sum of project budgets for all selected projects that have a budget set.',
      }),
    },
    {
      key: 'spent',
      label: t('btStatSpent', { defaultValue: 'Spent' }),
      value: money('spent'),
      sub: multi
        ? t('btStatPerCurrencySub', { defaultValue: 'per currency, not converted' })
        : t('btStatSpentSub', {
            defaultValue: '{{pct}}% utilized',
            pct: kpis.utilization_pct,
          }),
      value: money('spent'),
      sub: multi
        ? t('btStatPerCurrencySub', { defaultValue: 'per currency, not converted' })
        : t('btStatSpentSub', {
            defaultValue: '{{pct}}% utilized',
            pct: kpis.utilization_pct,
          }),
      tone: TONES.spent,
      tooltip: t('btCalcSpent', {
        defaultValue:
          'Sum of task fixed costs plus logged time cost (hours × rate) across selected projects.',
      }),
    },
    {
      key: 'remaining',
      label: t('btStatRemaining', { defaultValue: 'Remaining' }),
      value: money('remaining'),
      sub: remainingNegative
        ? multi
          ? t('btStatRemainingOverCurrenciesSub', {
              defaultValue: 'over budget in {{currencies}}',
              currencies: overBudgetCurrencies(totals).join(', '),
            })
          : t('btStatRemainingOverSub', { defaultValue: 'over budget overall' })
        : t('btStatRemainingSub', { defaultValue: 'budget left' }),
      tone: remainingNegative ? TONES.over : TONES.remaining,
      tooltip: t('btCalcRemaining', {
        defaultValue: 'Total budget − spent. Negative means overall spend exceeds budget.',
      }),
    },
    {
      key: 'over',
      label: t('btStatOverBudget', { defaultValue: 'Over budget' }),
      value: [String(kpis.over_budget_count)],
      value: [String(kpis.over_budget_count)],
      sub:
        kpis.over_budget_count > 0
          ? t('btStatOverBudgetSub', { defaultValue: 'projects over budget' })
          : t('btStatWithinBudgetSub', { defaultValue: 'all within budget' }),
      tone: kpis.over_budget_count > 0 ? TONES.over : TONES.ok,
      tooltip: t('btCalcOverBudget', {
        defaultValue: 'Number of selected projects where spent is greater than the project budget.',
      }),
    },
  ];

  return (
    <div className="bt-kpi-tiles">
      {tiles.map(tile => (
        <div
          key={tile.key}
          className="bt-kpi-tile"
          style={{
            borderColor,
            background: token.colorBgContainer,
            color: token.colorText,
          }}
        >
          <div className="bt-kpi-tile__label" style={{ color: muted }}>
            <span className="bt-kpi-tile__dot" style={{ background: tile.tone }} />
            <span>{tile.label}</span>
            <MetricCalcHint title={tile.tooltip} color={muted} />
          </div>
          <div className="bt-kpi-tile__value" style={{ color: tile.tone }}>
            {tile.value.map(line => (
              <div key={line}>{line}</div>
            ))}
            {tile.value.map(line => (
              <div key={line}>{line}</div>
            ))}
          </div>
          <div className="bt-kpi-tile__sub" style={{ color: muted }}>
            {tile.sub}
          </div>
        </div>
      ))}
    </div>
  );
};
