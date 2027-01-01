jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn() } }));
jest.mock("../shared/email-notifications", () => ({ sendTaskComment: jest.fn().mockResolvedValue("message-1") }));
jest.mock("../shared/url-extractor", () => ({ syncCommentLinks: jest.fn() }));
jest.mock("../shared/io", () => ({ IO: { getInstance: () => null } }));
jest.mock("../services/external-notifications.service", () => ({
  ExternalNotificationsService: { sendExternalNotifications: jest.fn() },
}));
jest.mock("../services/notifications/notifications.service", () => ({
  NotificationsService: { createNotification: jest.fn() },
}));

import db from "../config/db";
import { publishTaskCommentCreatedEffects } from "../services/task-comment.service";
import { sendTaskComment } from "../shared/email-notifications";

describe("publishTaskCommentCreatedEffects", () => {
  it("emails assignees who want email, but not the author or people who turned it off", async () => {
    const member = (id: string, on: boolean) => ({
      user_id: id, email: `${id}@example.com`, name: "Sam &amp; Co", email_notifications_enabled: on,
    });
    (db.query as jest.Mock).mockResolvedValue({
      rows: [{ assignees: [member("author", true), member("wants", true), member("muted", false)] }],
    });

    await publishTaskCommentCreatedEffects({
      comment: { id: "c1", content: "", task_name: "R&amp;D", project_id: "p1", project_name: "Web", team_name: "Team" },
      taskId: "t1", userId: "author", userName: "Kim", teamId: "team1", content: "One &amp; two<br>three",
    });

    expect(sendTaskComment).toHaveBeenCalledTimes(1);
    expect(sendTaskComment).toHaveBeenCalledWith("wants@example.com", expect.objectContaining({
      greeting: "Hi Sam & Co",
      summary: "Kim added a comment on R&D (Team)",
      comment: "One & two three",
      task: "R&D",
    }));
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("ses_message_id"), ["c1", "message-1"]);
  });
});
