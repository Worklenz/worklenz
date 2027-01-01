import ClientPortalControllerBase from "./client-portal-base";
import { AuthenticatedClientRequest } from "../../middlewares/client-auth-middleware";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import db from "../../config/db";
import { ClientSubjectRequest } from "../../middlewares/client-subject-middleware";
import { clientCan } from "../../shared/client-portal-permissions";
import { areInvoicesVisible } from "../../middlewares/client-invoices-visible-middleware";
import { CLIENT_VISIBLE_INVOICE_SQL, roundMoney } from "./client-portal-invoice-helpers";

export default class ClientPortalDashboardController extends ClientPortalControllerBase {

  /** Issued invoices only, with what is owed per currency. Call it only when invoices are on for the portal. */
  private static async getInvoiceStats(clientId: string | undefined, organizationId: string | undefined) {
    const result = await db.query(
      `SELECT COALESCE(NULLIF(i.currency, ''), 'USD') AS currency,
              COUNT(*)::int AS total_invoices,
              COUNT(*) FILTER (WHERE i.payment_status <> 'paid')::int AS unpaid_invoices,
              COALESCE(SUM(i.amount - COALESCE(i.paid_amount, 0)) FILTER (WHERE i.payment_status <> 'paid'), 0) AS unpaid_amount
         FROM client_portal_invoices i
        WHERE i.client_id = $1 AND i.organization_team_id = $2 AND ${CLIENT_VISIBLE_INVOICE_SQL}
          AND i.status <> 'cancelled'
        GROUP BY 1
        ORDER BY 4 DESC, 1`,
      [clientId, organizationId]
    );
    const unpaidByCurrency = result.rows
      .map((row: any) => ({ currency: row.currency, amount: roundMoney(parseFloat(row.unpaid_amount || "0")) }))
      .filter(row => row.amount > 0);
    return {
      totalInvoices: result.rows.reduce((sum: number, row: any) => sum + row.total_invoices, 0),
      unpaidInvoices: result.rows.reduce((sum: number, row: any) => sum + row.unpaid_invoices, 0),
      unpaidByCurrency,
    };
  }

  static async getDashboard(
    req: AuthenticatedClientRequest,
    res: IWorkLenzResponse
  ) {
    try {
      const { clientId } = req;
      const { organizationId } = req;

      // Get request statistics
      const requestStatsQuery = `
        SELECT
          COUNT(*) as total_requests,
          COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_requests,
          COUNT(CASE WHEN status = 'accepted' THEN 1 END) as accepted_requests,
          COUNT(CASE WHEN status = 'in_progress' THEN 1 END) as in_progress_requests,
          COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_requests,
          COUNT(CASE WHEN status = 'rejected' THEN 1 END) as rejected_requests
        FROM client_portal_requests
        WHERE client_id = $1 AND organization_team_id = $2
      `;

      const requestStatsResult = await db.query(requestStatsQuery, [
        clientId,
        organizationId,
      ]);
      const requestStats = requestStatsResult.rows[0];

      // Get project statistics - verify both client_id AND team_id
      const projectStatsQuery = `
        SELECT
          COUNT(*) as total_projects,
          COUNT(CASE WHEN sps.name = 'Active' THEN 1 END) as active_projects,
          COUNT(CASE WHEN sps.name = 'Completed' THEN 1 END) as completed_projects
        FROM projects p
        LEFT JOIN sys_project_statuses sps ON p.status_id = sps.id
        WHERE p.client_id = $1 AND p.team_id = $2
      `;

      const projectStatsResult = await db.query(projectStatsQuery, [clientId, organizationId]);
      const projectStats = projectStatsResult.rows[0];

      const subject = (req as ClientSubjectRequest).clientSubject;
      const seesInvoices =
        subject !== undefined && clientCan(subject, "view_billing") && (await areInvoicesVisible(organizationId, clientId));
      const invoiceStats = seesInvoices
        ? await ClientPortalDashboardController.getInvoiceStats(clientId, organizationId)
        : {};

      // Get team members count
      // First verify the client and team relationship
      const clientTeamQuery = `
        SELECT c.id as client_id, c.team_id, t.name as team_name
        FROM clients c
        JOIN teams t ON c.team_id = t.id
        WHERE c.id = $1
      `;
      const clientTeamResult = await db.query(clientTeamQuery, [clientId]);

      // Handle case where client is not found
      if (clientTeamResult.rows.length === 0) {
        return res
          .status(404)
          .json(
            new ServerResponse(false, null, "Client not found")
          );
      }

      const clientTeam = clientTeamResult.rows[0];
      const teamId = clientTeam.team_id;

      // Authorization check: verify organizationId matches client's team_id
      if (organizationId !== teamId) {
        return res
          .status(403)
          .json(
            new ServerResponse(
              false,
              null,
              "Access denied: Organization mismatch"
            )
          );
      }

      const teamMembersQuery = `
        SELECT COUNT(*) as team_members_count
        FROM team_members
        WHERE team_id = $1 AND active = true
      `;

      const teamMembersResult = await db.query(teamMembersQuery, [teamId]);
      const teamMembersStats = teamMembersResult.rows[0];

      const dashboardData = {
        totalProjects: parseInt(projectStats.total_projects || "0"),
        activeProjects: parseInt(projectStats.active_projects || "0"),
        completedProjects: parseInt(projectStats.completed_projects || "0"),
        totalRequests: parseInt(requestStats.total_requests || "0"),
        pendingRequests: parseInt(requestStats.pending_requests || "0"),
        acceptedRequests: parseInt(requestStats.accepted_requests || "0"),
        inProgressRequests: parseInt(requestStats.in_progress_requests || "0"),
        completedRequests: parseInt(requestStats.completed_requests || "0"),
        rejectedRequests: parseInt(requestStats.rejected_requests || "0"),
        ...invoiceStats,
        teamMembers: parseInt(teamMembersStats.team_members_count || "0"),
      };

      return res.json(
        new ServerResponse(
          true,
          dashboardData,
          "Dashboard data retrieved successfully"
        )
      );
    } catch (error) {
      console.error("Error fetching dashboard data:", error);
      return res
        .status(500)
        .json(
          new ServerResponse(false, null, "Failed to retrieve dashboard data")
        );
    }
  }

}
