import { PassThrough } from "stream";
import Excel from "exceljs";
import { Pool } from "pg";

/**
 * Seed and runner for the report suites (S12). Every id is fixed, so generated SQL, parameters and
 * results are the same on every run.
 */
const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const IDS = {
  org: uid(1),
  team: uid(2),
  owner: uid(10), lead: uid(11), ann: uid(12), bob: uid(13),
  ownerMember: uid(20), leadMember: uid(21), annMember: uid(22), bobMember: uid(23),
  ownerRole: uid(30), leadRole: uid(31), memberRole: uid(32),
  alpha: uid(40), beta: uid(41),
  billableTask: uid(50), internalTask: uid(51), betaTask: uid(52),
};

export async function seedReportData(pool: Pool): Promise<void> {
  const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);
  const one = async (sql: string): Promise<string> => (await q(sql)).rows[0].id as string;
  const utc = await one("SELECT id FROM timezones WHERE name = 'UTC'");
  const people: Array<[string, string]> = [[IDS.owner, "Olive Owner"], [IDS.lead, "Lee Lead"], [IDS.ann, "Ann Member"], [IDS.bob, "Bob Member"]];
  for (const [id, name] of people) {
    await q("INSERT INTO users (id, name, email, timezone_id) VALUES ($1, $2, $3, $4)",
      [id, name, `${name.split(" ")[0].toLowerCase()}@example.test`, utc]);
  }
  await q("INSERT INTO organizations (id, organization_name, user_id) VALUES ($1, 'Acme', $2)", [IDS.org, IDS.owner]);
  await q("INSERT INTO organization_working_days (organization_id) VALUES ($1)", [IDS.org]);
  await q("INSERT INTO teams (id, name, user_id, organization_id) VALUES ($1, 'Design', $2, $3)", [IDS.team, IDS.owner, IDS.org]);
  for (const [id, name, owner, admin] of [[IDS.ownerRole, "Owner", true, false], [IDS.leadRole, "Team Lead", false, false], [IDS.memberRole, "Member", false, false]] as const) {
    await q("INSERT INTO roles (id, name, team_id, owner, admin_role) VALUES ($1, $2, $3, $4, $5)", [id, name, IDS.team, owner, admin]);
  }
  const members: Array<[string, string, string, string | null]> = [
    [IDS.ownerMember, IDS.owner, IDS.ownerRole, null],
    [IDS.leadMember, IDS.lead, IDS.leadRole, null],
    [IDS.annMember, IDS.ann, IDS.memberRole, IDS.leadMember],
    [IDS.bobMember, IDS.bob, IDS.memberRole, IDS.leadMember],
  ];
  for (const [id, userId, roleId, reportsTo] of members) {
    await q(`INSERT INTO team_members (id, user_id, team_id, role_id, reports_to_member_id, created_at)
             VALUES ($1, $2, $3, $4, $5, '2025-01-01T00:00:00Z')`, [id, userId, IDS.team, roleId, reportsTo]);
  }
  const projectStatus = await one("SELECT id FROM sys_project_statuses ORDER BY sort_order, name LIMIT 1");
  const projectPriority = await one("SELECT id FROM sys_project_priorities ORDER BY value, name LIMIT 1");
  const taskPriority = await one("SELECT id FROM task_priorities ORDER BY value LIMIT 1");
  const category = await one("SELECT id FROM sys_task_status_categories WHERE is_todo ORDER BY name LIMIT 1");
  for (const [projectId, name, key, taskRows] of [
    [IDS.alpha, "Alpha", "AL", [[IDS.billableTask, "Wireframes", true, 1], [IDS.internalTask, "Standup", false, 2]]],
    [IDS.beta, "Beta", "BE", [[IDS.betaTask, "Research", true, 1]]],
  ] as const) {
    await q(`INSERT INTO projects (id, name, key, team_id, owner_id, status_id, priority_id, hours_per_day, estimated_man_days, estimated_working_days)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 8, 5, 5)`, [projectId, name, key, IDS.team, IDS.owner, projectStatus, projectPriority]);
    const statusId = (await q(
      "INSERT INTO task_statuses (name, project_id, team_id, category_id) VALUES ('To do', $1, $2, $3) RETURNING id",
      [projectId, IDS.team, category])).rows[0].id;
    for (const [taskId, taskName, billable, taskNo] of taskRows) {
      await q(`INSERT INTO tasks (id, name, task_no, priority_id, project_id, reporter_id, status_id, billable, total_minutes, sort_order)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 600, $3::bigint)`, [taskId, taskName, taskNo, taskPriority, projectId, IDS.owner, statusId, billable]);
    }
  }
}

let logSequence = 0;
/** One log with a fixed id, so rows and change lists keep their order. */
export async function insertLog(pool: Pool, userId: string, taskId: string, at: string, hours: number): Promise<void> {
  logSequence += 1;
  await pool.query(
    "INSERT INTO task_work_log (id, task_id, user_id, time_spent, created_at, description) VALUES ($1, $2, $3, $4, $5, $6)",
    [uid(1000 + logSequence), taskId, userId, Math.round(hours * 3600), at, `entry ${logSequence}`]);
}

export interface CapturedResponse {
  status: number;
  headers: Record<string, string>;
  /** The JSON body, or the text of a CSV, or the cells of a workbook. */
  body: unknown;
}

const workbookCells = async (buffer: Buffer): Promise<string[][]> => {
  const workbook = new Excel.Workbook();
  await workbook.xlsx.load(buffer as any);
  return workbook.worksheets.flatMap(sheet => {
    const rows: string[][] = [[`# ${sheet.name}`]];
    sheet.eachRow({ includeEmpty: false }, row => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, cell => {
        const value = cell.value instanceof Date ? cell.value.toISOString() : JSON.stringify(cell.value);
        cells.push(`${cell.address}=${value}`);
      });
      rows.push(cells);
    });
    return rows;
  });
};

/** Calls a controller as Express would, including handlers that stream a file into the response. */
export async function call(handler: (req: any, res: any) => Promise<unknown>, req: Record<string, unknown>): Promise<CapturedResponse> {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on("data", chunk => chunks.push(Buffer.from(chunk)));
  const ended = new Promise<void>(resolve => stream.on("end", () => resolve()));
  let status = 200;
  let json: unknown;
  const headers: Record<string, string> = {};
  const res = Object.assign(stream, {
    status(code: number) { status = code; return res; },
    send(payload: unknown) { json = payload; stream.end(); return res; },
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = String(value); },
  });
  await handler({ body: {}, query: {}, params: {}, ...req }, res);
  await ended;

  const buffer = Buffer.concat(chunks);
  let body: unknown = json === undefined ? undefined : JSON.parse(JSON.stringify(json));
  if (json === undefined) {
    body = buffer.subarray(0, 2).toString() === "PK" ? await workbookCells(buffer) : buffer.toString("utf8");
  }
  return { status, headers, body };
}

const MONTH = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";

/** Removes what changes between runs: today's date in file names, and database snapshots. */
export function stable(value: unknown): unknown {
  const today = new RegExp(`${MONTH}-\\d{2}-\\d{4}`, "g");
  return JSON.parse(
    JSON.stringify(value ?? null, (key, item) => {
      if (key === "view_snapshot" || key === "generated_at") return "<volatile>";
      if (typeof item !== "string") return item;
      return item.replace(today, "<today>").replace(/Exported on : [^"\\]+/g, "Exported on : <today>");
    })
  );
}
