import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import type { ColumnsType } from 'antd/es/table';
import { ExportOutlined, LinkOutlined, PlusOutlined } from '@ant-design/icons';
import { Button, Flex, Progress, Typography, theme } from '@/shared/antd-imports';
import { useGetPortalProjectsQuery } from '@/api/client-portal/portal-projects-api';
import {
  ClientProjectStatusTag,
  PortalPagedTable,
  PortalProjectName,
  formatPortalDate,
  usePortalPaging,
} from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { PortalProject } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { portalPaths } from '../../portal-paths';
import { AssignProjectsToClientModal } from './AssignProjectsToClientModal';
import { ProjectAccessControl } from './ProjectAccessControl';
import { HUB_NS, projectAppPath } from './hub-helpers';

interface ProjectsTabProps {
  organizationId: string;
  organizationName: string;
  onNewProject: () => void;
}

/** This client's projects and how much of each the client can see. */
export const ProjectsTab = ({
  organizationId,
  organizationName,
  onNewProject,
}: ProjectsTabProps) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const paging = usePortalPaging();
  const isAdmin = useIsPortalAdmin();
  const [isAssigning, setIsAssigning] = useState(false);
  const query = useGetPortalProjectsQuery({
    organization_id: organizationId,
    page: paging.page,
    limit: paging.limit,
  });
  const list = query.currentData?.body;
  const none = <Typography.Text type="secondary">—</Typography.Text>;

  const columns: ColumnsType<PortalProject> = [
    {
      key: 'name',
      title: t('projects.columns.project', { defaultValue: 'Project' }),
      render: (_value, project) => (
        <div>
          <Link to={portalPaths.project(project.id)} style={{ color: token.colorText }}>
            <PortalProjectName
              name={project.name}
              color={project.color}
              fontSize={13}
              fontWeight={600}
            />
          </Link>
          <Link to={projectAppPath(project.id)} style={{ fontSize: 12 }}>
            {t('projects.openProject', { defaultValue: 'Open project' })}{' '}
            <ExportOutlined aria-hidden />
          </Link>
        </div>
      ),
    },
    {
      key: 'status',
      title: t('projects.columns.status', { defaultValue: 'Status' }),
      render: (_value, project) => <ClientProjectStatusTag status={project.status} />,
    },
    {
      key: 'phase',
      title: t('projects.columns.phase', { defaultValue: 'Phase' }),
      render: (_value, project) => project.phase ?? none,
    },
    {
      key: 'progress',
      title: t('projects.columns.progress', { defaultValue: 'Progress' }),
      width: 140,
      render: (_value, project) => (
        <Progress
          percent={project.progress}
          size="small"
          strokeColor={project.color || token.colorPrimary}
          aria-label={t('projects.progressLabel', {
            name: decodeHtmlEntities(project.name),
            defaultValue: 'Progress of {{name}}',
          })}
        />
      ),
    },
    {
      key: 'milestone',
      title: t('projects.columns.milestone', { defaultValue: 'Next milestone' }),
      render: (_value, project) =>
        project.next_milestone ? (
          <div>
            <div>{decodeHtmlEntities(project.next_milestone.name)}</div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatPortalDate(project.next_milestone.target_date, i18n.language)}
            </Typography.Text>
          </div>
        ) : (
          none
        ),
    },
    {
      key: 'users',
      title: t('projects.columns.users', { defaultValue: 'Client users' }),
      render: (_value, project) => project.active_client_users,
    },
    {
      key: 'access',
      title: t('projects.columns.access', { defaultValue: 'Client access' }),
      render: (_value, project) => <ProjectAccessControl project={project} />,
    },
    {
      key: 'manage',
      align: 'right',
      render: (_value, project) => (
        <Button size="small" onClick={() => navigate(portalPaths.project(project.id))}>
          {t('projects.manage', { defaultValue: 'Portal settings' })}
        </Button>
      ),
    },
  ];

  const actions = (
    <Flex gap={8} wrap="wrap">
      <Button size="small" icon={<LinkOutlined />} onClick={() => setIsAssigning(true)}>
        {t('projects.assign', { defaultValue: 'Assign project' })}
      </Button>
      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={onNewProject}>
        {t('projects.new', { defaultValue: 'New project' })}
      </Button>
    </Flex>
  );

  return (
    <Flex vertical gap={12}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Typography.Text strong style={{ fontSize: 14 }}>
          {t('projects.title', { defaultValue: 'Projects' })}
        </Typography.Text>
        {isAdmin && actions}
      </Flex>
      <PortalPagedTable<PortalProject>
        ariaLabel={t('projects.tableLabel', { defaultValue: 'Projects of this client' })}
        columns={columns}
        rows={list?.items ?? []}
        rowKey={project => project.id}
        total={list?.total ?? 0}
        paging={paging}
        loading={query.isLoading || (query.isFetching && !list)}
        isError={query.isError}
        onRetry={() => query.refetch()}
        emptyText={t('projects.empty', {
          name: organizationName,
          defaultValue: 'No projects for {{name}} yet.',
        })}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12.5 }}>
        {t('projects.accessHelp', {
          defaultValue:
            'Hidden keeps the project out of the client portal. View shows it there, with only the items you mark as client visible.',
        })}
      </Typography.Text>
      {isAssigning && (
        <AssignProjectsToClientModal
          organizationId={organizationId}
          organizationName={organizationName}
          onClose={() => setIsAssigning(false)}
        />
      )}
    </Flex>
  );
};
