import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import {
  getProject,
  clearProjectAccessForId,
  setStatusCategoryOrder,
} from '@/features/project/project.slice';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import alertService from '@/services/alerts/alertService';
import { message } from '@/shared/antd-imports';
import { SocketEvents } from '@/shared/socket-events';
import { useSocket } from '@/socket/socketContext';
import type { IStatusCategoryOrderChangedEvent } from '@/types/project/status-category-order.types';

export interface UseProjectSocketEventsOptions {
  projectId: string | undefined;
  currentUserId: string | undefined;
}

export const useProjectSocketEvents = ({
  projectId,
  currentUserId,
}: UseProjectSocketEventsOptions): void => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('project-view');
  const { socket } = useSocket();

  useEffect(() => {
    if (!socket || !projectId) {
      return;
    }

    const joinPayload = {
      type: 'join',
      id: projectId,
    };
    const leavePayload = {
      type: 'leave',
      id: projectId,
    };

    socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), joinPayload);
    const handleReconnect = () => {
      socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), joinPayload);
    };

    socket.on('connect', handleReconnect);

    return () => {
      socket.off('connect', handleReconnect);
      socket.emit(SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString(), leavePayload);
    };
  }, [socket, projectId]);

  useEffect(() => {
    if (!socket || !projectId) return;

    const notify = (descKey: string) => () => alertService.info(t('projectUpdated'), t(descKey));

    const handlePermissionChanged = (payload?: {
      project_id?: string;
      reason?: string;
      affected_user_ids?: string[];
    }) => {
      if (payload?.project_id && payload.project_id !== projectId) return;

      const affectedIds = payload?.affected_user_ids;
      // When the server names affected users, only toast/reload for those users.
      // Missing/empty lists keep the previous behavior (treat as affecting the listener).
      const isCurrentUserAffected =
        !affectedIds?.length || (!!currentUserId && affectedIds.includes(currentUserId));

      if (!isCurrentUserAffected) return;

      dispatch(clearProjectAccessForId(projectId));
      dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: projectId }]));
      void dispatch(getProject(projectId));

      message.warning(
        t('permissionLostDesc', {
          defaultValue: 'Your permissions on this project were updated. Reloading your view.',
        })
      );
    };

    const handleStatusCategoryOrderChanged = (payload?: IStatusCategoryOrderChangedEvent) => {
      if (
        payload?.project_id !== projectId ||
        !Array.isArray(payload.category_order) ||
        payload.category_order.length !== 3 ||
        !payload.category_order.every(categoryId => typeof categoryId === 'string')
      ) {
        return;
      }
      dispatch(setStatusCategoryOrder(payload.category_order));
      dispatch(
        projectsApi.util.updateQueryData('getProject', projectId, draft => {
          if (draft?.body) {
            draft.body.status_category_order = payload.category_order;
          }
        })
      );
    };

    const handlers: Record<string, (payload?: unknown) => void> = {
      [SocketEvents.PROJECT_DATA_CHANGE.toString()]: notify('projectDataUpdatedDesc'),
      [SocketEvents.PROJECT_HEALTH_CHANGE.toString()]: notify('projectHealthUpdatedDesc'),
      [SocketEvents.PROJECT_STATUS_CHANGE.toString()]: notify('projectStatusUpdatedDesc'),
      [SocketEvents.PROJECT_START_DATE_CHANGE.toString()]: notify('projectDatesUpdatedDesc'),
      [SocketEvents.PROJECT_END_DATE_CHANGE.toString()]: notify('projectDatesUpdatedDesc'),
      [SocketEvents.PROJECT_CATEGORY_CHANGE.toString()]: notify('projectCategoryUpdatedDesc'),
      [SocketEvents.PROJECT_PERMISSION_CHANGED.toString()]: payload =>
        handlePermissionChanged(
          payload as
            | {
                project_id?: string;
                reason?: string;
                affected_user_ids?: string[];
              }
            | undefined
        ),
      [SocketEvents.PROJECT_STATUS_CATEGORY_ORDER_CHANGED.toString()]: payload =>
        handleStatusCategoryOrderChanged(payload as IStatusCategoryOrderChangedEvent | undefined),
    };

    Object.entries(handlers).forEach(([event, handler]) => socket.on(event, handler));
    return () => {
      Object.entries(handlers).forEach(([event, handler]) => socket.off(event, handler));
    };
  }, [socket, projectId, t, dispatch, currentUserId]);
};
