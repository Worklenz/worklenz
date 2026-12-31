import dayjs, { Dayjs } from 'dayjs';

import { IApiKey } from '@/types/api-keys/api-key.types';

export type ApiKeyStatus = 'active' | 'expired' | 'revoked';

export type ApiKeyExpiryChoice = '30' | '90' | '365' | 'custom' | 'never';

export const getApiKeyStatus = (
  key: Pick<IApiKey, 'expires_at' | 'revoked_at'>,
  now = Date.now()
): ApiKeyStatus => {
  if (key.revoked_at) return 'revoked';
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return 'expired';
  return 'active';
};

/** A picked date stays valid until the end of that day in the user's time zone. */
export const getExpiresAt = (
  choice: ApiKeyExpiryChoice,
  customDate?: Dayjs | null,
  now = dayjs()
): string | null => {
  if (choice === 'never') return null;
  if (choice === 'custom') return customDate ? customDate.endOf('day').toISOString() : null;
  return now.add(Number(choice), 'day').toISOString();
};

export const getPublicApiBaseUrl = (apiUrl: string): string =>
  `${(apiUrl || window.location.origin).replace(/\/+$/, '')}/v1`;
