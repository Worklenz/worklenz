import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Flex, Typography } from 'antd';
import { Tag } from '@/shared/ui/tag';
import { getAddonSlotItems } from '@/addons/addon-slots';
import { IntegrationCenter } from '@/components/integration-center/IntegrationCenter';
import type { IntegrationSourceDefinition } from '@/components/integration-center/integration-center.types';
import { SlackSource } from '@/components/integration-center/sources/SlackSource';
import { GithubSource } from '@/components/integration-center/sources/GithubSource';
import { McpSource } from '@/components/integration-center/sources/McpSource';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_integrations_settings_visit } from '@/shared/worklenz-analytics-events';
import { ISUBSCRIPTION_TYPE } from '@/shared/constants';

interface IntegrationsSettingsProps {
  projectId?: string;
  hideTitle?: boolean;
  projectName?: string;
  onClose?: () => void;
  /** Entry to open first. Settings otherwise reads it from an OAuth redirect. */
  initialSelectedId?: string;
}

/** Entry to open first after an OAuth redirect back to this page. */
function getRedirectSelection() {
  const params = new URLSearchParams(window.location.search);
  if (params.has('slack')) return 'slack';
  if (params.has('github')) return 'github';
  return params.get('connected') ?? undefined;
}

function IntegrationsSettings({
  projectId,
  projectName,
  onClose,
  hideTitle = false,
  initialSelectedId: requestedSelectedId,
}: IntegrationsSettingsProps) {
  const { t } = useTranslation('settings/integrations');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const session = useAuthService().getCurrentSession();

  useEffect(() => {
    if (!projectId) {
      trackMixpanelEvent(evt_integrations_settings_visit);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isSelfHosted =
    session?.deployment_mode === 'self_hosted' ||
    session?.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED;
  // MCP connections belong to a user and hosted MCP is cloud only.
  const isMcpAvailable = !projectId && !isSelfHosted;

  const sources = useMemo<IntegrationSourceDefinition[]>(
    () => [
      { key: 'slack', component: SlackSource },
      { key: 'github', component: GithubSource },
      ...(isMcpAvailable ? [{ key: 'mcp', component: McpSource }] : []),
      ...getAddonSlotItems('integrationSettings').flatMap(item =>
        item.component ? [{ key: item.key, component: item.component }] : []
      ),
    ],
    [isMcpAvailable]
  );
  const initialSelectedId = useMemo(
    () => requestedSelectedId ?? (projectId ? undefined : getRedirectSelection()),
    [projectId, requestedSelectedId]
  );

  return (
    <div className="space-y-4">
      {!hideTitle && (
        <div>
          <Flex align="center" gap={8} wrap>
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t('center.title', { defaultValue: 'Integration Center' })}
            </Typography.Title>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {t('center.betaTag', { defaultValue: 'BETA' })}
            </Tag>
          </Flex>
          <Typography.Text type="secondary">
            {t('center.manageDescription', {
              defaultValue: 'Manage Slack, GitHub, and your connected integrations.',
            })}
          </Typography.Text>
        </div>
      )}
      <IntegrationCenter
        scope={projectId ? 'project' : 'team'}
        sources={sources}
        projectId={projectId}
        projectName={projectName}
        onClose={onClose}
        initialSelectedId={initialSelectedId}
      />
    </div>
  );
}

export default IntegrationsSettings;
