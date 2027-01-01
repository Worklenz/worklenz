import { useTranslation } from 'react-i18next';
import { Button, Card, Timeline, theme } from '@/shared/antd-imports';
import { useGetAuditLogQuery } from '@/api/client-portal/portal-workflow-api';
import { formatPortalDateTime } from '@/components/client-portal/v2';
import type { HubTab } from '../workspace/workspace-helpers';
import { HUB_NS } from './hub-helpers';
import { SectionState } from './SectionState';

interface RecentActivityProps {
  organizationId: string;
  onOpenTab: (tab: HubTab) => void;
}

export const RecentActivity = ({ organizationId, onOpenTab }: RecentActivityProps) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const query = useGetAuditLogQuery({ organization_id: organizationId, limit: 6 });
  const events = query.currentData?.body?.items ?? [];

  return (
    <Card
      size="small"
      title={t('recent.title', { defaultValue: 'Recent activity' })}
      extra={
        <Button type="link" size="small" onClick={() => onOpenTab('activity')}>
          {t('recent.all', { defaultValue: 'All activity' })}
        </Button>
      }
    >
      <SectionState
        isLoading={query.isLoading || (query.isFetching && !query.currentData)}
        isError={query.isError}
        isEmpty={events.length === 0}
        errorText={t('recent.error', { defaultValue: 'Recent activity could not be loaded.' })}
        emptyText={t('recent.empty', { defaultValue: 'No activity yet.' })}
        onRetry={() => query.refetch()}
      >
        <Timeline
          style={{ marginTop: 8 }}
          items={events.map(event => ({
            key: event.id,
            children: (
              <div>
                <div style={{ fontSize: 13 }}>
                  <strong>{event.actor}</strong> · {event.event}
                </div>
                <div style={{ fontSize: 12, color: token.colorTextSecondary }}>{event.target}</div>
                <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
                  {formatPortalDateTime(event.at, i18n.language)}
                </div>
              </div>
            ),
          }))}
        />
      </SectionState>
    </Card>
  );
};
