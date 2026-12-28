import { randomBytes } from "crypto";
import { PoolClient } from "pg";
import db from "../../config/db";
import { teamCanUseFeature } from "../../shared/entitlements/gates";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_CODE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  getResourceUrl,
  stripTrailingSlashes,
} from "../config";
import { ACCESS_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX, generateToken, hashToken } from "../tokens";
import { McpScope } from "../types";
import { IClientRegistration, parseScopes, verifyPkce } from "./validation";

export class OAuthError extends Error {
  constructor(public readonly error: string, public readonly description: string, public readonly status = 400) {
    super(description);
  }
}

export interface IOAuthClient {
  id: string;
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

export interface ITokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const PLAN_MESSAGE = "Hosted MCP is not available on this workspace's plan.";
const invalidGrant = (description: string) => new OAuthError("invalid_grant", description);

const withTransaction = async <T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> => {
  const tx = await db.connect();
  try {
    await tx.query("BEGIN");
    const result = await fn(tx);
    await tx.query("COMMIT");
    return result;
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
};

const newTokenPair = () => {
  const accessToken = generateToken(ACCESS_TOKEN_PREFIX);
  const refreshToken = generateToken(REFRESH_TOKEN_PREFIX);
  return { accessToken, refreshToken, accessHash: hashToken(accessToken), refreshHash: hashToken(refreshToken) };
};

const toResponse = (accessToken: string, refreshToken: string, scopes: McpScope[]): ITokenResponse => ({
  access_token: accessToken,
  token_type: "Bearer",
  expires_in: ACCESS_TOKEN_TTL_SECONDS,
  refresh_token: refreshToken,
  scope: scopes.join(" "),
});

const assertResource = (resource: string | undefined) => {
  if (resource !== undefined && stripTrailingSlashes(resource) !== getResourceUrl()) {
    throw new OAuthError("invalid_target", "resource does not identify this server.");
  }
};

export const findClient = async (clientId: string | undefined): Promise<IOAuthClient | null> => {
  if (!clientId || clientId.length > 200) return null;
  const result = await db.query(
    `SELECT id, client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = $1`,
    [clientId]
  );
  const row = result.rows[0];
  return row ? { id: row.id, clientId: row.client_id, clientName: row.client_name, redirectUris: row.redirect_uris } : null;
};

export const registerClient = async (registration: IClientRegistration): Promise<IOAuthClient> => {
  void db
    .query(
      `DELETE FROM mcp_oauth_clients cl
        WHERE cl.created_at < NOW() - INTERVAL '7 days'
          AND NOT EXISTS (SELECT 1 FROM mcp_connections c WHERE c.client_id = cl.id)
          AND NOT EXISTS (SELECT 1 FROM mcp_authorization_codes ac WHERE ac.client_id = cl.id)`
    )
    .catch(() => undefined);

  const clientId = `wlzc_${randomBytes(18).toString("base64url")}`;
  const result = await db.query(
    `INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES ($1, $2, $3) RETURNING id`,
    [clientId, registration.clientName, registration.redirectUris]
  );
  return { id: result.rows[0].id, clientId, clientName: registration.clientName, redirectUris: registration.redirectUris };
};

export interface IAuthorizationCodeInput {
  client: IOAuthClient;
  userId: string;
  teamId: string;
  organizationId: string;
  scopes: McpScope[];
  redirectUri: string;
  codeChallenge: string;
  /** The access epoch of the session that consented, when it has one (password logins). */
  accessEpoch?: number;
}

/** Returns null when the account's access was revoked after the consenting session was checked. */
export const createAuthorizationCode = async (input: IAuthorizationCodeInput): Promise<string | null> => {
  const code = generateToken("wlz_ac_");
  await db.query(`DELETE FROM mcp_authorization_codes WHERE expires_at < NOW() - INTERVAL '1 day'`);
  // FOR SHARE waits for a revocation in progress and then sees its epoch. The other way round, the
  // revocation waits for this insert and deletes the code.
  const inserted = await db.query(
    `INSERT INTO mcp_authorization_codes
       (code_hash, client_id, user_id, team_id, organization_id, scopes, redirect_uri, code_challenge, resource, expires_at)
     SELECT $1, $2::uuid, u.id, $4::uuid, $5::uuid, $6::text[], $7, $8, $9, NOW() + make_interval(secs => $10::double precision)
       FROM (SELECT id FROM users WHERE id = $3::uuid AND ($11::int IS NULL OR access_epoch = $11::int) FOR SHARE) u
     RETURNING id`,
    [
      hashToken(code), input.client.id, input.userId, input.teamId, input.organizationId, input.scopes,
      input.redirectUri, input.codeChallenge, getResourceUrl(), AUTH_CODE_TTL_SECONDS,
      input.accessEpoch ?? null,
    ]
  );
  return inserted.rows.length ? code : null;
};

export interface ICodeExchangeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier?: string;
  resource?: string;
}

export const exchangeAuthorizationCode = async (input: ICodeExchangeInput): Promise<ITokenResponse> => {
  assertResource(input.resource);

  const outcome = await withTransaction(async (tx): Promise<ITokenResponse | OAuthError> => {
    const found = await tx.query(
      `SELECT ac.id, ac.client_id, ac.user_id, ac.team_id, ac.organization_id, ac.scopes, ac.redirect_uri,
              ac.code_challenge, ac.consumed_at, ac.connection_id, ac.expires_at < NOW() AS expired, cl.client_id AS public_client_id
         FROM mcp_authorization_codes ac
         JOIN mcp_oauth_clients cl ON cl.id = ac.client_id
        WHERE ac.code_hash = $1
        FOR UPDATE OF ac`,
      [hashToken(input.code)]
    );
    const row = found.rows[0];
    if (!row || row.public_client_id !== input.clientId) return invalidGrant("Authorization code is invalid.");

    if (row.redirect_uri !== input.redirectUri) return invalidGrant("redirect_uri does not match the authorization request.");
    if (!verifyPkce(input.codeVerifier, row.code_challenge)) return invalidGrant("PKCE verification failed.");
    if (row.consumed_at) {
      // A replayed code means it may have leaked: revoke only the connection that code produced.
      if (row.connection_id) {
        await tx.query(
          `UPDATE mcp_connections SET revoked_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND revoked_at IS NULL`,
          [row.connection_id]
        );
      }
      return invalidGrant("Authorization code was already used.");
    }
    if (row.expired) return invalidGrant("Authorization code has expired.");
    if (!(await teamCanUseFeature(row.team_id, "mcp_hosted"))) return invalidGrant(PLAN_MESSAGE);

    await tx.query(
      `UPDATE mcp_connections SET revoked_at = NOW(), updated_at = NOW()
        WHERE client_id = $1 AND user_id = $2 AND team_id = $3 AND revoked_at IS NULL`,
      [row.client_id, row.user_id, row.team_id]
    );

    const tokens = newTokenPair();
    const inserted = await tx.query(
      `INSERT INTO mcp_connections
         (client_id, user_id, team_id, organization_id, scopes, access_token_hash, access_token_expires_at,
          refresh_token_hash, refresh_token_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(secs => $7::double precision), $8,
               NOW() + make_interval(secs => $9::double precision))
       RETURNING id`,
      [
        row.client_id, row.user_id, row.team_id, row.organization_id, row.scopes, tokens.accessHash,
        ACCESS_TOKEN_TTL_SECONDS, tokens.refreshHash, REFRESH_TOKEN_TTL_SECONDS,
      ]
    );
    await tx.query(
      `UPDATE mcp_authorization_codes SET consumed_at = NOW(), connection_id = $2 WHERE id = $1`,
      [row.id, inserted.rows[0]?.id ?? null]
    );
    return toResponse(tokens.accessToken, tokens.refreshToken, row.scopes);
  });

  if (outcome instanceof OAuthError) throw outcome;
  return outcome;
};

export interface IRefreshInput {
  refreshToken: string;
  clientId: string;
  scope?: string;
}

export const refreshTokens = async (input: IRefreshInput): Promise<ITokenResponse> => {
  const requested = input.scope === undefined ? null : parseScopes(input.scope);
  if (input.scope !== undefined && !requested) throw new OAuthError("invalid_scope", "Unsupported scope.");

  const outcome = await withTransaction(async (tx): Promise<ITokenResponse | OAuthError> => {
    const hash = hashToken(input.refreshToken);
    const found = await tx.query(
      `SELECT c.id, c.team_id, c.scopes, c.revoked_at, c.refresh_token_expires_at < NOW() AS expired,
              (c.refresh_token_hash = $1) AS is_current, cl.client_id AS public_client_id,
              EXISTS (
                SELECT 1 FROM team_members tm
                 WHERE tm.user_id = c.user_id AND tm.team_id = c.team_id AND tm.active IS TRUE
              ) AS is_active_member
         FROM mcp_connections c
         JOIN mcp_oauth_clients cl ON cl.id = c.client_id
        WHERE c.refresh_token_hash = $1 OR $1 = ANY(c.previous_refresh_token_hashes)
        FOR UPDATE OF c`,
      [hash]
    );
    const row = found.rows[0];
    if (!row || row.public_client_id !== input.clientId) return invalidGrant("Refresh token is invalid.");

    if (!row.is_current) {
      await tx.query(`UPDATE mcp_connections SET revoked_at = COALESCE(revoked_at, NOW()), updated_at = NOW() WHERE id = $1`, [row.id]);
      return invalidGrant("Refresh token was already used. Reconnect to continue.");
    }
    if (row.revoked_at) return invalidGrant("This connection has been revoked.");
    if (row.is_active_member === false) {
      await tx.query(`UPDATE mcp_connections SET revoked_at = NOW(), updated_at = NOW() WHERE id = $1`, [row.id]);
      return invalidGrant("Your workspace membership is no longer active.");
    }
    if (row.expired) return invalidGrant("Refresh token has expired.");
    if (requested && !requested.every((scope) => (row.scopes as McpScope[]).includes(scope))) {
      return new OAuthError("invalid_scope", "Requested scope exceeds the original grant.");
    }
    if (!(await teamCanUseFeature(row.team_id, "mcp_hosted"))) return invalidGrant(PLAN_MESSAGE);

    const nextScopes = requested ?? (row.scopes as McpScope[]);
    const tokens = newTokenPair();
    await tx.query(
      `UPDATE mcp_connections
          SET access_token_hash = $2,
              access_token_expires_at = NOW() + make_interval(secs => $3::double precision),
              previous_refresh_token_hashes = array_append(previous_refresh_token_hashes, refresh_token_hash),
              refresh_token_hash = $4,
              refresh_token_expires_at = NOW() + make_interval(secs => $5::double precision),
              scopes = $6,
              updated_at = NOW()
        WHERE id = $1`,
      [row.id, tokens.accessHash, ACCESS_TOKEN_TTL_SECONDS, tokens.refreshHash, REFRESH_TOKEN_TTL_SECONDS, nextScopes]
    );
    return toResponse(tokens.accessToken, tokens.refreshToken, nextScopes);
  });

  if (outcome instanceof OAuthError) throw outcome;
  return outcome;
};

/** RFC 7009: never reveals whether the token existed. */
export const revokeToken = async (token: string, clientId?: string): Promise<void> => {
  const hash = hashToken(token);
  await db.query(
    `UPDATE mcp_connections c
        SET revoked_at = NOW(), updated_at = NOW()
       FROM mcp_oauth_clients cl
      WHERE cl.id = c.client_id
        AND c.revoked_at IS NULL
        AND (c.access_token_hash = $1 OR c.refresh_token_hash = $1)
        AND ($2::text IS NULL OR cl.client_id = $2)`,
    [hash, clientId ?? null]
  );
};
