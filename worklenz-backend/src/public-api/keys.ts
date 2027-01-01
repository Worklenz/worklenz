import db from "../config/db";
import { generateToken, hashToken } from "../mcp/tokens";
import { PUBLIC_API_KEY_DISPLAY_CHARS, PUBLIC_API_KEY_PREFIX, PublicApiScope } from "./config";

export interface IApiKeySummary {
  id: string;
  name: string;
  key_prefix: string;
  scopes: PublicApiScope[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ITeamApiKeySummary extends IApiKeySummary {
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  is_own: boolean;
}

export interface ICreatedApiKey extends IApiKeySummary {
  /** Raw key returned exactly once on creation; never stored or logged. */
  key: string;
}

export const generatePublicApiKey = (): { rawKey: string; keyPrefix: string; keyHash: string } => {
  const rawKey = generateToken(PUBLIC_API_KEY_PREFIX);
  const keyPrefix = rawKey.slice(0, PUBLIC_API_KEY_PREFIX.length + PUBLIC_API_KEY_DISPLAY_CHARS);
  const keyHash = hashToken(rawKey);
  return { rawKey, keyPrefix, keyHash };
};

export interface ICreateApiKeyInput {
  teamId: string;
  organizationId: string;
  userId: string;
  name: string;
  scopes: PublicApiScope[];
  expiresAt: string | null;
}

export const createApiKey = async (input: ICreateApiKeyInput): Promise<ICreatedApiKey> => {
  const { rawKey, keyPrefix, keyHash } = generatePublicApiKey();
  const result = await db.query(
    `INSERT INTO api_keys (team_id, organization_id, user_id, name, key_prefix, key_hash, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::timestamptz)
     RETURNING id, name, key_prefix, scopes, expires_at, last_used_at, revoked_at, created_at`,
    [
      input.teamId,
      input.organizationId,
      input.userId,
      input.name.trim(),
      keyPrefix,
      keyHash,
      input.scopes,
      input.expiresAt,
    ]
  );

  const row = result.rows[0] as IApiKeySummary;
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: row.scopes,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    last_used_at: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    revoked_at: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    key: rawKey,
  };
};

export const listOwnApiKeys = async (userId: string, teamId: string): Promise<IApiKeySummary[]> => {
  const result = await db.query(
    `SELECT id, name, key_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
       FROM api_keys
      WHERE user_id = $1
        AND team_id = $2
      ORDER BY revoked_at IS NOT NULL ASC, created_at DESC, id DESC`,
    [userId, teamId]
  );

  return (result.rows as IApiKeySummary[]).map((row) => ({
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: row.scopes,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    last_used_at: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    revoked_at: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
  }));
};

export const listTeamApiKeys = async (teamId: string, currentUserId: string): Promise<ITeamApiKeySummary[]> => {
  const result = await db.query(
    `SELECT k.id, k.name, k.key_prefix, k.scopes, k.expires_at, k.last_used_at, k.revoked_at, k.created_at,
            k.user_id, u.name AS user_name, u.email AS user_email, (k.user_id = $2) AS is_own
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
      WHERE k.team_id = $1
      ORDER BY k.revoked_at IS NOT NULL ASC, k.created_at DESC, k.id DESC`,
    [teamId, currentUserId]
  );

  return (result.rows as ITeamApiKeySummary[]).map((row) => ({
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: row.scopes,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    last_used_at: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    revoked_at: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    created_at: new Date(row.created_at).toISOString(),
    user_id: row.user_id,
    user_name: row.user_name ?? null,
    user_email: row.user_email ?? null,
    is_own: Boolean(row.is_own),
  }));
};

export interface IRevokedApiKeyInfo {
  id: string;
  name: string;
  key_prefix: string;
  user_id: string;
}

export const revokeApiKeyById = async (
  keyId: string,
  actorUserId: string,
  teamId: string,
  isAdmin: boolean
): Promise<IRevokedApiKeyInfo | null> => {
  const result = await db.query(
    `UPDATE api_keys
        SET revoked_at = NOW(),
            revoked_by = $2,
            updated_at = NOW()
      WHERE id = $1
        AND team_id = $3
        AND revoked_at IS NULL
        AND ($4::boolean OR user_id = $2)
     RETURNING id, name, key_prefix, user_id`,
    [keyId, actorUserId, teamId, isAdmin]
  );
  return (result.rows[0] as IRevokedApiKeyInfo | undefined) ?? null;
};
