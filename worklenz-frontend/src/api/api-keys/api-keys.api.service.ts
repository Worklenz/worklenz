import {
  IApiKey,
  ICreateApiKeyRequest,
  ICreatedApiKey,
  ITeamApiKey,
} from '@/types/api-keys/api-key.types';
import { IServerResponse } from '@/types/common.types';
import apiClient from '../api-client';

const API_BASE_URL = '/api/v1/api-keys';

// The page shows its own translated messages, so the shared toasts are switched off.
const SILENT = { headers: { 'X-Silent-Request': '1' } };

export const apiKeysApiService = {
  async listOwn(): Promise<IServerResponse<IApiKey[]>> {
    const response = await apiClient.get<IServerResponse<IApiKey[]>>(API_BASE_URL, SILENT);
    return response.data;
  },

  /** Owners and admins only. */
  async listTeam(): Promise<IServerResponse<ITeamApiKey[]>> {
    const response = await apiClient.get<IServerResponse<ITeamApiKey[]>>(
      `${API_BASE_URL}/team`,
      SILENT
    );
    return response.data;
  },

  async create(body: ICreateApiKeyRequest): Promise<IServerResponse<ICreatedApiKey>> {
    const response = await apiClient.post<IServerResponse<ICreatedApiKey>>(
      API_BASE_URL,
      body,
      SILENT
    );
    return response.data;
  },

  async revoke(id: string): Promise<IServerResponse<{ id: string }>> {
    const response = await apiClient.delete<IServerResponse<{ id: string }>>(
      `${API_BASE_URL}/${id}`,
      SILENT
    );
    return response.data;
  },
};
