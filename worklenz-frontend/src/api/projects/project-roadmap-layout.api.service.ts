import apiClient from '@api/api-client';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import { IRoadmapLayout, RoadmapTaskColor } from '@/types/project/project-saved-views.types';

const rootUrl = `${API_BASE_URL}/projects`;

/** The built-in Roadmap tab's saved layout (one per project). */
const projectRoadmapLayoutApiService = {
  get: async (projectId: string): Promise<IServerResponse<IRoadmapLayout>> => {
    const response = await apiClient.get<IServerResponse<IRoadmapLayout>>(
      `${rootUrl}/${projectId}/roadmap-layout`
    );
    return response.data;
  },

  save: async (
    projectId: string,
    taskColor: RoadmapTaskColor
  ): Promise<IServerResponse<IRoadmapLayout>> => {
    const response = await apiClient.put<IServerResponse<IRoadmapLayout>>(
      `${rootUrl}/${projectId}/roadmap-layout`,
      { task_color: taskColor }
    );
    return response.data;
  },

  undo: async (projectId: string): Promise<IServerResponse<IRoadmapLayout>> => {
    const response = await apiClient.post<IServerResponse<IRoadmapLayout>>(
      `${rootUrl}/${projectId}/roadmap-layout/undo`
    );
    return response.data;
  },
};

export default projectRoadmapLayoutApiService;
