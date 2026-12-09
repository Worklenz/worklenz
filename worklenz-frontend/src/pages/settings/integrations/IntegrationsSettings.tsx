import { Card, Button, Spin } from 'antd';
import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { RobotOutlined } from '@ant-design/icons';
import { getAddonSlotItems } from '@/addons/addon-slots';
import { SlackIntegration } from '@/components/settings/integrations/SlackIntegration';
import { GithubIntegrationCard } from '@/components/github/GithubIntegrationCard';
import {
  MSTeamsIcon,
  SlackIcon,
  GoogleDriveIcon,
  GoogleCalendarIcon,
} from '@/components/settings/integrations/IntegrationIcons';

interface IntegrationCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  available: boolean;
  actionLabel?: string;
  onAction?: () => void;
  children?: React.ReactNode;
}

function IntegrationCard({
  icon,
  title,
  description,
  available,
  actionLabel,
  onAction,
  children,
}: IntegrationCardProps) {
  const { t } = useTranslation('settings/integrations');

  if (available && children) {
    return <>{children}</>;
  }

  return (
    <Card
      className="text-center bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:shadow-lg transition-shadow duration-200"
      styles={{ body: { padding: '32px 24px', height: '100%' } }}
    >
      <div className="flex flex-col items-center justify-between h-full">
        {/* Icon */}
        <div className="text-6xl text-gray-400 dark:text-gray-500 mb-6">{icon}</div>

        {/* Content */}
        <div className="flex-1 flex flex-col justify-center">
          <h3 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4">{title}</h3>
          <p className="text-gray-600 dark:text-gray-400 text-sm leading-relaxed mb-8 max-w-sm mx-auto">
            {description}
          </p>
        </div>

        {/* Action Button */}
        <div className="w-full">
          {available ? (
            <Button
              type="primary"
              size="large"
              onClick={onAction}
              className="w-full h-12 text-base font-medium bg-blue-500 hover:bg-blue-600 border-blue-500 hover:border-blue-600"
            >
              {actionLabel || t('connect', { defaultValue: 'Connect' })}
            </Button>
          ) : (
            <Button disabled size="large" className="w-full h-12 text-base font-medium">
              {t('comingSoon', { defaultValue: 'Coming Soon' })}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function IntegrationsSettings() {
  const { t } = useTranslation('settings/integrations');
  const navigate = useNavigate();

  return (
    <div className="space-y-6">
      {/* Integration Cards Grid - Consistent Heights */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {/* Slack Integration - Active */}
        <IntegrationCard
          icon={<SlackIcon />}
          title={t('slack.title', { defaultValue: 'Slack' })}
          description={t('slack.description', {
            defaultValue:
              'Integrate Slack to receive real-time notifications, create tasks, and sync your team.',
          })}
          available={true}
        >
          <SlackIntegration />
        </IntegrationCard>

        {/* GitHub Integration - Active (software projects) */}
        <GithubIntegrationCard />

        {/* AI Assistants (MCP) - Active */}
        {import.meta.env.VITE_ENABLE_MCP === 'true' && (
          <IntegrationCard
            icon={<RobotOutlined className="text-blue-500" />}
            title={t('aiAssistants.title', { defaultValue: 'AI Assistants (MCP)' })}
            description={t('aiAssistants.description', {
              defaultValue:
                'Connect Claude, Cursor, and other MCP-compatible AI assistants and manage active workspace access.',
            })}
            available={true}
            actionLabel={t('manage', { defaultValue: 'Manage' })}
            onAction={() => navigate('/worklenz/settings/ai-assistants')}
          />
        )}

        {/* MS Teams Integration - Coming Soon */}
        <IntegrationCard
          icon={<MSTeamsIcon />}
          title={t('teams.title', { defaultValue: 'Microsoft Teams' })}
          description={t('teams.description', {
            defaultValue:
              'Integrate Microsoft Teams with your Worklenz team to receive real-time notifications, create tasks from Teams, and keep your team synchronized across both platforms.',
          })}
          available={false}
        />

        {/* Google Drive Integration - Coming Soon */}
        <IntegrationCard
          icon={<GoogleDriveIcon />}
          title={t('googleDrive.title', { defaultValue: 'Google Drive' })}
          description={t('googleDrive.description', {
            defaultValue:
              'Connect Google Drive to attach files, share documents, and collaborate seamlessly with your team on project deliverables.',
          })}
          available={false}
        />

        {/* Google Calendar Integration - Coming Soon */}
        <IntegrationCard
          icon={<GoogleCalendarIcon />}
          title={t('googleCalendar.title', { defaultValue: 'Google Calendar' })}
          description={t('googleCalendar.description', {
            defaultValue:
              'Sync your tasks and deadlines with Google Calendar to manage your schedule, set reminders, and never miss important project milestones.',
          })}
          available={false}
        />
      </div>
      {getAddonSlotItems('integrationSettings').map(({ key, component: Component }) =>
        Component ? (
          <Suspense key={key} fallback={<Spin aria-label={t('loading', { defaultValue: 'Loading' })} />}>
            <Component />
          </Suspense>
        ) : null
      )}
    </div>
  );
}

export default IntegrationsSettings;
