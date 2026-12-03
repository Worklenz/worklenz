import config from '@/config/env';
import { IServerResponse } from '@/types/common.types';
import { IPublicDocument, ISectionDocument } from '@/types/project/project-documents.types';

const rootUrl = `${config.apiUrl}/api/public/docs`;

export type PublicDocumentResult =
  | { status: 'ok' | 'conflict'; document: IPublicDocument }
  /** The link was revoked, expired, or no longer allows editing. */
  | { status: 'unavailable' }
  | { status: 'error' };

// A shared link must work without a session, so this does not use the authenticated client:
// no cookies are sent, and a failure never redirects to the sign-in page.
const request = async (token: string, init: RequestInit = {}): Promise<PublicDocumentResult> => {
  try {
    const response = await fetch(`${rootUrl}/${encodeURIComponent(token)}`, {
      ...init,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    if (response.status === 403 || response.status === 404) return { status: 'unavailable' };
    if (!response.ok && response.status !== 409) return { status: 'error' };
    const body = (await response.json()) as IServerResponse<IPublicDocument>;
    return { status: response.status === 409 ? 'conflict' : 'ok', document: body.body };
  } catch {
    return { status: 'error' };
  }
};

export const publicDocumentsApiService = {
  get: (token: string) => request(token),
  update: (token: string, body: { expected_updated_at: string; title: string; content: ISectionDocument }) =>
    request(token, { method: 'PUT', body: JSON.stringify(body) }),
};
