import { Col, Flex, Row } from '@/shared/antd-imports';
import type { ClientWorkspaceOverview } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import type { HubTab } from '../workspace/workspace-helpers';
import { ClientSectionsPanel } from './ClientSectionsPanel';
import { KeyFigures } from './KeyFigures';
import { PortalStatusPanel } from './PortalStatusPanel';
import { ProjectsSummary } from './ProjectsSummary';
import { RecentActivity } from './RecentActivity';
import { WaitingPanel } from './WaitingPanel';
import type { BoardRowQuery } from './types';
import type { ClientPreview } from './useClientPreview';

interface OverviewTabProps {
  overview: ClientWorkspaceOverview;
  boardQuery: BoardRowQuery;
  preview: ClientPreview;
  onShare: () => void;
  onInvite: () => void;
  onOpenTab: (tab: HubTab) => void;
}

/** The client at a glance: figures, who has to act next, projects, history and portal access. */
export const OverviewTab = ({
  overview,
  boardQuery,
  preview,
  onShare,
  onInvite,
  onOpenTab,
}: OverviewTabProps) => {
  const { organization } = overview;
  const name = decodeHtmlEntities(organization.name);

  return (
    <Flex vertical gap={16}>
      <KeyFigures boardQuery={boardQuery} />
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={16}>
          <Flex vertical gap={16}>
            <WaitingPanel organizationId={organization.id} organizationName={name} />
            <ProjectsSummary
              organizationId={organization.id}
              organizationName={name}
              onOpenTab={onOpenTab}
            />
            <RecentActivity organizationId={organization.id} onOpenTab={onOpenTab} />
          </Flex>
        </Col>
        <Col xs={24} xl={8}>
          <Flex vertical gap={16}>
            <PortalStatusPanel
              overview={overview}
              preview={preview}
              onShare={onShare}
              onInvite={onInvite}
              onOpenTab={onOpenTab}
            />
            <ClientSectionsPanel organizationId={organization.id} />
          </Flex>
        </Col>
      </Row>
    </Flex>
  );
};
