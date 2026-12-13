import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ExportOutlined } from '@ant-design/icons';
import { Button, Card, Flex, theme } from '@/shared/antd-imports';
import { useGetPortalProjectsQuery } from '@/api/client-portal/portal-projects-api';
import {
  ClientProjectStatusTag,
  PortalProjectName,
  formatPortalDate,
} from '@/components/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { portalPaths } from '../../portal-paths';
import type { HubTab } from '../workspace/workspace-helpers';
import { HUB_NS, projectAppPath } from './hub-helpers';
import { SectionState } from './SectionState';

const SUMMARY_SIZE = 4;

interface ProjectsSummaryProps {
  organizationId: string;
  organizationName: string;
  onOpenTab: (tab: HubTab) => void;
}

export const ProjectsSummary = ({
  organizationId,
  organizationName,
  onOpenTab,
}: ProjectsSummaryProps) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const query = useGetPortalProjectsQuery({
    organization_id: organizationId,
    page: 1,
    limit: SUMMARY_SIZE,
  });
  const projects = query.currentData?.body?.items ?? [];

  return (
    <Card
      size="small"
      title={t('projectsSummary.title', { defaultValue: 'Projects' })}
      extra={
        <Button type="link" size="small" onClick={() => onOpenTab('projects')}>
          {t('projectsSummary.all', { defaultValue: 'All projects' })}
        </Button>
      }
    >
      <SectionState
        isLoading={query.isLoading || (query.isFetching && !query.currentData)}
        isError={query.isError}
        isEmpty={projects.length === 0}
        errorText={t('projectsSummary.error', {
          defaultValue: 'The projects could not be loaded.',
        })}
        emptyText={t('projects.empty', {
          name: organizationName,
          defaultValue: 'No projects for {{name}} yet.',
        })}
        onRetry={() => query.refetch()}
      >
        <Flex vertical gap={12}>
          {projects.map(project => (
            <Flex key={project.id} justify="space-between" align="center" gap={12} wrap="wrap">
              <div style={{ minWidth: 0 }}>
                <Link to={portalPaths.project(project.id)} style={{ color: token.colorText }}>
                  <PortalProjectName
                    name={project.name}
                    color={project.color}
                    fontSize={13}
                    fontWeight={600}
                  />
                </Link>
                <Flex
                  gap={8}
                  wrap="wrap"
                  align="center"
                  style={{ fontSize: 12, color: token.colorTextSecondary }}
                >
                  <ClientProjectStatusTag status={project.status} />
                  <span>{`${project.progress}%`}</span>
                  {project.next_milestone && (
                    <span>
                      {t('projectsSummary.next', {
                        name: decodeHtmlEntities(project.next_milestone.name),
                        date:
                          formatPortalDate(project.next_milestone.target_date, i18n.language) ?? '',
                        defaultValue: 'Next: {{name}}, {{date}}',
                      })}
                    </span>
                  )}
                  <span>
                    {project.portal_enabled
                      ? t('projectsSummary.visible', { defaultValue: 'Visible in portal' })
                      : t('projectsSummary.hidden', { defaultValue: 'Hidden from portal' })}
                  </span>
                </Flex>
              </div>
              <Link to={projectAppPath(project.id)}>
                {t('projects.openProject', { defaultValue: 'Open project' })}{' '}
                <ExportOutlined aria-hidden />
              </Link>
            </Flex>
          ))}
        </Flex>
      </SectionState>
    </Card>
  );
};
