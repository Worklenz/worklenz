import apiClient from '@/api/api-client';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import {
  DocumentSharePermission,
  IDocumentShare,
  IProjectDocument,
  IReorderDocumentItem,
  ITeamDocumentSearchResult,
  ITeamDocumentSummary,
} from '@/types/project/project-documents.types';
import { toQueryString } from '@/utils/toQueryString';

const rootUrl = `${API_BASE_URL}/team-documents`;
const silentHeaders = { headers: { 'X-Silent-Request': '1' } };

export const teamDocumentsApiService = {
  list: async (): Promise<IServerResponse<ITeamDocumentSummary[]>> => {
    const response = await apiClient.get<IServerResponse<ITeamDocumentSummary[]>>(rootUrl, silentHeaders);
    return response.data;
  },

  favorites: async (): Promise<IServerResponse<string[]>> => {
    const response = await apiClient.get<IServerResponse<string[]>>(`${rootUrl}/favorites`, silentHeaders);
    return response.data;
  },

  search: async (query: string): Promise<IServerResponse<ITeamDocumentSearchResult[]>> => {
    const response = await apiClient.get<IServerResponse<ITeamDocumentSearchResult[]>>(
      `${rootUrl}/search${toQueryString({ q: query })}`,
      silentHeaders
    );
    return response.data;
  },

  /** Creates a page that is not in a project. */
  create: async (title: string, parentId?: string | null): Promise<IServerResponse<IProjectDocument>> => {
    const response = await apiClient.post<IServerResponse<IProjectDocument>>(
      rootUrl,
      { title, parent_id: parentId ?? null },
      silentHeaders
    );
    return response.data;
  },

  /** Reorders the pages that are not in a project. */
  reorder: async (items: IReorderDocumentItem[]): Promise<IServerResponse<ITeamDocumentSummary[]>> => {
    const response = await apiClient.put<IServerResponse<ITeamDocumentSummary[]>>(
      `${rootUrl}/reorder`,
      { items },
      silentHeaders
    );
    return response.data;
  },

  mentionTargets: async (
    kind: 'member' | 'task',
    query: string
  ): Promise<IServerResponse<Array<{ id: string; label: string; detail?: string }>>> => {
    const response = await apiClient.get<IServerResponse<Array<{ id: string; label: string; detail?: string }>>>(
      `${rootUrl}/mention-targets${toQueryString({ kind, q: query })}`,
      silentHeaders
    );
    return response.data;
  },

  getShare: async (documentId: string): Promise<IServerResponse<IDocumentShare>> => {
    const response = await apiClient.get<IServerResponse<IDocumentShare>>(
      `${rootUrl}/${documentId}/share`,
      silentHeaders
    );
    return response.data;
  },

  updateShare: async (
    documentId: string,
    body: { enabled: boolean; permission?: DocumentSharePermission; expires_at?: string | null }
  ): Promise<IServerResponse<IDocumentShare>> => {
    const response = await apiClient.put<IServerResponse<IDocumentShare>>(
      `${rootUrl}/${documentId}/share`,
      body,
      silentHeaders
    );
    return response.data;
  },

  regenerateShare: async (documentId: string): Promise<IServerResponse<IDocumentShare>> => {
    const response = await apiClient.post<IServerResponse<IDocumentShare>>(
      `${rootUrl}/${documentId}/share/regenerate`,
      {},
      silentHeaders
    );
    return response.data;
  },

  /** Moves a page and its subpages into a project, or out of one when projectId is null. */
  move: async (
    documentId: string,
    projectId: string | null
  ): Promise<IServerResponse<{ moved_ids: string[]; document: IProjectDocument }>> => {
    const response = await apiClient.put<IServerResponse<{ moved_ids: string[]; document: IProjectDocument }>>(
      `${rootUrl}/${documentId}/project`,
      { project_id: projectId },
      silentHeaders
    );
    return response.data;
  },
};
