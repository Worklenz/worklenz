import { IServerResponse } from '@/types/common.types';
import {
  IMcpAuthorizeParams,
  IMcpAuthorizePreview,
  IMcpRedirect,
  McpScope,
} from '@/types/mcp/mcp-oauth.types';
import apiClient from '../api-client';

const API_BASE_URL = '/api/v1/mcp/oauth/authorize';

// The consent page shows its own errors, so the global error toast is switched off for these calls.
const silent = { headers: { 'X-Silent-Request': '1' } };

export const mcpOAuthApiService = {
  async preview(params: IMcpAuthorizeParams): Promise<IServerResponse<IMcpAuthorizePreview>> {
    const response = await apiClient.get<IServerResponse<IMcpAuthorizePreview>>(
      `${API_BASE_URL}/preview`,
      { ...silent, params }
    );
    return response.data;
  },

  async approve(
    params: IMcpAuthorizeParams,
    scopes: McpScope[],
    teamId: string | null
  ): Promise<IServerResponse<IMcpRedirect>> {
    const response = await apiClient.post<IServerResponse<IMcpRedirect>>(
      `${API_BASE_URL}/approve`,
      { ...params, scopes, team_id: teamId },
      silent
    );
    return response.data;
  },

  async deny(params: IMcpAuthorizeParams): Promise<IServerResponse<IMcpRedirect>> {
    const response = await apiClient.post<IServerResponse<IMcpRedirect>>(
      `${API_BASE_URL}/deny`,
      params,
      silent
    );
    return response.data;
  },
};
