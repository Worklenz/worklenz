import apiClient from '@/api/api-client';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import {
  IAddDomainRequest,
  DomainJoinPolicy,
  IJoinRequest,
  IOrganizationDomain,
} from '@/types/admin-center/domains.types';

const rootUrl = `${API_BASE_URL}/admin-center`;
const silent = { headers: { 'X-Silent-Request': '1' } };

export const domainsApiService = {
  getDomains: async (): Promise<IServerResponse<IOrganizationDomain[]>> => {
    const res = await apiClient.get<IServerResponse<IOrganizationDomain[]>>(`${rootUrl}/domains`);
    return res.data;
  },

  addDomain: async (body: IAddDomainRequest): Promise<IServerResponse<IOrganizationDomain>> => {
    const res = await apiClient.post<IServerResponse<IOrganizationDomain>>(
      `${rootUrl}/domains`,
      body,
      silent
    );
    return res.data;
  },

  verifyDomain: async (id: string): Promise<IServerResponse<IOrganizationDomain>> => {
    const res = await apiClient.post<IServerResponse<IOrganizationDomain>>(
      `${rootUrl}/domains/${id}/verify`,
      {},
      silent
    );
    return res.data;
  },

  updateJoinPolicy: async (
    id: string,
    joinPolicy: DomainJoinPolicy
  ): Promise<IServerResponse<IOrganizationDomain>> => {
    const res = await apiClient.patch<IServerResponse<IOrganizationDomain>>(
      `${rootUrl}/domains/${id}`,
      { join_policy: joinPolicy },
      silent
    );
    return res.data;
  },

  deleteDomain: async (id: string): Promise<IServerResponse<null>> => {
    const res = await apiClient.delete<IServerResponse<null>>(`${rootUrl}/domains/${id}`, silent);
    return res.data;
  },

  getJoinRequests: async (): Promise<IServerResponse<IJoinRequest[]>> => {
    const res = await apiClient.get<IServerResponse<IJoinRequest[]>>(
      `${rootUrl}/join-requests`,
      { params: { status: 'PENDING' } }
    );
    return res.data;
  },

  approveJoinRequest: async (
    id: string,
    teamId: string | null
  ): Promise<IServerResponse<null>> => {
    const res = await apiClient.post<IServerResponse<null>>(
      `${rootUrl}/join-requests/${id}/approve`,
      { team_id: teamId },
      silent
    );
    return res.data;
  },

  rejectJoinRequest: async (id: string): Promise<IServerResponse<null>> => {
    const res = await apiClient.post<IServerResponse<null>>(
      `${rootUrl}/join-requests/${id}/reject`,
      {},
      silent
    );
    return res.data;
  },
};
