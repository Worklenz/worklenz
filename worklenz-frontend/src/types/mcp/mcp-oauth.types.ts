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
  workspace_name: string | null;
}

export interface IMcpRedirect {
  redirect_url: string;
}
