import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ClockCircleOutlined,
  LinkOutlined,
  LockOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { theme } from '@/shared/antd-imports';
import { SectionCard } from './SectionCard';

interface SignInFact {
  key: string;
  titleDefault: string;
  descriptionDefault: string;
  icon: React.ReactNode;
}

const SIGN_IN_FACTS: SignInFact[] = [
  {
    key: 'signIn.facts.noPasswords',
    titleDefault: 'No passwords',
    descriptionDefault: 'There are no passwords to set, store, or reset.',
    icon: <LockOutlined aria-hidden />,
  },
  {
    key: 'signIn.facts.emailCode',
    titleDefault: 'Email code sign-in',
    descriptionDefault:
      'Clients sign in with a 6-digit code sent to their email address. It works once and expires after 10 minutes. Only people you, or a Client Admin you allow, have added can receive a code.',
    icon: <MailOutlined aria-hidden />,
  },
  {
    key: 'signIn.facts.sharedLinks',
    titleDefault: 'Shared links',
    descriptionDefault:
      'Shared links last 24 hours, work once, and belong to one person. First-time contacts sign in once with an email code before a shared link opens.',
    icon: <LinkOutlined aria-hidden />,
  },
  {
    key: 'signIn.facts.deviceSessions',
    titleDefault: 'Device sessions',
    descriptionDefault:
      'Devices stay signed in for 30 days from last use and can be signed out at any time.',
    icon: <ClockCircleOutlined aria-hidden />,
  },
  {
    key: 'signIn.facts.stepUp',
    titleDefault: 'Extra check for sensitive actions',
    descriptionDefault:
      'Payments and account changes from a shared link need an email code. Approving an item from a shared link stays allowed.',
    icon: <SafetyCertificateOutlined aria-hidden />,
  },
];

export const SignInSection: React.FC = () => {
  const { t } = useTranslation('client-portal-v2-settings');
  const { token } = theme.useToken();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <SectionCard
        title={t('signIn.title', { defaultValue: 'How clients sign in' })}
        description={t('signIn.description', {
          defaultValue: 'Information only. Every client signs in the same way.',
        })}
      >
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {SIGN_IN_FACTS.map((fact, index) => (
            <li
              key={fact.key}
              style={{
                display: 'flex',
                gap: 12,
                padding: '12px 0',
                borderBottom:
                  index === SIGN_IN_FACTS.length - 1
                    ? 'none'
                    : `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <span
                style={{
                  color: token.colorPrimary,
                  fontSize: 16,
                  lineHeight: 1.5,
                  flexShrink: 0,
                }}
              >
                {fact.icon}
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: token.colorText }}>
                  {t(`${fact.key}.title`, { defaultValue: fact.titleDefault })}
                </div>
                <div style={{ fontSize: 12.5, color: token.colorTextSecondary, marginTop: 2 }}>
                  {t(`${fact.key}.description`, { defaultValue: fact.descriptionDefault })}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </SectionCard>
    </div>
  );
};

export default SignInSection;
