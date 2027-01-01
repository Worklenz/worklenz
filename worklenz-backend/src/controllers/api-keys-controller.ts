import { z } from "zod";
import HandleExceptions from "../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { createApiKey, listOwnApiKeys, listTeamApiKeys, revokeApiKeyById } from "../public-api/keys";
import { actorFromSessionUser, logAuditEvent } from "../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import { canUseFeature } from "../shared/entitlements/gates";
import { hasTeamAdminPrivileges } from "../shared/team-permissions";
import WorklenzControllerBase from "./worklenz-controller-base";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createApiKeySchema = z
  .object({
    name: z.string().trim().min(1, "Name is required.").max(100, "Name must be at most 100 characters."),
    scopes: z
      .array(z.enum(["read", "write"]))
      .min(1, "Select at least one scope.")
      .max(2)
      .transform((scopes) => Array.from(new Set(scopes))),
    expires_at: z
      .string()
      .datetime({ offset: true })
      .refine((value) => new Date(value).getTime() > Date.now(), "Expiry date must be in the future.")
      .nullable()
      .optional(),
  })
  .strict();

export default class ApiKeysController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id || !user?.organization_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }
    if (user.is_guest) {
      return res.status(403).send(new ServerResponse(false, { code: "guest_not_allowed" }, "Guests cannot create API keys."));
    }
    if (!canUseFeature(user, "public_api")) {
      return res.status(403).send(new ServerResponse(false, { code: "plan_required" }, "Your plan does not include Public API access."));
    }

    const parsed = createApiKeySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).send(
        new ServerResponse(false, { code: "invalid_request" }, parsed.error.issues[0]?.message || "Invalid API key payload.")
      );
    }

    const created = await createApiKey({
      teamId: user.team_id,
      organizationId: user.organization_id,
      userId: user.id,
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      expiresAt: parsed.data.expires_at ?? null,
    });

    logAuditEvent({
      organizationId: user.organization_id,
      teamId: user.team_id,
      actor: actorFromSessionUser(user),
      eventType: AUDIT_EVENT_TYPE.API_KEY_CREATED.id,
      description: `API key "${created.name}" (${created.key_prefix}…) created with scopes: ${created.scopes.join(", ")}`,
      newValue: `${created.key_prefix}… (${created.scopes.join(", ")})`,
    });

    // The body carries the full key, so nothing on the way may keep a copy.
    res.setHeader("Cache-Control", "no-store");
    return res.status(201).send(new ServerResponse(true, created, "API key created."));
  }

  @HandleExceptions()
  public static async listOwn(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }
    if (user.is_guest) {
      return res.status(403).send(new ServerResponse(false, { code: "guest_not_allowed" }, "Guests cannot manage API keys."));
    }

    const keys = await listOwnApiKeys(user.id, user.team_id);
    return res.status(200).send(new ServerResponse(true, keys));
  }

  @HandleExceptions()
  public static async listTeam(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }
    if (user.is_guest) {
      return res.status(403).send(new ServerResponse(false, { code: "guest_not_allowed" }, "Guests cannot manage API keys."));
    }
    if (!hasTeamAdminPrivileges(user)) {
      return res.status(403).send(new ServerResponse(false, { code: "forbidden" }, "Only team owners and admins can view all team API keys."));
    }

    const keys = await listTeamApiKeys(user.team_id, user.id);
    return res.status(200).send(new ServerResponse(true, keys));
  }

  @HandleExceptions()
  public static async revoke(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id || !user?.organization_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }
    if (user.is_guest) {
      return res.status(403).send(new ServerResponse(false, { code: "guest_not_allowed" }, "Guests cannot manage API keys."));
    }

    const keyId = req.params.id;
    if (!keyId || !UUID_RE.test(keyId)) {
      return res.status(400).send(new ServerResponse(false, { code: "invalid_id" }, "Invalid API key ID."));
    }

    const isAdmin = hasTeamAdminPrivileges(user);
    const revoked = await revokeApiKeyById(keyId, user.id, user.team_id, isAdmin);
    if (!revoked) {
      return res.status(404).send(new ServerResponse(false, { code: "not_found" }, "API key not found."));
    }

    logAuditEvent({
      organizationId: user.organization_id,
      teamId: user.team_id,
      actor: actorFromSessionUser(user),
      eventType: AUDIT_EVENT_TYPE.API_KEY_REVOKED.id,
      description: `API key "${revoked.name}" (${revoked.key_prefix}…) revoked`,
      oldValue: `${revoked.key_prefix}…`,
    });

    return res.status(200).send(new ServerResponse(true, { id: revoked.id }, "API key revoked."));
  }
}
