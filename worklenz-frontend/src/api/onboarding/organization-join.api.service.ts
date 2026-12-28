import apiClient from '@/api/api-client';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import {
  IAcceptSignupInvitationRequest,
  IJoinOrganizationRequest,
  IOrganizationDiscovery,
} from '@/types/onboarding/organization-join.types';

const rootUrl = `${API_BASE_URL}/onboarding`;

export const organizationJoinApiService = {
  /** Silent: discovery is best-effort and must never surface an error to the user. */
  discover: async (): Promise<IServerResponse<IOrganizationDiscovery>> => {
    const response = await apiClient.get<IServerResponse<IOrganizationDiscovery>>(
      `${rootUrl}/discover`,
      { headers: { 'X-Silent-Request': '1' } }
    );
    return response.data;
  },

  requestToJoin: async (body: IJoinOrganizationRequest): Promise<IServerResponse<null>> => {
    const response = await apiClient.post<IServerResponse<null>>(`${rootUrl}/join`, body, {
      headers: { 'X-Silent-Request': '1' },
    });
    return response.data;
  },

  acceptInvitation: async (
    body: IAcceptSignupInvitationRequest
  ): Promise<IServerResponse<{ team_id: string }>> => {
    const response = await apiClient.post<IServerResponse<{ team_id: string }>>(
      `${rootUrl}/accept-invitation`,
      body,
      { headers: { 'X-Silent-Request': '1' } }
    );
    return response.data;
  },
};
