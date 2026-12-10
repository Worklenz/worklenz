import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Flex, List, Tag, Typography, theme } from '@/shared/antd-imports';
import { organizationJoinApiService } from '@/api/onboarding/organization-join.api.service';
import { IDiscoverableOrganization } from '@/types/onboarding/organization-join.types';
import logger from '@/utils/errorLogger';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_join_request_sent } from '@/shared/worklenz-analytics-events';

interface JoinOrganizationStepProps {
  /** Called once discovery resolves: true when the card should be shown instead of the wizard. */
  onDiscovered: (hasOrganizations: boolean) => void;
  /** User chose to continue with the normal "create a workspace" wizard. */
  onCreateOwn: () => void;
  /** Whether the card is currently being shown (set by the parent). */
  isActive: boolean;
}

export const JoinOrganizationStep: React.FC<JoinOrganizationStepProps> = ({
  onDiscovered,
  onCreateOwn,
  isActive,
}) => {
  const { t } = useTranslation('account-setup');
  const { token } = theme.useToken();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [organizations, setOrganizations] = useState<IDiscoverableOrganization[]>([]);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    const discover = async () => {
      try {
        const res = await organizationJoinApiService.discover();
        const list = res.done && res.body?.email_verified ? (res.body.organizations ?? []) : [];
        if (isCancelled) return;
        setOrganizations(list);
        onDiscovered(list.length > 0);
      } catch (error) {
        // Discovery is best-effort: fail silently and show the normal wizard.
        logger.error('Failed to discover organizations', error);
        if (!isCancelled) onDiscovered(false);
      }
    };
    void discover();
    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRequest = async (organizationId: string) => {
    setSubmittingId(organizationId);
    setErrorMessage(null);
    try {
      const res = await organizationJoinApiService.requestToJoin({
        organization_id: organizationId,
      });
      if (res.done) {
        trackMixpanelEvent(evt_join_request_sent);
        setSuccessMessage(
          t('joinRequestSent', { defaultValue: 'Request sent. An admin will review it.' })
        );
        setOrganizations(prev =>
          prev.map(org =>
            org.organization_id === organizationId ? { ...org, request_pending: true } : org
          )
        );
      } else {
        const code = (res.body as { code?: string } | null)?.code;
        const refusals: Record<string, string> = {
          NOT_AVAILABLE: t('joinNotAvailable', {
            defaultValue: 'This workspace is not available for your email address.',
          }),
          RECENTLY_DECLINED: t('joinRecentlyDeclined', {
            defaultValue: 'Your last request was declined. You can ask again in a few days.',
          }),
        };
        setErrorMessage(
          (code && refusals[code]) ||
            t('joinRequestFailed', {
              defaultValue: 'Could not send your request. Please try again.',
            })
        );
      }
    } catch (error) {
      logger.error('Failed to send join request', error);
      setErrorMessage(
        t('joinRequestFailed', { defaultValue: 'Could not send your request. Please try again.' })
      );
    } finally {
      setSubmittingId(null);
    }
  };

  if (!isActive || organizations.length === 0) return null;

  return (
    <Card
      style={{ background: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      aria-label={t('joinTeamTitle', { defaultValue: 'Your colleagues are already on Worklenz' })}
    >
      <Flex vertical gap={16}>
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t('joinTeamTitle', { defaultValue: 'Your colleagues are already on Worklenz' })}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('joinTeamSubtitle', {
              defaultValue: 'Ask to join an existing workspace for your email domain.',
            })}
          </Typography.Text>
        </div>

        {successMessage && (
          <Alert
            type="success"
            showIcon
            message={successMessage}
            description={t('joinRequestSentHint', {
              defaultValue: 'You can continue by creating your own workspace in the meantime.',
            })}
          />
        )}
        {errorMessage && <Alert type="error" showIcon message={errorMessage} />}

        <List
          dataSource={organizations}
          renderItem={org => (
            <List.Item
              key={org.organization_id}
              actions={[
                org.request_declined ? (
                  <Tag key="declined">
                    {t('joinRequestDeclined', { defaultValue: 'Request declined' })}
                  </Tag>
                ) : org.request_pending ? (
                  <Tag key="pending" color="processing">
                    {t('joinRequestPending', { defaultValue: 'Request pending' })}
                  </Tag>
                ) : (
                  <Button
                    key="request"
                    type="primary"
                    loading={submittingId === org.organization_id}
                    disabled={submittingId !== null}
                    onClick={() => handleRequest(org.organization_id)}
                  >
                    {t('requestToJoin', { defaultValue: 'Request to join' })}
                  </Button>
                ),
              ]}
            >
              <List.Item.Meta
                title={org.organization_name}
                description={t('joinMemberCount', {
                  count: org.member_count,
                  defaultValue_one: '{{count}} member',
                  defaultValue_other: '{{count}} members',
                  defaultValue: '{{count}} members',
                })}
              />
            </List.Item>
          )}
        />

        <Button onClick={onCreateOwn}>
          {t('createNewWorkspaceInstead', { defaultValue: 'Create a new workspace instead' })}
        </Button>
      </Flex>
    </Card>
  );
};
