export type McpScope = 'read' | 'write';

export type McpBlockedReason = 'guest' | 'plan_required' | null;

/** Parameters the AI client sent to /oauth/authorize, passed through unchanged. */
export interface IMcpAuthorizeParams {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  scope?: string;
  state?: string;
  resource?: string;
}

export interface IMcpAuthorizePreview {
  client_name: string;
  redirect_host: string;
  requested_scopes: McpScope[];
  allowed: boolean;
  blocked_reason: McpBlockedReason;
  is_lifetime_deal: boolean;
  workspace_id: string | null;
  workspace_name: string | null;
}

export interface IMcpRedirect {
  redirect_url: string;
}

export interface IMcpConnection {
  id: string;
  client_name: string;
  scopes: McpScope[];
  created_at: string;
  last_used_at: string | null;
  access_token_expires_at: string;
  refresh_token_expires_at: string;
  user_id?: string;
  user_name?: string;
  user_email?: string;
  is_own?: boolean;
}

export interface IMcpConnectionsPayload {
  mcp_url: string;
  can_use_mcp: boolean;
  is_guest: boolean;
  is_admin: boolean;
  workspace_name: string | null;
  my_connections: IMcpConnection[];
  workspace_connections: IMcpConnection[];
}
