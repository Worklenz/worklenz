import { NextFunction, Response } from "express";
import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import { clientCan } from "../shared/client-portal-permissions";
import { ClientSubjectRequest } from "./client-subject-middleware";

/** Whether the operator turned invoices on for this portal. Off unless set. */
export const areInvoicesVisible = async (organizationId: string | undefined): Promise<boolean> => {
  const result = await db.query(
    `SELECT visible_invoices FROM client_portal_settings WHERE organization_team_id = $1 LIMIT 1`,
    [organizationId]
  );
  return result.rows[0]?.visible_invoices === true;
};

/**
 * Invoices exist for a client only when the operator turned them on in Portal Settings. This is the
 * server-side half of the client app's hidden Invoices page: a typed URL or a direct API call gets the
 * same "not found" as an invoice that doesn't exist, and never says whether invoices are enabled. With
 * them on, a person also needs billing access. Runs after `requireClientSubject`.
 */
export const requireInvoicesVisible = async (req: ClientSubjectRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await areInvoicesVisible(req.organizationId))) {
      return res.status(404).json(new ServerResponse(false, { code: "NOT_FOUND" }, "Not found"));
    }
    if (!req.clientSubject || !clientCan(req.clientSubject, "view_billing")) {
      return res
        .status(403)
        .json(new ServerResponse(false, { code: "BILLING_FORBIDDEN" }, "You don't have access to billing."));
    }
    next();
  } catch (error) {
    console.error("[Client invoices] Could not read the invoice setting:", error);
    return res.status(500).json(new ServerResponse(false, null, "Could not load invoices"));
  }
};
