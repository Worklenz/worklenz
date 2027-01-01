import { NextFunction, Response } from "express";
import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import { getClientSections } from "../services/client-portal-v2/client-sections";
import { clientCan } from "../shared/client-portal-permissions";
import { ClientSubjectRequest } from "./client-subject-middleware";

/** Whether this client gets invoices: its own setting, otherwise the workspace's. Off unless set. */
export const areInvoicesVisible = async (organizationId: string | undefined, clientId: string | undefined): Promise<boolean> =>
  organizationId !== undefined &&
  clientId !== undefined &&
  (await getClientSections(db, organizationId, clientId)).invoices;

/**
 * Invoices exist for a client only when the operator turned them on, in Portal Settings or for that client. This is the
 * server-side half of the client app's hidden Invoices page: a typed URL or a direct API call gets the
 * same "not found" as an invoice that doesn't exist, and never says whether invoices are enabled. With
 * them on, a person also needs billing access. Runs after `requireClientSubject`.
 */
export const requireInvoicesVisible = async (req: ClientSubjectRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await areInvoicesVisible(req.organizationId, req.clientId))) {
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
