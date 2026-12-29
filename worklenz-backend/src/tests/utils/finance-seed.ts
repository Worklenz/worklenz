import { Pool } from "pg";
import { IDS, insertLog, seedReportData } from "./report-harness";

/**
 * What the S13 reports need on top of the S12 seed: rate cards, members with rates, assignees,
 * budgets, fixed costs and one parent task with a subtask. Ids are fixed, as in the S12 seed.
 */
const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const FINANCE_IDS = {
  designer: uid(70), developer: uid(71),
  alphaDesigner: uid(72), alphaDeveloper: uid(73), betaDeveloper: uid(74),
  annAlpha: uid(80), bobAlpha: uid(81), bobBeta: uid(82), leadBeta: uid(83),
  parentTask: uid(60), childTask: uid(61),
};
const F = FINANCE_IDS;

export async function seedFinanceData(pool: Pool): Promise<void> {
  await seedReportData(pool);
  const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);

  await q("UPDATE organizations SET hours_per_day = 8, calculation_method = 'hourly' WHERE id = $1", [IDS.org]);
  await q("UPDATE users SET active_team = $1", [IDS.team]);
  await q("UPDATE projects SET budget = 2000, end_date = '2026-03-31T00:00:00Z'");

  for (const [id, name] of [[F.designer, "Designer"], [F.developer, "Developer"]]) {
    await q("INSERT INTO job_titles (id, name, team_id) VALUES ($1, $2, $3)", [id, name, IDS.team]);
  }
  for (const [id, project, title, rate, manDay] of [
    [F.alphaDesigner, IDS.alpha, F.designer, 50, 400],
    [F.alphaDeveloper, IDS.alpha, F.developer, 80, 640],
    [F.betaDeveloper, IDS.beta, F.developer, 60, 480],
  ]) {
    await q(`INSERT INTO finance_project_rate_card_roles (id, project_id, job_title_id, rate, man_day_rate)
             VALUES ($1, $2, $3, $4, $5)`, [id, project, title, rate, manDay]);
  }
  const access = (await q("SELECT id FROM project_access_levels ORDER BY name LIMIT 1")).rows[0].id;
  for (const [id, member, project, card] of [
    [F.annAlpha, IDS.annMember, IDS.alpha, F.alphaDesigner],
    [F.bobAlpha, IDS.bobMember, IDS.alpha, F.alphaDeveloper],
    [F.bobBeta, IDS.bobMember, IDS.beta, F.betaDeveloper],
    [F.leadBeta, IDS.leadMember, IDS.beta, F.betaDeveloper],
  ]) {
    await q(`INSERT INTO project_members (id, team_member_id, project_access_level_id, project_id, role_id, project_rate_card_role_id)
             VALUES ($1, $2, $3, $4, $5, $6)`, [id, member, access, project, IDS.memberRole, card]);
  }

  const template = (await q("SELECT priority_id, status_id FROM tasks WHERE id = $1", [IDS.billableTask])).rows[0];
  for (const [id, name, parent, taskNo] of [
    [F.parentTask, "Build", null, 3],
    [F.childTask, "Build header", F.parentTask, 4],
  ]) {
    await q(`INSERT INTO tasks (id, name, task_no, priority_id, project_id, reporter_id, status_id, billable, total_minutes, sort_order, parent_task_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, 120, $3::bigint, $8)`,
      [id, name, taskNo, template.priority_id, IDS.alpha, IDS.owner, template.status_id, parent]);
  }
  await q("UPDATE tasks SET fixed_cost = 100 WHERE id = $1", [IDS.billableTask]);

  for (const [task, member, projectMember] of [
    [IDS.billableTask, IDS.annMember, F.annAlpha],
    [IDS.billableTask, IDS.bobMember, F.bobAlpha],
    [IDS.internalTask, IDS.annMember, F.annAlpha],
    [F.childTask, IDS.annMember, F.annAlpha],
    [IDS.betaTask, IDS.bobMember, F.bobBeta],
  ]) {
    await q("INSERT INTO tasks_assignees (task_id, project_member_id, team_member_id, assigned_by) VALUES ($1, $2, $3, $4)",
      [task, projectMember, member, IDS.owner]);
  }
}

/** Fixed logs in March 2026, plus one in the current month so the monthly trends are not all zero. */
export async function seedFinanceLogs(pool: Pool): Promise<void> {
  await insertLog(pool, IDS.ann, IDS.billableTask, "2026-03-03T09:00:00Z", 6);
  await insertLog(pool, IDS.ann, IDS.internalTask, "2026-03-10T09:00:00Z", 2);
  await insertLog(pool, IDS.bob, IDS.betaTask, "2026-03-04T09:00:00Z", 4);
  await insertLog(pool, IDS.bob, IDS.billableTask, "2026-03-18T09:00:00Z", 3);
  await insertLog(pool, IDS.lead, IDS.betaTask, "2026-03-24T09:00:00Z", 1.5);
  await insertLog(pool, IDS.ann, FINANCE_IDS.childTask, "2026-03-05T09:00:00Z", 2);
  const now = new Date();
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 12)).toISOString();
  await insertLog(pool, IDS.bob, IDS.billableTask, thisMonth, 1);
}
