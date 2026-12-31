import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Badge, Breadcrumb, Button, Flex, Result, Tabs, message } from '@/shared/antd-imports';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { ClientPortalEventProps, MixpanelEvents } from '@/types/mixpanel-events.types';
import { openAddCompanyUserDrawer } from '@/features/clients-portal/clients/clients-slice';
import { useGetOrganizationOverviewQuery } from '@/api/client-portal/portal-access-api';
import { useGetClientBoardRowQuery } from '@/api/client-portal/portal-board-api';
import { useLinkProjectToClientMutation } from '@/api/client-portal/portal-projects-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import ClientDetailsDrawer from '@/components/client-portal/ClientDetailsDrawer';
import { PortalLoader, useClientOrganizationActions } from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import { CreateProjectModal } from '@/components/projects/create-project-modal/create-project-modal';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { portalPaths } from '../../portal-paths';
import { MessageClientModal } from '../../discussions/MessageClientModal';
import { ShareClientDialog } from '../../share/ShareClientDialog';
import {
  CLIENTS_PATH,
  DEFAULT_WORKSPACE_TAB,
  HubTab,
  parseWorkspaceTab,
} from '../workspace/workspace-helpers';
import { ActivityTab } from './ActivityTab';
import { ApprovalsTab } from './ApprovalsTab';
import { ChangeRequestsTab } from './ChangeRequestsTab';
import { HubHeader } from './HubHeader';
import { OverviewTab } from './OverviewTab';
import { PeopleTab } from './PeopleTab';
import { ProjectsTab } from './ProjectsTab';
import { QuotesInvoicesTab } from './QuotesInvoicesTab';
import { HUB_NS, newInvoicePath, newQuotePath } from './hub-helpers';
import { useClientPreview } from './useClientPreview';

/**
 * One page per client organization: who they are, who looks after them, who can sign in, what is
 * waiting on either side, and their projects, approvals, change requests, money and history.
 */
const ClientHubPage = () => {
  const { t } = useTranslation(HUB_NS);
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [isMessaging, setIsMessaging] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [linkProject] = useLinkProjectToClientMutation();

  const isAdmin = useIsPortalAdmin();
  const requestedTab = parseWorkspaceTab(searchParams.get('tab'));
  // Quotes and invoices are for Owners and Admins, so an account owner's old link opens Overview.
  const activeTab =
    requestedTab === 'quotes' && !isAdmin ? DEFAULT_WORKSPACE_TAB : requestedTab;

  const overviewQuery = useGetOrganizationOverviewQuery(id, { skip: !id });
  // `currentData` so that another client's figures never show while this one loads.
  const overview = overviewQuery.currentData?.body;
  const organization = overview?.organization;
  const name = decodeHtmlEntities(organization?.name);
  const boardQuery = useGetClientBoardRowQuery(id, { skip: !id });
  const preview = useClientPreview(id);

  // Count one view per opened client, once we know it exists.
  const trackedClientId = useRef<string | null>(null);
  useEffect(() => {
    if (!organization || trackedClientId.current === organization.id) return;
    trackedClientId.current = organization.id;

    const props: ClientPortalEventProps = {
      page: 'client_workspace',
      section: 'client_portal',
      source: activeTab,
    };
    trackMixpanelEvent(MixpanelEvents.CLIENT_PORTAL_CLIENT_VIEWED, props);
  }, [organization, activeTab, trackMixpanelEvent]);

  const goToTab = (tab: HubTab) =>
    setSearchParams(
      previous => {
        const next = new URLSearchParams(previous);
        if (tab === DEFAULT_WORKSPACE_TAB) next.delete('tab');
        else next.set('tab', tab);
        return next;
      },
      { replace: true }
    );

  // A deleted client has no page any more, so leave it for the list (where it can be restored).
  const { actions: organizationActions, modals: organizationModals } = useClientOrganizationActions(
    {
      onDeleted: () => navigate(CLIENTS_PATH, { replace: true }),
    }
  );

  const invitePerson = () => {
    if (organization)
      dispatch(openAddCompanyUserDrawer({ id: organization.id, name: organization.name }));
  };

  // The create dialog has no client field to preset, so the new project is linked right after.
  const addProjectToClient = async (projectId: string) => {
    try {
      await linkProject({ projectId, organizationId: id }).unwrap();
      message.success(
        t('newProject.linked', {
          name,
          defaultValue: 'Project created for {{name}}. Set it to View to share it.',
        })
      );
      goToTab('projects');
    } catch (error) {
      message.error(
        getPortalErrorMessage(
          error,
          t('newProject.linkFailed', {
            defaultValue:
              'The project was created but could not be added to this client. Use "Assign project" on the Projects tab.',
          })
        )
      );
    }
  };

  // A failed refetch keeps the last result, so a client deleted meanwhile still has an overview.
  const isNotFound = (overviewQuery.error as { status?: number } | undefined)?.status === 404;

  const breadcrumb = (
    <Breadcrumb
      style={{ marginBottom: 12 }}
      items={[
        {
          title: (
            <Link to={CLIENTS_PATH}>{t('breadcrumb.clients', { defaultValue: 'Clients' })}</Link>
          ),
        },
        ...(organization ? [{ title: name }] : []),
      ]}
    />
  );

  if (isNotFound || !overview || !organization) {
    if (overviewQuery.isLoading || overviewQuery.isFetching) {
      return (
        <div aria-busy="true">
          {breadcrumb}
          <PortalLoader />
        </div>
      );
    }

    return (
      <div>
        {breadcrumb}
        <Result
          status={isNotFound ? '404' : 'error'}
          title={
            isNotFound
              ? t('errors.notFoundTitle', { defaultValue: 'Client not found' })
              : t('errors.loadTitle', { defaultValue: 'Could not load this client' })
          }
          subTitle={
            isNotFound
              ? t('errors.notFoundDescription', {
                  defaultValue: 'It may have been removed, or the link is wrong.',
                })
              : t('errors.loadDescription', { defaultValue: 'Please try again.' })
          }
          extra={
            <Flex gap={8} justify="center" wrap="wrap">
              {!isNotFound && (
                <Button type="primary" onClick={() => overviewQuery.refetch()}>
                  {t('retry', { defaultValue: 'Retry' })}
                </Button>
              )}
              <Button
                type={isNotFound ? 'primary' : 'default'}
                onClick={() => navigate(CLIENTS_PATH)}
              >
                {t('errors.backToClients', { defaultValue: 'Back to clients' })}
              </Button>
            </Flex>
          }
        />
      </div>
    );
  }

  const awaitingApprovals = overview.needs_attention.filter(
    item => item.kind === 'approval_awaiting'
  ).length;
  const needsReview = overview.needs_attention.filter(
    item => item.kind === 'change_request_review'
  ).length;

  const tabLabel = (label: string, count = 0) =>
    count > 0 ? (
      <span>
        {label} <Badge count={count} size="small" />
      </span>
    ) : (
      label
    );

  const tabItems: Array<{ key: HubTab; label: React.ReactNode; children: React.ReactNode }> = [
    {
      key: 'overview',
      label: t('tabs.overview', { defaultValue: 'Overview' }),
      children: (
        <OverviewTab
          overview={overview}
          boardQuery={boardQuery}
          preview={preview}
          onShare={() => setIsSharing(true)}
          onInvite={invitePerson}
          onOpenTab={goToTab}
        />
      ),
    },
    {
      key: 'projects',
      label: t('tabs.projects', { defaultValue: 'Projects' }),
      children: (
        <ProjectsTab
          organizationId={id}
          organizationName={name}
          onNewProject={() => setIsCreatingProject(true)}
        />
      ),
    },
    {
      key: 'approvals',
      label: tabLabel(t('tabs.approvals', { defaultValue: 'Approvals' }), awaitingApprovals),
      children: <ApprovalsTab organizationId={id} organizationName={name} />,
    },
    {
      key: 'change-requests',
      label: tabLabel(t('tabs.changeRequests', { defaultValue: 'Change requests' }), needsReview),
      children: <ChangeRequestsTab organizationId={id} organizationName={name} />,
    },
    ...(isAdmin
      ? [
          {
            key: 'quotes' as const,
            label: t('tabs.quotes', { defaultValue: 'Quotes and invoices' }),
            children: (
              <QuotesInvoicesTab
                organizationId={id}
                organizationName={name}
                portalAccess={organization.portal_access}
                onOpenTab={goToTab}
              />
            ),
          },
        ]
      : []),
    {
      key: 'people',
      label: t('tabs.people', { defaultValue: 'People' }),
      children: (
        <PeopleTab
          organizationId={id}
          organizationName={name}
          onShare={() => setIsSharing(true)}
          onInvite={invitePerson}
        />
      ),
    },
    {
      key: 'activity',
      label: t('tabs.activity', { defaultValue: 'Activity' }),
      children: <ActivityTab organizationId={id} organizationName={name} />,
    },
  ];

  return (
    <div style={{ maxWidth: '100%', minWidth: 0 }}>
      {breadcrumb}
      <HubHeader
        organization={organization}
        boardQuery={boardQuery}
        preview={preview}
        organizationActions={organizationActions}
        onShare={() => setIsSharing(true)}
        onMessage={() => setIsMessaging(true)}
        onNew={kind => {
          switch (kind) {
            case 'project':
              setIsCreatingProject(true);
              break;
            case 'quote':
              navigate(newQuotePath(id));
              break;
            case 'invoice':
              navigate(newInvoicePath(id));
              break;
            case 'approval':
              navigate(portalPaths.newApproval({ organizationId: id }));
              break;
            case 'person':
              invitePerson();
          }
        }}
      />

      <Tabs
        activeKey={activeTab}
        onChange={key => goToTab(parseWorkspaceTab(key))}
        items={tabItems}
        destroyOnHidden
      />

      {isSharing && (
        <ShareClientDialog
          open
          onClose={() => setIsSharing(false)}
          organizationId={id}
          organizationName={organization.name}
        />
      )}
      {isMessaging && (
        <MessageClientModal target={{ organizationId: id }} onClose={() => setIsMessaging(false)} />
      )}
      {isCreatingProject && (
        <CreateProjectModal
          open
          onClose={() => setIsCreatingProject(false)}
          onProjectCreated={projectId => void addProjectToClient(projectId)}
        />
      )}
      {organizationModals}
      {/* "Edit client" in the header menu opens this. */}
      {isAdmin && createPortal(<ClientDetailsDrawer />, document.body)}
    </div>
  );
};

export default ClientHubPage;
