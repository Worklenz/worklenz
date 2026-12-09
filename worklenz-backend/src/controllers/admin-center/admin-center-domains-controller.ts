import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";

import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { ServerResponse } from "../../models/server-response";
import {
  checkDnsChallenge,
  checkDomainClaimable,
  createDomainChallengeToken,
  dnsChallengeRecord,
  emailDomain,
  normalizeDomain,
} from "../../shared/domain-verification";
import WorklenzControllerBase from "../worklenz-controller-base";

const CLAIM_REJECTION_MESSAGES = {
  INVALID: "Enter a valid domain, for example acme.com.",
  PUBLIC_PROVIDER: "Public email providers such as gmail.com cannot be claimed.",
  PUBLIC_SUFFIX: "This domain cannot be claimed. Use your company's own domain.",
} as const;

const JOIN_POLICIES = ["OFF", "REQUEST"];
const VERIFICATION_METHODS = ["DNS_TXT", "EMAIL"];

interface IDomainRow {
  id: string;
  domain: string;
  verification_method: string;
  verification_token: string;
  status: string;
  join_policy: string;
  verified_at: string | null;
  last_checked_at: string | null;
  check_expires_at: string;
  created_at: string;
}

/** Domain claims for the organization of the signed-in owner/admin. */
export default class AdminCenterDomainsController extends WorklenzControllerBase {
  private static async getOrganizationId(req: IWorkLenzRequest): Promise<string | null> {
    const result = await db.query("SELECT id FROM organizations WHERE user_id = $1;", [req.user?.owner_id]);
    return result.rows[0]?.id ?? null;
  }

  private static present(row: IDomainRow) {
    const { verification_token: token, ...rest } = row;
    return {
      ...rest,
      // The challenge is only useful (and only shown) until the domain is verified.
      dns_record: row.status !== "VERIFIED" && row.verification_method === "DNS_TXT"
        ? dnsChallengeRecord(row.domain, token)
        : null,
    };
  }

  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = await this.getOrganizationId(req);
    if (!organizationId) return res.status(200).send(new ServerResponse(true, []));

    const result = await db.query(
      `SELECT id, domain, verification_method, verification_token, status, join_policy, verified_at,
              last_checked_at, check_expires_at, created_at
       FROM organization_domains
       WHERE organization_id = $1
       ORDER BY created_at;`,
      [organizationId],
    );
    return res.status(200).send(new ServerResponse(true, result.rows.map(row => this.present(row))));
  }

  @HandleExceptions()
  public static async add(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = await this.getOrganizationId(req);
    if (!organizationId) return res.status(200).send(new ServerResponse(false, null, "Organization not found."));

    const domain = normalizeDomain(req.body?.domain);
    const method = req.body?.verification_method ?? "DNS_TXT";
    if (!domain) return res.status(200).send(new ServerResponse(false, null, CLAIM_REJECTION_MESSAGES.INVALID));
    if (!VERIFICATION_METHODS.includes(method))
      return res.status(200).send(new ServerResponse(false, null, "Unsupported verification method."));

    const claimable = await checkDomainClaimable(domain);
    if (!claimable.ok) return res.status(200).send(new ServerResponse(false, null, CLAIM_REJECTION_MESSAGES[claimable.reason]));

    const taken = await db.query(
      "SELECT 1 FROM organization_domains WHERE domain = $1 AND status = 'VERIFIED' AND organization_id <> $2;",
      [domain, organizationId],
    );
    if (taken.rowCount)
      return res.status(200).send(new ServerResponse(false, null, "This domain is already verified by another organization."));

    const inserted = await db.query(
      `INSERT INTO organization_domains (organization_id, domain, verification_method, verification_token, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (organization_id, domain) DO NOTHING
       RETURNING id;`,
      [organizationId, domain, method, createDomainChallengeToken(), req.user?.id],
    );
    if (!inserted.rowCount) return res.status(200).send(new ServerResponse(false, null, "This domain was already added."));

    const id = inserted.rows[0].id as string;
    // Email proof needs no waiting: the admin's own verified address on the domain is the proof.
    if (method === "EMAIL") return this.verifyById(req, res, organizationId, id);

    return this.respondWithDomain(res, organizationId, id);
  }

  @HandleExceptions()
  public static async verify(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = await this.getOrganizationId(req);
    if (!organizationId) return res.status(200).send(new ServerResponse(false, null, "Organization not found."));
    return this.verifyById(req, res, organizationId, req.params.id);
  }

  private static async verifyById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
    organizationId: string,
    id: string,
  ): Promise<IWorkLenzResponse> {
    const found = await db.query(
      "SELECT * FROM organization_domains WHERE id = $1 AND organization_id = $2;",
      [id, organizationId],
    );
    const row = found.rows[0] as (IDomainRow & { organization_id: string }) | undefined;
    if (!row) return res.status(404).send(new ServerResponse(false, null, "Domain not found."));
    if (row.status === "VERIFIED") return this.respondWithDomain(res, organizationId, id);

    let proven = false;
    if (row.verification_method === "EMAIL") {
      const actor = await db.query(
        "SELECT email, (email_verified_at IS NOT NULL) AS verified FROM users WHERE id = $1;",
        [req.user?.id],
      );
      const [user] = actor.rows;
      if (!user?.verified || emailDomain(user.email) !== row.domain) {
        return res
          .status(200)
          .send(new ServerResponse(false, null, `Your own verified email address must be on ${row.domain} to prove ownership.`));
      }
      proven = true;
    } else {
      proven = await checkDnsChallenge(row.domain, row.verification_token);
    }

    if (!proven) {
      await db.query(
        `UPDATE organization_domains
         SET last_checked_at = CURRENT_TIMESTAMP,
             status = CASE WHEN check_expires_at < CURRENT_TIMESTAMP THEN 'FAILED' ELSE status END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1;`,
        [id],
      );
      return res
        .status(200)
        .send(new ServerResponse(false, null, "We could not find the DNS record yet. DNS changes can take up to 48 hours."));
    }

    try {
      await db.query(
        `UPDATE organization_domains
         SET status = 'VERIFIED', verified_at = CURRENT_TIMESTAMP, last_checked_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1;`,
        [id],
      );
    } catch (error) {
      // organization_domains_verified_domain_uindex: another organization verified it first.
      if ((error as { code?: string }).code === "23505")
        return res.status(200).send(new ServerResponse(false, null, "This domain is already verified by another organization."));
      throw error;
    }
    return this.respondWithDomain(res, organizationId, id);
  }

  @HandleExceptions()
  public static async updatePolicy(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = await this.getOrganizationId(req);
    if (!organizationId) return res.status(200).send(new ServerResponse(false, null, "Organization not found."));
    if (!JOIN_POLICIES.includes(req.body?.join_policy))
      return res.status(200).send(new ServerResponse(false, null, "Unsupported join policy."));

    const result = await db.query(
      `UPDATE organization_domains SET join_policy = $3, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND organization_id = $2 RETURNING id;`,
      [req.params.id, organizationId, req.body.join_policy],
    );
    if (!result.rowCount) return res.status(404).send(new ServerResponse(false, null, "Domain not found."));
    return this.respondWithDomain(res, organizationId, req.params.id);
  }

  @HandleExceptions()
  public static async remove(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = await this.getOrganizationId(req);
    if (!organizationId) return res.status(200).send(new ServerResponse(false, null, "Organization not found."));
    const result = await db.query(
      "DELETE FROM organization_domains WHERE id = $1 AND organization_id = $2 RETURNING id;",
      [req.params.id, organizationId],
    );
    if (!result.rowCount) return res.status(404).send(new ServerResponse(false, null, "Domain not found."));
    return res.status(200).send(new ServerResponse(true, null, "Domain removed."));
  }

  private static async respondWithDomain(res: IWorkLenzResponse, organizationId: string, id: string) {
    const result = await db.query(
      `SELECT id, domain, verification_method, verification_token, status, join_policy, verified_at,
              last_checked_at, check_expires_at, created_at
       FROM organization_domains WHERE id = $1 AND organization_id = $2;`,
      [id, organizationId],
    );
    return res.status(200).send(new ServerResponse(true, this.present(result.rows[0])));
  }
}
