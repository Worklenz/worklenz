/**
 * Runs the real report controllers against a real PostgreSQL schema and checks that the
 * Members Time Sheet and Time Logs agree on the same seeded entries.
 *
 * Skipped unless RECONCILIATION_DB=1. Point DB_* at a throwaway database that has the
 * schema and all migrations applied: the test inserts rows and does not remove them.
 * DB_USER must be allowed to set session_replication_role (a superuser, or a role
 * granted SET on that parameter).
 */
import { randomUUID } from "crypto";
import ReportingOverviewController from "../controllers/reporting/overview/reporting-overview-controller";
import ReportingAllocationController from "../controllers/reporting/reporting-allocation-controller";
import ReportingMembersController from "../controllers/reporting/reporting-members-controller";
import ReportingProjectsController from "../controllers/reporting/projects/reporting-projects-controller";
import AdminCenterOrganizationController from "../controllers/admin-center/admin-center-organization-controller";
import ReportingTimeLogsController from "../controllers/reporting/reporting-time-logs-controller";
import db from "../config/db";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

const enabled = process.env.RECONCILIATION_DB === "1";

(enabled ? describe : describe.skip)("reporting reconciliation against PostgreSQL", () => {
  const id = {
    timezone: randomUUID(), organization: randomUUID(),
    viewer: randomUUID(), userA: randomUUID(), userB: randomUUID(),
    team1: randomUUID(), team2: randomUUID(),
    a1: randomUUID(), a2: randomUUID(), b1: randomUUID(),
    p1: randomUUID(), p2: randomUUID(), p3: randomUUID(),
    task1: randomUUID(), archivedTask: randomUUID(), task2: randomUUID(), task3: randomUUID(), taskB: randomUUID(),
    editedLog: randomUUID(),
  };
  const range = ["2026-11-01", "2026-11-30"];

  beforeAll(async () => {
    const client = await db.connect();
    // Skips foreign keys and triggers so only the rows the reports read are needed.
    const insert = async (table: string, row: Record<string, unknown>) => {
      const columns = Object.keys(row);
      await client.query(
        `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
        Object.values(row)
      );
    };
    try {
      await client.query("SET session_replication_role = replica");
      await insert("timezones", { id: id.timezone, name: "Asia/Colombo", abbrev: "+0530", utc_offset: "05:30" });
      for (const [userId, name] of [[id.viewer, "Viewer"], [id.userA, "Member A"], [id.userB, "Member B"]]) {
        await insert("users", { id: userId, name, email: `${userId}@example.test`, timezone_id: id.timezone });
      }
      await insert("organizations", { id: id.organization, organization_name: "Org", user_id: id.viewer, hours_per_day: 8 });
      await insert("organization_working_days", {
        organization_id: id.organization,
        monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false,
      });
      await insert("organization_holidays", {
        organization_id: id.organization, holiday_type_id: randomUUID(), name: "Yearly", date: "2020-11-04", is_recurring: true,
      });
      for (const [teamId, name] of [[id.team1, "Team 1"], [id.team2, "Team 2"]]) {
        await insert("teams", { id: teamId, name, user_id: id.viewer, organization_id: id.organization });
      }
      for (const [memberId, teamId, userId, active] of [
        [id.a1, id.team1, id.userA, true], [id.a2, id.team2, id.userA, true], [id.b1, id.team1, id.userB, false],
      ]) {
        await insert("team_members", { id: memberId, team_id: teamId, user_id: userId, role_id: randomUUID(), active });
      }
      for (const [projectId, teamId, key] of [[id.p1, id.team1, "P1"], [id.p2, id.team1, "P2"], [id.p3, id.team2, "P3"]]) {
        await insert("projects", { id: projectId, team_id: teamId, name: key, key, owner_id: id.viewer, status_id: randomUUID(), priority_id: randomUUID() });
      }
      await insert("archived_projects", { user_id: id.viewer, project_id: id.p2 });
      const tasks: [string, string, boolean | null, boolean][] = [
        [id.task1, id.p1, true, false], [id.archivedTask, id.p1, null, true], [id.task2, id.p2, true, false],
        [id.task3, id.p3, true, false], [id.taskB, id.p1, false, false],
      ];
      for (const [index, [taskId, projectId, billable, archived]] of tasks.entries()) {
        await insert("tasks", {
          id: taskId, project_id: projectId, name: `Task ${index}`, task_no: index + 1, billable, archived,
          priority_id: randomUUID(), reporter_id: id.viewer, status_id: randomUUID(),
        });
      }
      const logs: [string, string, string, number, string][] = [
        // 01:30 on 1 November for the viewer: inside the period.
        [id.editedLog, id.task1, id.userA, 3600, "2026-10-31T20:00:00Z"],
        // 00:30 on 1 December for the viewer: outside it.
        [randomUUID(), id.task1, id.userA, 3600, "2026-11-30T19:00:00Z"],
        [randomUUID(), id.archivedTask, id.userA, 1800, "2026-11-10T06:00:00Z"],
        [randomUUID(), id.task2, id.userA, 7200, "2026-11-11T06:00:00Z"],
        [randomUUID(), id.task3, id.userA, 3600, "2026-11-12T06:00:00Z"],
        [randomUUID(), id.taskB, id.userB, 5400, "2026-11-13T06:00:00Z"],
      ];
      for (const [logId, taskId, userId, seconds, createdAt] of logs) {
        await insert("task_work_log", {
          id: logId, task_id: taskId, user_id: userId, time_spent: seconds,
          created_at: createdAt, updated_at: createdAt,
        });
      }
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
  });

  afterAll(async () => {
    await db.pool.end();
  });

  const user = { id: id.viewer, team_id: id.team1 };

  const timeSheet = async (body: Record<string, unknown> = {}, query: Record<string, unknown> = {}) => {
    const req = createMockRequest({
      user,
      query,
      body: {
        teams: [id.team1, id.team2], projects: [], categories: [], noCategory: true,
        members: [id.a1, id.a2], all_members_selected: true, date_range: range,
        billable: { billable: true, nonBillable: true },
        ...body,
      },
    });
    const res = createMockResponse();
    await ReportingAllocationController.getMemberTimeSheets(req, res);
    expect(res.body).toMatchObject({ done: true });
    return res.body.body;
  };

  const timeLogs = async (body: Record<string, unknown> = {}) => {
    const req = createMockRequest({ user, body: { date_from: range[0], date_to: range[1], ...body } });
    const res = createMockResponse();
    await ReportingTimeLogsController.getTimeLogs(req, res);
    expect(res.body).toMatchObject({ done: true });
    return res.body.body;
  };

  it("counts one row per person, with archived work and deactivated members' time", async () => {
    const { filteredRows, totals } = await timeSheet();

    expect(totals.total_time_logs).toBe("6.00");
    expect(filteredRows).toHaveLength(2);
    expect(filteredRows.find((row: any) => row.user_id === id.userA)).toMatchObject({
      logged_time: 16200, total_working_hours: 160, deactivated: false,
    });
    expect(filteredRows.find((row: any) => row.user_id === id.userB)).toMatchObject({
      logged_time: 5400, total_working_hours: 0, deactivated: true,
    });
    expect(totals.total_estimated_hours).toBe("160");
    expect(totals.total_utilization).toBe("3.8");
    expect(totals.capacity_breakdown.reduce((sum: number, team: any) => sum + team.total_capacity, 0)).toBe(160);
    expect(totals.utilization_thresholds).toEqual({ min: 90, max: 110 });
  });

  it("agrees with Time Logs for the same team and period", async () => {
    const sheet = await timeSheet({ teams: [id.team1] });
    const logs = await timeLogs();

    expect(Number(logs.total_seconds)).toBe(18000);
    expect(Number(sheet.totals.total_time_logs) * 3600).toBe(18000);
  });

  it("leaves out the viewer's archived projects only when asked to", async () => {
    const { totals } = await timeSheet({}, { archived: "false" });

    expect(totals.total_time_logs).toBe("4.00");
  });

  it.each([true, false])("agrees with Time Logs when archived projects are included: %s", async archived => {
    const sheet = await timeSheet({ teams: [id.team1] }, { archived: String(archived) });
    const logs = await timeLogs({ archived });
    const expected = archived ? 18000 : 10800;

    expect(Number(logs.total_seconds)).toBe(expected);
    expect(Number(sheet.totals.total_time_logs) * 3600).toBe(expected);
  });

  it("treats a task with no billable flag as non-billable in both reports", async () => {
    const billable = { billable: false, nonBillable: true };
    const sheet = await timeSheet({ teams: [id.team1], billable });
    const logs = await timeLogs({ billable });

    expect(sheet.totals.total_time_logs).toBe("2.00");
    expect(Number(logs.total_seconds)).toBe(7200);
  });

  it("leaves a viewer-archived project out of the allocation member totals too", async () => {
    const memberSeconds = async (includeArchived: boolean) => {
      const { userTimeLogs } = await ReportingAllocationController.getTimeLoggedByProjects(
        [id.p1, id.p2, id.p3], [id.userA], "", range, includeArchived, id.viewer,
        { billable: true, nonBillable: true }, true
      );
      return userTimeLogs[0].totalUsersTime;
    };

    expect((await memberSeconds(true)) - (await memberSeconds(false))).toBe(7200);
  });

  it("measures a member's contribution against every task they could be counted on", async () => {
    const client = await db.connect();
    try {
      await client.query("SET session_replication_role = replica");
      const projectMember = randomUUID();
      await client.query(
        "INSERT INTO project_members (id, team_member_id, project_id, project_access_level_id, role_id) VALUES ($1, $2, $3, $4, $5)",
        [projectMember, id.a1, id.p1, randomUUID(), randomUUID()]
      );
      await client.query(
        "INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by) VALUES ($1, $2, $3, $4)",
        [id.archivedTask, projectMember, id.a1, id.viewer]
      );
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }

    const [project] = await ReportingMembersController.getMemberProjectsData(id.team1, id.a1, "", [], true, id.viewer);

    expect(project).toMatchObject({ task_count: 1, project_task_count: 3, contribution: "33" });
  });

  it("runs the member overview counts for a preset period", async () => {
    const stats = await (ReportingOverviewController as any).getMemberStats(id.a1, "LAST_WEEK", [], false, id.viewer);

    expect(stats).toMatchObject({ completed: 0, assigned: 0 });
  });

  const changes = async (since?: string, body: Record<string, unknown> = {}) => {
    const req = createMockRequest({
      user, body: { date_from: range[0], date_to: range[1], changes_since: since, ...body },
    });
    const res = createMockResponse();
    await ReportingTimeLogsController.getTimeLogChanges(req, res);
    expect(res.body).toMatchObject({ done: true });
    return res.body.body;
  };

  const snapshots = async () => ({
    sheet: (await timeSheet()).totals.view_snapshot as string,
    logs: (await changes()).view_snapshot as string,
  });

  const since = async (seen: { sheet: string; logs: string }) => {
    const sheet = (await timeSheet({ changes_since: seen.sheet })).totals;
    const logs = await changes(seen.logs);
    return {
      sheet: [sheet.changed_entries, sheet.removed_entries],
      logs: [logs.changed_entries, logs.removed_entries],
    };
  };

  const addLog = async (userId: string, taskId: string, createdAt: string) => {
    const logId = randomUUID();
    await db.query(
      "INSERT INTO task_work_log (id, time_spent, task_id, user_id, created_at) VALUES ($1, 60, $2, $3, $4)",
      [logId, taskId, userId, createdAt]
    );
    return logId;
  };

  it("reports an entry edited since the report was last viewed, once", async () => {
    const seen = await snapshots();
    expect(await since(seen)).toEqual({ sheet: [0, 0], logs: [0, 0] });

    await db.query("UPDATE task_work_log SET time_spent = 3601 WHERE id = $1", [id.editedLog]);

    expect(await since(seen)).toEqual({ sheet: [1, 0], logs: [1, 0] });
    expect(await since(await snapshots())).toEqual({ sheet: [0, 0], logs: [0, 0] });
  });

  it("neither misses an edit committing during the view nor repeats one already shown", async () => {
    const writer = await db.connect();
    let seen: { sheet: string; logs: string };
    try {
      await writer.query("BEGIN");
      await writer.query("UPDATE task_work_log SET time_spent = 3602 WHERE id = $1", [id.editedLog]);
      // Committed while the other write is still open: this view includes it.
      await addLog(id.userA, id.task1, "2026-11-20T07:00:00Z");
      seen = await snapshots();
      expect(await since(seen)).toEqual({ sheet: [0, 0], logs: [0, 0] });
      await writer.query("COMMIT");
    } finally {
      writer.release();
    }

    expect(await since(seen)).toEqual({ sheet: [1, 0], logs: [1, 0] });
  });

  it("counts imported past work as a new entry", async () => {
    const seen = await snapshots();
    await addLog(id.userA, id.task1, "2026-11-20T06:00:00Z");

    expect(await since(seen)).toEqual({ sheet: [1, 0], logs: [1, 0] });
  });

  it("reports deleted entries and entries moved out of the period", async () => {
    const deleted = await addLog(id.userA, id.task1, "2026-11-21T06:00:00Z");
    const moved = await addLog(id.userA, id.task1, "2026-11-22T06:00:00Z");
    const seen = await snapshots();

    await db.query("DELETE FROM task_work_log WHERE id = $1", [deleted]);
    await db.query("UPDATE task_work_log SET created_at = '2026-12-02T06:00:00Z' WHERE id = $1", [moved]);

    expect(await since(seen)).toEqual({ sheet: [0, 2], logs: [0, 2] });
  });

  it("counts an entry moved within the period as edited, not removed", async () => {
    const moved = await addLog(id.userA, id.task1, "2026-11-23T06:00:00Z");
    const seen = await snapshots();

    await db.query("UPDATE task_work_log SET created_at = '2026-11-24T06:00:00Z' WHERE id = $1", [moved]);

    expect(await since(seen)).toEqual({ sheet: [1, 0], logs: [1, 0] });
  });

  it("ignores an entry added and removed between two views", async () => {
    const seen = await snapshots();
    const brief = await addLog(id.userA, id.task1, "2026-11-25T06:00:00Z");
    await db.query("DELETE FROM task_work_log WHERE id = $1", [brief]);

    expect(await since(seen)).toEqual({ sheet: [0, 0], logs: [0, 0] });
  });

  it("reports the entries of a deleted task as removed", async () => {
    const taskId = randomUUID();
    const client = await db.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO tasks (id, project_id, name, task_no, billable, priority_id, reporter_id, status_id)
         VALUES ($1, $2, 'Short lived', 99, TRUE, $3, $4, $5)`,
        [taskId, id.p1, randomUUID(), id.viewer, randomUUID()]
      );
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
    await addLog(id.userA, taskId, "2026-11-26T06:00:00Z");
    const seen = await snapshots();

    const searched = (await changes(undefined, { search: "Short lived" })).view_snapshot;

    await db.query("DELETE FROM tasks WHERE id = $1", [taskId]);

    expect(await since(seen)).toEqual({ sheet: [0, 1], logs: [0, 1] });
    // The task can no longer be read, but a search for its name or key still finds what left.
    for (const search of ["Short lived", "P1-99"]) {
      expect(await changes(searched, { search })).toMatchObject({ removed_entries: 1 });
    }
  });

  it("records where an entry ended up when its task is deleted during an edit", async () => {
    const taskId = randomUUID();
    const setup = await db.connect();
    try {
      await setup.query("SET session_replication_role = replica");
      await setup.query(
        `INSERT INTO tasks (id, project_id, name, task_no, billable, priority_id, reporter_id, status_id)
         VALUES ($1, $2, 'Deleted mid edit', 98, TRUE, $3, $4, $5)`,
        [taskId, id.p1, randomUUID(), id.viewer, randomUUID()]
      );
    } finally {
      await setup.query("SET session_replication_role = DEFAULT");
      setup.release();
    }
    const logId = await addLog(id.userA, taskId, "2026-11-18T06:00:00Z");
    const editor = await db.connect();
    const deleter = await db.connect();
    let seen: string;
    try {
      await editor.query("BEGIN");
      await editor.query("UPDATE task_work_log SET created_at = '2026-11-19T06:00:00Z' WHERE id = $1", [logId]);
      await deleter.query("BEGIN");
      const pid = (await deleter.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const deletion = deleter.query("DELETE FROM tasks WHERE id = $1", [taskId]);
      const blocked = async () => (await db.query("SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [pid])).rows[0].blocked;
      const waiting = async () => {
        const deadline = Date.now() + 3000;
        while (!(await blocked())) {
          if (Date.now() > deadline) throw new Error("the deletion never waited on the edit");
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      };
      // A deletion that fails or finishes instead of waiting ends the test with that outcome.
      await Promise.race([
        waiting(),
        deletion.then(() => { throw new Error("the deletion did not wait on the edit"); }),
      ]);
      await editor.query("COMMIT");
      await deletion;
      // The edit is committed and the deletion not yet: this view shows the entry on its new day.
      seen = (await timeSheet({ date_range: ["2026-11-19", "2026-11-19"] })).totals.view_snapshot;
      await deleter.query("COMMIT");
    } finally {
      // Ends whatever a failure left open; after the commits there is nothing to roll back.
      await editor.query("ROLLBACK");
      await deleter.query("ROLLBACK");
      editor.release();
      deleter.release();
    }

    const { totals } = await timeSheet({ date_range: ["2026-11-19", "2026-11-19"], changes_since: seen });
    expect([totals.changed_entries, totals.removed_entries]).toEqual([0, 1]);
  });

  it("reports an entry whose new description no longer matches the search as removed", async () => {
    const logId = await addLog(id.userA, id.task1, "2026-11-27T06:00:00Z");
    await db.query("UPDATE task_work_log SET description = 'invoice' WHERE id = $1", [logId]);
    const seen = (await changes()).view_snapshot;

    await db.query("UPDATE task_work_log SET description = 'meeting' WHERE id = $1", [logId]);

    expect(await changes(seen, { search: "invoice" })).toMatchObject({ changed_entries: 0, removed_entries: 1 });
    expect(await changes(seen, { search: "meeting" })).toMatchObject({ changed_entries: 1, removed_entries: 0 });
    // Both descriptions match this one.
    expect(await changes(seen, { search: "i" })).toMatchObject({ changed_entries: 1, removed_entries: 0 });
    expect(await changes(seen)).toMatchObject({ changed_entries: 1, removed_entries: 0 });
  });

  it("judges a removal by where the entry was when last viewed, not by places it passed through", async () => {
    const logId = await addLog(id.userA, id.task1, "2026-11-28T06:00:00Z");
    const on = async (day: string, changes_since?: string) => {
      const { totals } = await timeSheet({ date_range: [day, day], changes_since });
      return { seen: totals.view_snapshot as string, counts: [totals.changed_entries, totals.removed_entries] };
    };
    const was = (await on("2026-11-28")).seen;
    const passed = (await on("2026-11-29")).seen;

    for (const to of ["2026-11-29T06:00:00Z", "2026-11-30T06:00:00Z"]) {
      await db.query("UPDATE task_work_log SET created_at = $2 WHERE id = $1", [logId, to]);
    }

    expect((await on("2026-11-28", was)).counts).toEqual([0, 1]);
    expect((await on("2026-11-29", passed)).counts).toEqual([0, 0]);
  });

  it("counts an entry moved between two people in the report once, as changed", async () => {
    const logId = await addLog(id.userA, id.task1, "2026-11-27T07:00:00Z");
    const everyone = { teams: [id.team1], members: [id.a1, id.b1] };
    const onlyA = { teams: [id.team1], members: [id.a1], all_members_selected: false };
    const both = (await timeSheet(everyone)).totals.view_snapshot;
    const alone = (await timeSheet(onlyA)).totals.view_snapshot;

    await db.query("UPDATE task_work_log SET user_id = $2 WHERE id = $1", [logId, id.userB]);

    const shared = (await timeSheet({ ...everyone, changes_since: both })).totals;
    expect([shared.changed_entries, shared.removed_entries]).toEqual([1, 0]);
    const left = (await timeSheet({ ...onlyA, changes_since: alone })).totals;
    expect([left.changed_entries, left.removed_entries]).toEqual([0, 1]);
  });

  it("records the band that was replaced when the thresholds are saved", async () => {
    const save = async (min: number, max: number) => {
      const res = createMockResponse();
      await AdminCenterOrganizationController.updateUtilizationThresholds(
        createMockRequest({ user: { id: id.viewer, owner_id: id.viewer }, body: { min, max } }), res
      );
      expect(res.body).toMatchObject({ done: true });
      return res.body.body;
    };

    expect(Number((await save(80, 100)).utilization_optimal_min_threshold_percent)).toBe(80);
    expect(Number((await save(90, 110)).utilization_optimal_max_threshold_percent)).toBe(110);
  });

  it("starts all-time capacity no later than the first logged day", async () => {
    const { totals } = await timeSheet({ date_range: [], duration: "ALL_TIME" });

    // The earliest log is 01:30 on 1 November for the viewer; the projects were created later.
    expect(totals.resolved_range.from).toBe("2026-11-01");
  });

  it("starts all-time capacity from counted time only", async () => {
    // A non-billable entry from before every project existed.
    await db.query(
      "INSERT INTO task_work_log (time_spent, task_id, user_id, created_at) VALUES (60, $1, $2, $3)",
      [id.taskB, id.userB, "2026-10-05T06:00:00Z"]
    );
    const allTime = { date_range: [], duration: "ALL_TIME" };

    expect((await timeSheet(allTime)).totals.resolved_range.from).toBe("2026-10-05");
    const billableOnly = await timeSheet({ ...allTime, billable: { billable: true, nonBillable: false } });
    expect(billableOnly.totals.resolved_range.from).toBe("2026-11-01");
  });

  it("lists past members when everyone is selected from an empty picker, and nobody once cleared", async () => {
    const everyone = await timeSheet({ members: [], all_members_selected: true });
    expect(everyone.filteredRows.map((row: any) => row.user_id)).toEqual([id.userB]);

    const cleared = await timeSheet({ members: [], all_members_selected: false });
    expect(cleared.filteredRows).toHaveLength(0);
  });

  it("judges time logged against no capacity as over, per row and in total", async () => {
    // 7 November 2026 is a Saturday.
    await db.query(
      "INSERT INTO task_work_log (time_spent, task_id, user_id, created_at) VALUES (3600, $1, $2, $3)",
      [id.task1, id.userA, "2026-11-07T06:00:00Z"]
    );
    const { filteredRows, totals } = await timeSheet({ date_range: ["2026-11-07", "2026-11-07"] });

    expect(totals.utilization_state).toBe("over");
    expect(filteredRows.find((row: any) => row.user_id === id.userA).utilization_state).toBe("over");
  });

  it("runs the member and project reports over the viewer's days", async () => {
    const call = async (handler: (req: any, res: any) => Promise<unknown>, request: Record<string, unknown>) => {
      const res = createMockResponse();
      await handler.call(ReportingMembersController, createMockRequest({ user, ...request }), res);
      expect(res.body).toMatchObject({ done: true });
      return res.body.body;
    };
    const member = { team_member_id: id.a1, team_id: id.team1 };

    // The entry logged at 20:00 UTC on 31 October is on 1 November in Colombo.
    const days = await call(ReportingMembersController.getMemberTimelogs, {
      body: { ...member, date_range: ["2026-11-01", "2026-11-01"], billable: { billable: true, nonBillable: true } },
    });
    expect(days.map((day: any) => day.log_day)).toEqual(["2026-11-01"]);

    const projectDays = await call(ReportingProjectsController.getProjectTimeLogs, {
      body: { id: id.p1, date_range: ["2026-11-01", "2026-11-01"] },
    });
    expect(projectDays.map((day: any) => day.log_day)).toEqual(["2026-11-01"]);

    for (const query of [{ date_range: range.join(",") }, { duration: "LAST_WEEK" }, { duration: "ALL_TIME", archived: "false" }]) {
      await call(ReportingMembersController.getMemberTaskStats, { query: { team_member_id: id.a1, ...query } });
    }
    await call(ReportingMembersController.getMemberActivities, { body: { ...member, duration: "LAST_WEEK" } });

    for (const dateRange of [range, []]) {
      const members = await ReportingMembersController.getMembers(
        id.team1, "", [], 10, 0, "", [], "LAST_WEEK", dateRange, false, id.viewer, { user, query: {} }
      );
      expect(Number(members.total)).toBeGreaterThan(0);
    }
  });
});
