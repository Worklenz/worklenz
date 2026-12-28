import { useNavigate } from 'react-router-dom';
import { useGetPreviewUsersQuery } from '@/api/client-portal/portal-workflow-api';
import { portalPaths } from '../../portal-paths';

export interface ClientPreview {
  /** False until someone at this client has a shared project to look at. */
  canPreview: boolean;
  open: () => void;
}

/** "Preview as client": opens the preview page scoped to this client's own people. */
export const useClientPreview = (organizationId: string): ClientPreview => {
  const navigate = useNavigate();
  const users = useGetPreviewUsersQuery();

  // The preview-users list only holds people who have at least one shared project.
  const canPreview =
    users.data?.body?.users.some(user => user.organization_id === organizationId) ?? false;

  return {
    canPreview,
    open: () => {
      if (canPreview) navigate(`${portalPaths.preview}?client=${organizationId}`);
    },
  };
};
