import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import HandleExceptions from "../decorators/handle-exceptions";
import { canUseFeature } from "../shared/entitlements/gates";
import { getPublicBaseUrl, getResourceUrl } from "../mcp/config";
import { createAuthorizationCode, findClient } from "../mcp/oauth/service";
import {
  AuthorizeResult,
  asString,
  buildRedirect,
  describeRedirect,
  parseScopes,
  validateAuthorizeRequest,
} from "../mcp/oauth/validation";
import { McpScope } from "../mcp/types";
import WorklenzControllerBase from "./worklenz-controller-base";

type BlockedReason = "guest" | "plan_required" | null;

const blockedReason = (user: NonNullable<IWorkLenzRequest["user"]>): BlockedReason => {
  if (user.is_guest) return "guest";
  return canUseFeature(user, "mcp_hosted") ? null : "plan_required";
};

const BLOCKED_MESSAGES: Record<Exclude<BlockedReason, null>, string> = {
  guest: "Guests cannot connect AI clients.",
  plan_required: "Hosted MCP requires a Business plan.",
};

const loadRequest = async (source: Record<string, unknown>) => {
  const client = await findClient(asString(source.client_id));
  return { client, result: validateAuthorizeRequest(source, client, getResourceUrl()) };
};

const invalidRequest = (res: IWorkLenzResponse, result: Extract<AuthorizeResult, { ok: false }>) =>
  res.status(200).send(new ServerResponse(false, { code: result.error }, result.description));

export default class McpOAuthController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async preview(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user as NonNullable<IWorkLenzRequest["user"]>;
    const { client, result } = await loadRequest(req.query as Record<string, unknown>);
    if (!result.ok || !client) return invalidRequest(res, result as Extract<AuthorizeResult, { ok: false }>);

    const reason = blockedReason(user);
    return res.status(200).send(new ServerResponse(true, {
      client_name: client.clientName,
      redirect_host: describeRedirect(result.params.redirectUri),
      requested_scopes: result.params.scopes,
      allowed: reason === null,
      blocked_reason: reason,
      is_lifetime_deal: user.entitlements?.primary_source === "appsumo_ltd",
      workspace_id: reason === null ? user.team_id ?? null : null,
      workspace_name: reason === null ? user.team_name ?? null : null,
    }));
  }

  @HandleExceptions()
  public static async approve(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user as NonNullable<IWorkLenzRequest["user"]>;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { client, result } = await loadRequest(body);
    if (!result.ok || !client) return invalidRequest(res, result as Extract<AuthorizeResult, { ok: false }>);

    const reason = blockedReason(user);
    if (reason) return res.status(200).send(new ServerResponse(false, { code: reason }, BLOCKED_MESSAGES[reason]));
    if (!user.id || !user.team_id || !user.organization_id) {
      return res.status(200).send(new ServerResponse(false, null, "Your workspace could not be determined."));
    }

    // The user consented to the workspace shown in the preview; another tab may have switched since.
    if (asString(body.team_id) !== user.team_id) {
      return res.status(200).send(new ServerResponse(false, { code: "workspace_changed" },
        "Your active workspace changed. Reload this page to review the request again."));
    }

    const selected = body.scopes;
    let chosen: McpScope[] | null = null;
    if (selected === undefined) chosen = parseScopes(undefined);
    else if (Array.isArray(selected) && selected.every((scope) => typeof scope === "string")) {
      chosen = parseScopes(selected.join(" "));
    }
    if (!chosen || !chosen.every((scope: McpScope) => result.params.scopes.includes(scope))) {
      return res.status(200).send(new ServerResponse(false, null, "The selected access exceeds what the client requested."));
    }

    const code = await createAuthorizationCode({
      client,
      userId: user.id,
      teamId: user.team_id,
      organizationId: user.organization_id,
      scopes: chosen,
      redirectUri: result.params.redirectUri,
      codeChallenge: result.params.codeChallenge,
      accessEpoch: user.access_epoch,
    });
    if (!code) return res.status(200).send(new ServerResponse(false, null, "Your session has ended. Please sign in again."));

    return res.status(200).send(new ServerResponse(true, {
      redirect_url: buildRedirect(result.params.redirectUri, { code, state: result.params.state, iss: getPublicBaseUrl() }),
    }));
  }

  @HandleExceptions()
  public static async deny(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { client, result } = await loadRequest((req.body ?? {}) as Record<string, unknown>);
    if (!result.ok || !client) return invalidRequest(res, result as Extract<AuthorizeResult, { ok: false }>);

    return res.status(200).send(new ServerResponse(true, {
      redirect_url: buildRedirect(result.params.redirectUri, {
        error: "access_denied",
        error_description: "The user denied the request.",
        state: result.params.state,
        iss: getPublicBaseUrl(),
      }),
    }));
  }
}
