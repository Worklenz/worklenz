import { IServerResponse } from '@/types/common.types';
import { IMcpConnectionsPayload } from '@/types/mcp/mcp-oauth.types';
import apiClient from '../api-client';

const API_BASE_URL = '/api/v1/mcp/connections';

export const mcpConnectionsApiService = {
  /** Pass `silent` for background checks that must not raise error toasts. */
  async list(silent = false): Promise<IServerResponse<IMcpConnectionsPayload>> {
    const response = await apiClient.get<IServerResponse<IMcpConnectionsPayload>>(
      API_BASE_URL,
      silent ? { headers: { 'X-Silent-Request': '1' } } : undefined
    );
    return response.data;
  },

  async revoke(id: string): Promise<IServerResponse<{ id: string }>> {
    const response = await apiClient.delete<IServerResponse<{ id: string }>>(`${API_BASE_URL}/${id}`);
    return response.data;
  },
};
