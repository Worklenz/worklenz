import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Flex, Skeleton, Typography } from '@/shared/antd-imports';
import { useGetPortalProjectQuery } from '@/api/client-portal/portal-projects-api';
import { ProjectAccessControl } from '@/pages/client-portal/clients/hub/ProjectAccessControl';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { clientSharingChanged } from '@/features/project/project.slice';
import { ClientVisibilityModal } from './ClientVisibilityModal';

interface ClientVisibilityBarProps {
  projectId: string;
}

/**
 * Lets a project manager (or an Owner or Admin) show the project to its client or hide it, and choose which
 * items the client sees. The server checks that the caller manages this project.
 */
export const ClientVisibilityBar = ({ projectId }: ClientVisibilityBarProps) => {
  const { t } = useTranslation('project-view-members');
  const dispatch = useAppDispatch();
  const [isChoosing, setIsChoosing] = useState(false);
  const query = useGetPortalProjectQuery(projectId, { refetchOnMountOrArgChange: true });
  const project = query.data?.body;

  if (query.isLoading) return <Skeleton.Input active block size="small" style={{ marginBottom: 16 }} />;
  if (!project) {
    return (
      <Alert
        type="error"
        showIcon
        style={{ marginBottom: 16 }}
        message={t('clientPortal.visibility.loadFailed', {
          defaultValue: 'The client access of this project could not be loaded.',
        })}
        action={
          <Button size="small" onClick={() => query.refetch()}>
            {t('clientPortal.retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }

  return (
    <Flex align="center" gap={12} wrap="wrap" style={{ marginBottom: 16 }}>
      <Typography.Text strong>
        {t('clientPortal.visibility.label', { defaultValue: 'Client access' })}
      </Typography.Text>
      <ProjectAccessControl
        project={project}
        onChanged={enabled => dispatch(clientSharingChanged({ projectId, portalEnabled: enabled }))}
      />
      <Typography.Text type="secondary" style={{ flex: '1 1 260px' }}>
        {project.portal_enabled
          ? t('clientPortal.visibility.viewHint', {
              defaultValue: 'The client sees this project, with only the items you make visible.',
            })
          : t('clientPortal.visibility.hiddenHint', {
              defaultValue: 'The client does not see this project.',
            })}
      </Typography.Text>
      <Button onClick={() => setIsChoosing(true)}>
        {t('clientPortal.visibility.choose', { defaultValue: 'Choose what the client sees' })}
      </Button>
      <ClientVisibilityModal
        projectId={projectId}
        isProjectVisible={project.portal_enabled}
        sections={project.client_sections}
        open={isChoosing}
        onClose={() => setIsChoosing(false)}
        onShared={() => dispatch(clientSharingChanged({ projectId }))}
      />
    </Flex>
  );
};
