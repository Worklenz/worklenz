jest.mock("../config/db", () => ({
  __esModule: true,
  default: { query: jest.fn(), connect: jest.fn() },
}));
jest.mock("../shared/storage", () => ({
  getStorageUrl: jest.fn(() => "http://storage"),
  getRootDir: jest.fn(() => "files"),
  getKey: jest.fn((teamId: string, projectId: string, id: string, ext: string) => `${teamId}/${projectId}/${id}.${ext}`),
  getTaskAttachmentKey: jest.fn(
    (teamId: string, projectId: string, taskId: string, commentId: string, id: string, ext: string) =>
      `${teamId}/${projectId}/${taskId}/${commentId}/${id}.${ext}`
  ),
  copyObject: jest.fn().mockResolvedValue(true),
}));
jest.mock("../decorators/handle-exceptions", () => ({
  __esModule: true,
  default: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) => descriptor,
}));

import fs from "fs";
import path from "path";
import type { PoolClient } from "pg";
import db from "../config/db";
import TeamFilesController from "../controllers/team-files-controller";
import ReportingAllTasksController from "../controllers/reporting/reporting-all-tasks-controller";
import TaskDuplicateController from "../controllers/task-duplicate-controller";
import { fetchAttachmentsForExport } from "../services/task-export/task-export-data";
import { getUsedStorage } from "../shared/paddle-utils";
import { UserAnalyticsService } from "../services/user-analytics-service";
import { PlanRecommendationService } from "../services/plan-recommendation-service";
import { createMockRequest, createMockResponse } from "./utils/express-mock";
import { createQueryResult } from "./utils/db-mock";

const queryMock = db.query as jest.MockedFunction<typeof db.query>;

interface PrivateDuplicateController {
  collectAttachmentTreeCopyTasks(
    originalTaskId: string,
    newTaskId: string,
    destinationProjectId: string,
    client: PoolClient,
    copyTasks: Array<{ sourceKey: string; destinationKey: string }>
  ): Promise<void>;
  copyAttachmentFiles(
    originalTaskId: string,
    newTaskId: string,
    destinationProjectId?: string,
    client?: PoolClient
  ): Promise<void>;
}

const privateDuplicate = TaskDuplicateController as unknown as PrivateDuplicateController;

const repoBackendRoot = path.resolve(__dirname, "../..");

describe("task_attachments pending row exclusion", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("filters pending rows in TeamFilesController.getTaskAttachments", async () => {
    queryMock.mockResolvedValueOnce(createQueryResult([]));
    const req = createMockRequest({
      user: { id: "user-1", team_id: "team-1", owner: true },
      query: {},
    });
    const res = createMockResponse();

    await TeamFilesController.getTaskAttachments(req, res);

    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("FROM task_attachments ta");
    expect(sql).toContain("ta.status = 'active'");
  });

  it("filters pending rows in ReportingAllTasksController.getTasksData", async () => {
    queryMock
      .mockResolvedValueOnce(createQueryResult([]))
      .mockResolvedValueOnce(createQueryResult([{ total: "0" }]))
      .mockResolvedValueOnce(createQueryResult([{}]));
    const req = createMockRequest({
      user: { id: "user-1", team_id: "team-1", owner: true },
    });

    await ReportingAllTasksController.getTasksData(req, {
      size: 10,
      index: 0,
      projects: [],
    } as never);

    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain(
      "(SELECT COUNT(*) FROM task_attachments WHERE task_id = t.id AND status = 'active') AS attachments_count"
    );
  });

  it("filters pending rows in fetchAttachmentsForExport", async () => {
    queryMock
      .mockResolvedValueOnce(createQueryResult([{ key: "PRJ" }]))
      .mockResolvedValueOnce(createQueryResult([]));

    await fetchAttachmentsForExport("11111111-1111-4111-8111-111111111111");

    const [sql] = queryMock.mock.calls[1];
    expect(sql).toContain("FROM task_attachments ta");
    expect(sql).toContain("AND ta.status = 'active'");
  });

  it("counts pending rows in getUsedStorage so they reserve quota", async () => {
    queryMock.mockResolvedValueOnce(createQueryResult([{ used_storage: "42" }]));

    const used = await getUsedStorage("user-1");

    expect(used).toBe("42");
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("FROM task_attachments");
    expect(sql).not.toContain("status");
  });

  it("filters pending rows inside LEFT JOIN ON clauses in UserAnalyticsService", async () => {
    const analytics = UserAnalyticsService as unknown as {
      getBasicUsageMetrics(orgId: string): Promise<unknown>;
      calculateTeamCollaborationIndex(orgId: string): Promise<number>;
    };
    queryMock.mockResolvedValueOnce(
      createQueryResult([{ total_users: 1, active_users: 1, total_projects: 1, active_projects: 1, storage_used: 0 }])
    );
    await analytics.getBasicUsageMetrics("org-1");
    expect(queryMock.mock.calls[0][0]).toContain(
      "LEFT JOIN task_attachments ta ON ta.team_id = ot.team_id AND ta.status = 'active'"
    );

    queryMock.mockResolvedValueOnce(
      createQueryResult([
        {
          total_members: 1,
          total_tasks: 1,
          assigned_tasks: 1,
          total_comments: 0,
          total_attachments: 0,
          total_time_logs: 0,
          total_projects: 1,
          collaborative_projects: 0,
          collaboration_index: 0.3,
        },
      ])
    );
    await analytics.calculateTeamCollaborationIndex("org-1");
    expect(queryMock.mock.calls[1][0]).toContain(
      "LEFT JOIN task_attachments ta ON ta.task_id = tasks.id AND ta.status = 'active'"
    );
  });

  it("filters pending rows inside LEFT JOIN ON clause in PlanRecommendationService", async () => {
    const planner = PlanRecommendationService as unknown as {
      calculateUsageMetrics(orgId: string): Promise<unknown>;
    };
    queryMock
      .mockResolvedValueOnce(
        createQueryResult([{ total_users: 1, active_users: 1, total_projects: 1, active_projects: 1, storage_used: 0 }])
      )
      .mockResolvedValueOnce(
        createQueryResult([{ time_tracking_usage: 0, gantt_usage: 0, custom_fields_usage: 0 }])
      );

    await planner.calculateUsageMetrics("org-1");

    expect(queryMock.mock.calls[0][0]).toContain(
      "LEFT JOIN task_attachments ta ON ta.team_id = t.id AND ta.status = 'active'"
    );
  });

  it("filters pending rows in TasksControllerV2 sort mapping and attachments_agg", () => {
    const source = fs.readFileSync(
      path.join(repoBackendRoot, "src/controllers/tasks-controller-v2.ts"),
      "utf8"
    );
    expect(source).toContain(
      "'attachments_count': \"(SELECT COUNT(*) FROM task_attachments WHERE task_id = t.id AND status = 'active')\""
    );
    expect(source).toMatch(/FROM task_attachments ta[\s\S]{0,160}AND ta\.status = 'active'/);
  });

  it("collectAttachmentTreeCopyTasks filters pending rows and consumes each new row once for identical files", async () => {
    const clientQuery = jest
      .fn()
      // originalAttachments
      .mockResolvedValueOnce(
        createQueryResult([
          { id: "orig-1", name: "report.pdf", size: 1024, type: "pdf", team_id: "team-1", project_id: "proj-1" },
          { id: "orig-2", name: "report.pdf", size: 1024, type: "pdf", team_id: "team-1", project_id: "proj-1" },
        ])
      )
      // newAttachments
      .mockResolvedValueOnce(
        createQueryResult([
          { id: "new-1", name: "report.pdf", size: 1024, type: "pdf", team_id: "team-1", project_id: "proj-2" },
          { id: "new-2", name: "report.pdf", size: 1024, type: "pdf", team_id: "team-1", project_id: "proj-2" },
        ])
      )
      // originalChildren / newChildren
      .mockResolvedValueOnce(createQueryResult([]))
      .mockResolvedValueOnce(createQueryResult([]));

    const copyTasks: Array<{ sourceKey: string; destinationKey: string }> = [];
    await privateDuplicate.collectAttachmentTreeCopyTasks(
      "orig-task",
      "new-task",
      "proj-2",
      { query: clientQuery } as unknown as PoolClient,
      copyTasks
    );

    expect(clientQuery.mock.calls[0][0]).toContain("AND status = 'active'");
    expect(clientQuery.mock.calls[1][0]).toContain("AND status = 'active'");
    expect(copyTasks).toEqual([
      { sourceKey: "team-1/proj-1/orig-1.pdf", destinationKey: "team-1/proj-2/new-1.pdf" },
      { sourceKey: "team-1/proj-1/orig-2.pdf", destinationKey: "team-1/proj-2/new-2.pdf" },
    ]);
  });

  it("copyAttachmentFiles filters pending rows on both source and destination queries", async () => {
    const clientQuery = jest
      .fn()
      .mockResolvedValueOnce(createQueryResult([]))
      .mockResolvedValueOnce(createQueryResult([]));

    await privateDuplicate.copyAttachmentFiles(
      "orig-task",
      "new-task",
      "proj-2",
      { query: clientQuery } as unknown as PoolClient
    );

    expect(clientQuery.mock.calls[0][0]).toContain("AND status = 'active'");
    expect(clientQuery.mock.calls[1][0]).toContain("AND status = 'active'");
  });

  it("filters pending rows in TaskDuplicateController root attachment copy and response count", () => {
    const source = fs.readFileSync(
      path.join(repoBackendRoot, "src/controllers/task-duplicate-controller.ts"),
      "utf8"
    );
    expect(source).toContain("WHERE task_id = $1 AND status = 'active'\n          ORDER BY created_at ASC");
    expect(source).toContain(
      "SELECT COUNT(*)::INT as count FROM task_attachments WHERE task_id = $1 AND status = 'active'"
    );
  });

  it("migration 1796900000001 patches latest get_task_form_view_model and duplicate_task_shallow definitions", () => {
    const migrationPath = path.join(
      repoBackendRoot,
      "database/pg-migrations/1796900000001_exclude_pending_task_attachments.js"
    );
    const migration = require(migrationPath) as {
      up: (pgm: { sql: (s: string) => void }) => Promise<void>;
      down: (pgm: { sql: (s: string) => void }) => Promise<void>;
    };

    const upSql: string[] = [];
    const downSql: string[] = [];
    return Promise.all([
      migration.up({ sql: (s) => upSql.push(s) }),
      migration.down({ sql: (s) => downSql.push(s) }),
    ]).then(() => {
      const up = upSql.join("\n");
      const down = downSql.join("\n");
      expect(up).toContain("get_task_form_view_model(uuid,uuid,uuid,uuid)");
      expect(up).toContain("duplicate_task_shallow(uuid,uuid,jsonb,uuid,uuid)");
      expect(up).toContain("status = ''active''");
      expect(down).toContain("get_task_form_view_model(uuid,uuid,uuid,uuid)");
      expect(down).toContain("duplicate_task_shallow");

      // Verify the SQL regex patterns match the exact latest definitions in the repo
      const formFnMigration = fs.readFileSync(
        path.join(repoBackendRoot, "database/pg-migrations/1777248001000_add_due_time_to_task_form_view_model.js"),
        "utf8"
      );
      const dupFnMigration = fs.readFileSync(
        path.join(repoBackendRoot, "database/pg-migrations/1788134400000_duplicate_task_cross_project.js"),
        "utf8"
      );
      const formSql = fs.readFileSync(path.join(repoBackendRoot, "database/sql/4_functions.sql"), "utf8");

      const formPattern = /FROM\s+task_attachments\s+WHERE\s+task_id\s*=\s*tasks\.id\s*\)\s+AS\s+attachments_count/;
      const dupPattern = /FROM\s+task_attachments\s+WHERE\s+task_id\s*=\s*p_original_task_id\s*;/;

      expect(formPattern.test(formFnMigration)).toBe(true);
      expect(dupPattern.test(dupFnMigration)).toBe(true);
      expect(formSql).toContain(
        "(SELECT COUNT(*) FROM task_attachments WHERE task_id = tasks.id AND status = 'active') AS attachments_count"
      );
    });
  });
});
