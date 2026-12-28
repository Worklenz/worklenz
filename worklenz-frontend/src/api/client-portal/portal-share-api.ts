import { clientPortalApi } from './client-portal-api';
import type { ServerEnvelope } from './company-users-api';
import { PORTAL_V2, buildQuery } from './portal-api-utils';
import type {
  CreateShareLinkRequest,
  CreateShareLinkResponse,
  ShareLinkRecipientsParams,
  ShareLinkRecipientsResponse,
} from '@/types/client-portal/v2/share';

export const portalShareApi = clientPortalApi.injectEndpoints({
  endpoints: builder => ({
    getShareLinkRecipients: builder.query<
      ServerEnvelope<ShareLinkRecipientsResponse>,
      ShareLinkRecipientsParams
    >({
      query: params => `${PORTAL_V2}/share-links/recipients${buildQuery(params)}`,
      providesTags: ['PortalClientUsers'],
    }),

    createShareLink: builder.mutation<
      ServerEnvelope<CreateShareLinkResponse>,
      CreateShareLinkRequest
    >({
      query: body => ({ url: `${PORTAL_V2}/share-links`, method: 'POST', body }),
      invalidatesTags: (_result, _error, arg) => [
        'PortalInbox',
        'Approvals',
        'ChangeRequests',
        'AuditLog',
        ...(arg.target_type === 'approval' && arg.target_id
          ? [{ type: 'Approvals' as const, id: arg.target_id }]
          : []),
        ...(arg.target_type === 'change_request' && arg.target_id
          ? [{ type: 'ChangeRequests' as const, id: arg.target_id }]
          : []),
      ],
    }),
  }),
});

export const {
  useGetShareLinkRecipientsQuery,
  useLazyGetShareLinkRecipientsQuery,
  useCreateShareLinkMutation,
} = portalShareApi;
