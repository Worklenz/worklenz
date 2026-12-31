import db from "../../../config/db";
import { withTransaction } from "../../../services/client-contacts-service";
import { parseAccountOwnerId, setAccountOwner } from "../../../services/client-portal-v2/account-owner.service";
import { getClientBoardRow, listClientBoard, parseBoardQuery } from "../../../services/client-portal-v2/board.service";
import { assertDiscussionMember, resolveDiscussionScope } from "../../../services/client-portal-v2/discussion-access";
import { markThreadDone } from "../../../services/client-portal-v2/discussions.service";
import { badRequest } from "../../../services/client-portal-v2/errors";
import { getInbox, parseInboxQuery } from "../../../services/client-portal-v2/inbox.service";
import { bodyOf, isUuid, ok, portalHandler, staffContext, uuidParam, visibleClientIds } from "./portal-http";

/**
 * Clients redesign: the clients board, the unified inbox and each client's account owner.
 * Every route sits behind login and the /portal gate (Owners, Admins, and account owners for their own clients).
 */
export default class PortalBoardController {
  /** GET /portal/v2/board?filter&sort&reverse&search&page&limit */
  static board = portalHandler("Failed to load the clients", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    const params = parseBoardQuery(req.query as Record<string, unknown>);
    ok(res, await listClientBoard(db, teamId, userId, params, visibleClientIds(req)));
  });

  /** GET /portal/v2/board/:organizationId - one row, for the client hub header. */
  static boardRow = portalHandler("Failed to load the client", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    ok(res, await getClientBoardRow(db, teamId, userId, uuidParam(req, "organizationId")));
  });

  /** GET /portal/v2/inbox?type&client_id */
  static inbox = portalHandler("Failed to load the inbox", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    const query = parseInboxQuery(req.query as Record<string, unknown>);
    ok(res, await getInbox(db, teamId, userId, query, visibleClientIds(req)));
  });

  /** POST /portal/v2/threads/:threadId/done  body: { message_id } - out of the Inbox without a reply. */
  static markThreadDone = portalHandler("Failed to mark the conversation as done", async (req, res) => {
    const { teamId, userId } = staffContext(req);
    const scope = await resolveDiscussionScope(db, teamId, userId);
    assertDiscussionMember(scope);
    const threadId = uuidParam(req, "threadId");
    const messageId = bodyOf(req).message_id;
    if (!isUuid(messageId)) throw badRequest("Invalid message_id", "INVALID_ID");
    await markThreadDone(db, { scope, threadId, messageId });
    ok(res, null);
  });

  /** PUT /portal/v2/organizations/:organizationId/account-owner  body: { team_member_id | null } */
  static setAccountOwner = portalHandler("Failed to set the account owner", async (req, res) => {
    const { teamId, userId, actor } = staffContext(req);
    const organizationId = uuidParam(req, "organizationId");
    const teamMemberId = parseAccountOwnerId(bodyOf(req).team_member_id);
    await withTransaction(tx => setAccountOwner(tx, { teamId, organizationId, teamMemberId, actor }));
    ok(res, await getClientBoardRow(db, teamId, userId, organizationId), "Account owner saved");
  });
}
