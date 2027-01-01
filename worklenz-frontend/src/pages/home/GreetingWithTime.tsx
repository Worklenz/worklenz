import React from 'react';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { getUserSession } from '@/utils/session-helper';
import { getLanguageFromLocalStorage } from '@/utils/language-utils';
import { formatDate } from '@/utils/dateUtils';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useGetTaskStatsQuery } from '@/api/home-page/home-page.api.service';
import { useGetUserTimeLoggedSummaryQuery } from '@/api/home-page/user-activity.api.service';
import { theme } from '@/shared/antd-imports';

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const getTimeOfDay = (): 'morning' | 'afternoon' | 'evening' => {
  const h = dayjs().hour();
  if (h < 12) return 'morning';
  if (h < 16) return 'afternoon';
  return 'evening';
};

const TIME_META = {
  morning: {
    icon: '☀️',
  },
  afternoon: {
    icon: '🌤️',
  },
  evening: {
    icon: '🌅',
  },
};

const getGreetingLabel = (tod: 'morning' | 'afternoon' | 'evening'): string => {
  const lang = getLanguageFromLocalStorage();
  const map: Record<string, Record<string, string>> = {
    en: { morning: 'Good morning', afternoon: 'Good afternoon', evening: 'Good evening' },
    es: { morning: 'Buenos días', afternoon: 'Buenas tardes', evening: 'Buenas noches' },
    pt: { morning: 'Bom dia', afternoon: 'Boa tarde', evening: 'Boa noite' },
    de: { morning: 'Guten Morgen', afternoon: 'Guten Tag', evening: 'Guten Abend' },
    zh_cn: { morning: '早上好', afternoon: '下午好', evening: '晚上好' },
    pl: { morning: 'Dzień dobry', afternoon: 'Dzień dobry', evening: 'Dobry wieczór' },
    fr: { morning: 'Bonjour', afternoon: 'Bon après-midi', evening: 'Bonsoir' },
    it: { morning: 'Buongiorno', afternoon: 'Buon pomeriggio', evening: 'Buonasera' },
  };
  return (map[lang] || map.en)[tod] || map.en[tod];
};

const GreetingWithTime: React.FC = () => {
  const userDetails = getUserSession();
  const firstName   = userDetails?.name?.split(' ')[0] || '';
  const tod         = getTimeOfDay();
  const meta        = TIME_META[tod];
  const label       = getGreetingLabel(tod);
  const { token }   = theme.useToken();
  const { t }       = useTranslation('home');
  const groupBy     = useAppSelector(state => state.homePageReducer.homeTasksConfig.tasks_group_by);
  const { data: statsData } = useGetTaskStatsQuery({ group_by: groupBy, time_zone: TIME_ZONE });
  const { data: timeSummaryData } = useGetUserTimeLoggedSummaryQuery({
    period: 'week',
    time_zone: TIME_ZONE,
  });

  const completedThisWeek = statsData?.body?.completed_week ?? 0;
  const totalWeekSeconds =
    (timeSummaryData?.body?.billable_seconds ?? 0) +
    (timeSummaryData?.body?.non_billable_seconds ?? 0);
  const hoursLoggedThisWeek = Math.round((totalWeekSeconds / 3600) * 10) / 10;

  const dateStr = formatDate(dayjs(), 'dddd, MMMM D, YYYY');

  return (
    <div
      style={{
        padding: '4px 0',
        flex: 1,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ fontSize: 20, lineHeight: 1, flexShrink: 0 }}>{meta.icon}</span>
        <div>
          <div style={{
            fontSize: 11,
            color: token.colorTextSecondary,
            marginBottom: 2,
            letterSpacing: 0.2,
          }}>
            {dateStr}
          </div>
          <div style={{
            fontSize: 20,
            fontWeight: 600,
            letterSpacing: '-0.02em',
            lineHeight: 1.3,
            margin: '0 0 2px',
            color: token.colorText,
          }}>
            {label}, {firstName}
          </div>
          <div style={{
            fontSize: 12,
            color: token.colorTextSecondary,
          }}>
            {t('greeting.weeklyStatsSubtitle', {
              n: completedThisWeek,
              m: hoursLoggedThisWeek,
              defaultValue: '{{n}} tasks completed this week · {{m}} hours logged',
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default GreetingWithTime;
