import { clientPortalApi } from './client-portal-api';
import type { ServerEnvelope } from './company-users-api';
import { PORTAL_V2, buildQuery } from './portal-api-utils';
import type {
  ClientBoardList,
  ClientBoardParams,
  ClientBoardRow,
  InboxList,
  InboxParams,
  SetAccountOwnerRequest,
} from '@/types/client-portal/v2';

export const portalBoardApi = clientPortalApi.injectEndpoints({
  endpoints: builder => ({
    getClientBoard: builder.query<ServerEnvelope<ClientBoardList>, ClientBoardParams | void>({
      query: params => `${PORTAL_V2}/board${buildQuery(params ?? undefined)}`,
      providesTags: ['PortalBoard', 'PortalOrganizations', 'PortalCounts'],
    }),

    getClientBoardRow: builder.query<ServerEnvelope<ClientBoardRow>, string>({
      query: organizationId => `${PORTAL_V2}/board/${organizationId}`,
      providesTags: ['PortalBoard', 'PortalOrganizations', 'PortalCounts'],
    }),

    getPortalInbox: builder.query<ServerEnvelope<InboxList>, InboxParams | void>({
      query: params => `${PORTAL_V2}/inbox${buildQuery(params ?? undefined)}`,
      providesTags: ['PortalInbox', 'PortalCounts'],
    }),

    /** Takes a conversation out of the team's Inbox without a reply. */
    markThreadDone: builder.mutation<ServerEnvelope<null>, { threadId: string; messageId: string }>({
      query: ({ threadId, messageId }) => ({
        url: `${PORTAL_V2}/threads/${threadId}/done`,
        method: 'POST',
        body: { message_id: messageId },
      }),
      invalidatesTags: ['PortalInbox', 'PortalBoard', 'PortalCounts'],
    }),

    setAccountOwner: builder.mutation<ServerEnvelope<ClientBoardRow>, SetAccountOwnerRequest>({
      query: ({ organizationId, team_member_id }) => ({
        url: `${PORTAL_V2}/organizations/${organizationId}/account-owner`,
        method: 'PUT',
        body: { team_member_id },
      }),
      invalidatesTags: ['PortalBoard', 'PortalOrganizations', 'AuditLog'],
    }),
  }),
});

export const {
  useGetClientBoardQuery,
  useGetClientBoardRowQuery,
  useGetPortalInboxQuery,
  useMarkThreadDoneMutation,
  useSetAccountOwnerMutation,
} = portalBoardApi;
