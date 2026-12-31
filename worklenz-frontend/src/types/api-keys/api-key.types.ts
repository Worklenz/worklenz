export type ApiKeyScope = 'read' | 'write';

export interface IApiKey {
  id: string;
  name: string;
  /** Start of the key, enough to recognise it. The full key is never listed. */
  key_prefix: string;
  scopes: ApiKeyScope[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ITeamApiKey extends IApiKey {
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  is_own: boolean;
}

export interface ICreatedApiKey extends IApiKey {
  /** The full key. The server sends it once, so never store or log it. */
  key: string;
}

export interface ICreateApiKeyRequest {
  name: string;
  scopes: ApiKeyScope[];
  expires_at: string | null;
}
