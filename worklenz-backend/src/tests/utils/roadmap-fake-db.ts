// A small stateful stand-in for Postgres, just wide enough for the Roadmap layout / Roadmap tab
// tests (#2610). It answers the exact statements the real middleware and controllers send (matched
// by SQL shape), keeps rows between calls, and models the project-row lock that the controllers use
// to serialise creates, so permission, undo and limit behaviour can be exercised end to end over
// HTTP instead of by stubbing individual controller calls.
import { randomUUID } from "crypto";
import { createQueryResult } from "./db-mock";

export type FakeTeamRole = "Owner" | "Admin" | "Team Lead" | "Member";

export interface FakeUser {
  id: string;
  name: string;
  role: FakeTeamRole;
  /** team_members.is_guest */
  isGuest?: boolean;
  /** project_members access level on the test project; null = not a project member */
  projectAccess: "PROJECT_MANAGER" | "MEMBER" | "GUEST" | null;
}

export interface FakeSavedView {
  id: string;
  project_id: string;
  created_by: string | null;
  name: string;
  base_view: string;
  config: Record<string, unknown>;
  previous_config: Record<string, unknown> | null;
  sort_order: number;
  visibility: string;
  created_at: string;
  updated_at: string;
}

export interface FakeLayout {
  task_color: string;
  previous_task_color: string | null;
  updated_by: string | null;
}

const ELEVATED_ROLES: FakeTeamRole[] = ["Owner", "Admin", "Team Lead"];

export class FakeRoadmapDb {
  public projectId: string;
  public teamId: string;
  public users = new Map<string, FakeUser>();
  public views: FakeSavedView[] = [];
  public layouts = new Map<string, FakeLayout>();
  /** Every statement seen, so tests can assert on what was (not) sent. */
  public statements: string[] = [];

  private lockQueue: Promise<void> = Promise.resolve();

  constructor(projectId: string, teamId: string) {
    this.projectId = projectId;
    this.teamId = teamId;
  }

  addUser(user: FakeUser): FakeUser {
    this.users.set(user.id, user);
    return user;
  }

  /** Seeds a view directly, bypassing the API. */
  seedView(over: Partial<FakeSavedView> & Pick<FakeSavedView, "name" | "created_by">): FakeSavedView {
    const now = new Date().toISOString();
    const view: FakeSavedView = {
      id: randomUUID(),
      project_id: this.projectId,
      base_view: "roadmap",
      config: { version: 1, task_color: "default" },
      previous_config: null,
      sort_order: this.views.length,
      visibility: "shared",
      created_at: now,
      updated_at: now,
      ...over,
    };
    this.views.push(view);
    return view;
  }

  roadmapViews = () => this.views.filter(v => v.base_view === "roadmap");

  private decorate(view: FakeSavedView) {
    return {
      id: view.id,
      project_id: view.project_id,
      name: view.name,
      base_view: view.base_view,
      config: view.config,
      sort_order: view.sort_order,
      visibility: view.visibility,
      can_undo: view.previous_config !== null,
      created_by: view.created_by,
      created_by_name: (view.created_by && this.users.get(view.created_by)?.name) || null,
      created_at: view.created_at,
      updated_at: view.updated_at,
    };
  }

  /** `db.query` */
  query = async (sql: string, params: unknown[] = []) => {
    this.statements.push(sql);
    return this.handle(sql, params);
  };

  /** `db.connect()`: a client whose project-row `FOR UPDATE` blocks until the holder commits. */
  connect = async () => {
    let release: (() => void) | null = null;
    const unlock = () => {
      release?.();
      release = null;
    };
    return {
      query: async (sql: string, params: unknown[] = []) => {
        this.statements.push(sql);
        if (/SELECT id FROM projects WHERE id = \$1 FOR UPDATE/.test(sql) && !release) {
          const previous = this.lockQueue;
          let next!: () => void;
          this.lockQueue = new Promise<void>(resolve => (next = resolve));
          release = next;
          await previous;
        }
        try {
          return await this.handle(sql, params);
        } finally {
          if (sql === "COMMIT" || sql === "ROLLBACK") unlock();
        }
      },
      release: () => unlock(),
    };
  };

  private rows<T>(rows: T[]) {
    return createQueryResult(rows as any[]);
  }

  private handle(sql: string, params: unknown[]) {
    const s = sql.replace(/\s+/g, " ").trim();

    if (s === "BEGIN" || s === "COMMIT" || s === "ROLLBACK") return this.rows([]);

    // ---- verifyProjectAccess / verifyNonGuestProjectAccess / getProjectAccess ----
    if (/^SELECT 1 FROM team_members WHERE user_id = \$1 AND team_id = \$2 AND active = TRUE/.test(s)) {
      return this.rows(this.users.has(params[0] as string) ? [{ "?column?": 1 }] : []);
    }
    if (/^SELECT team_id FROM projects WHERE id = \$1/.test(s)) {
      return this.rows(params[0] === this.projectId ? [{ team_id: this.teamId }] : []);
    }
    if (/^SELECT 1 FROM team_members tm INNER JOIN roles r ON tm\.role_id = r\.id WHERE .*r\.admin_role = TRUE/.test(s)) {
      const user = this.users.get(params[0] as string);
      return this.rows(user && ELEVATED_ROLES.includes(user.role) ? [{ "?column?": 1 }] : []);
    }
    if (/^SELECT 1 FROM project_members pm INNER JOIN team_members tm/.test(s)) {
      const user = this.users.get(params[1] as string);
      return this.rows(user?.projectAccess ? [{ "?column?": 1 }] : []);
    }
    if (/^SELECT 1 FROM projects p INNER JOIN team_members tm/.test(s)) {
      const user = this.users.get(params[1] as string);
      const allowed = !!user && (ELEVATED_ROLES.includes(user.role) || !user.isGuest);
      return this.rows(allowed ? [{ "?column?": 1 }] : []);
    }
    if (/AS project_team_id/.test(s)) {
      const user = this.users.get(params[1] as string);
      if (!user) return this.rows([{ project_team_id: this.teamId, team_role: null, is_guest: false, active: false, access_level: null, finance_access: false, can_create_projects_from_templates: false, is_project_member: false }]);
      return this.rows([
        {
          team_role: user.role,
          is_guest: !!user.isGuest,
          active: true,
          access_level: user.projectAccess,
          finance_access: false,
          can_create_projects_from_templates: false,
          is_project_member: user.projectAccess !== null,
          project_team_id: this.teamId,
        },
      ]);
    }

    // ---- membership share locks taken before creating a personal tab ----
    if (/^SELECT tm\.id, r\.name AS team_role .* FOR SHARE OF tm$/.test(s)) {
      const user = this.users.get(params[1] as string);
      return this.rows(user ? [{ id: user.id, team_role: user.role }] : []);
    }
    if (/^SELECT id FROM project_members WHERE project_id = \$1 AND team_member_id = \$2 FOR SHARE/.test(s)) {
      return this.rows(this.users.get(params[1] as string)?.projectAccess ? [{ id: params[1] }] : []);
    }

    // ---- built-in Roadmap layout ----
    if (/FROM project_roadmap_layouts WHERE project_id = \$1/.test(s) && s.startsWith("SELECT")) {
      const layout = this.layouts.get(params[0] as string);
      return this.rows(
        layout ? [{ task_color: layout.task_color, can_undo: layout.previous_task_color !== null }] : []
      );
    }
    if (/^INSERT INTO project_roadmap_layouts/.test(s)) {
      const [projectId, taskColor, updatedBy] = params as [string, string, string];
      const existing = this.layouts.get(projectId);
      // First save: previous = the implicit 'default'. Later saves: previous = the value replaced.
      this.layouts.set(projectId, {
        task_color: taskColor,
        previous_task_color: existing ? existing.task_color : "default",
        updated_by: updatedBy,
      });
      return this.rows([{ task_color: taskColor, can_undo: true }]);
    }
    if (/^UPDATE project_roadmap_layouts SET task_color = previous_task_color/.test(s)) {
      const [projectId, updatedBy] = params as [string, string];
      const layout = this.layouts.get(projectId);
      if (!layout || layout.previous_task_color === null) return this.rows([]);
      layout.task_color = layout.previous_task_color;
      layout.previous_task_color = null;
      layout.updated_by = updatedBy;
      return this.rows([{ task_color: layout.task_color, can_undo: false }]);
    }

    // ---- saved views ----
    if (/^SELECT id FROM projects WHERE id = \$1 FOR UPDATE/.test(s)) {
      return this.rows(params[0] === this.projectId ? [{ id: this.projectId }] : []);
    }
    if (/FROM project_saved_views sv WHERE sv\.project_id = \$1 AND \(sv\.visibility = 'shared'/.test(s)) {
      const [projectId, userId, roadmapAllowed] = params as [string, string, boolean];
      const rows = this.views
        .filter(
          v =>
            v.project_id === projectId &&
            (v.visibility === "shared" || v.created_by === userId) &&
            (roadmapAllowed || v.base_view !== "roadmap")
        )
        .sort((a, b) => a.sort_order - b.sort_order)
        .map(v => this.decorate(v));
      return this.rows(rows);
    }
    if (/COUNT\(\*\) FILTER \(WHERE base_view <> 'roadmap'\)/.test(s)) {
      const inProject = this.views.filter(v => v.project_id === params[0]);
      return this.rows([
        {
          total: inProject.filter(v => v.base_view !== "roadmap").length,
          roadmap_total: inProject.filter(v => v.base_view === "roadmap").length,
          max_order: inProject.reduce((max, v) => Math.max(max, v.sort_order), -1),
        },
      ]);
    }
    if (/^SELECT 1 FROM project_saved_views WHERE project_id = \$1 AND base_view = 'roadmap'/.test(s)) {
      const [projectId, userId, name, excludeId] = params as [string, string, string, string | null];
      const taken = this.views.some(
        v =>
          v.project_id === projectId &&
          v.base_view === "roadmap" &&
          (v.visibility === "shared" || v.created_by === userId) &&
          v.name.toLowerCase() === name.toLowerCase() &&
          (excludeId === null || v.id !== excludeId)
      );
      return this.rows(taken ? [{ "?column?": 1 }] : []);
    }
    if (/^SELECT id, base_view, visibility, created_by, \(previous_config IS NOT NULL\) AS has_previous_config/.test(s)) {
      const [viewId, projectId] = params as [string, string];
      const view = this.views.find(v => v.id === viewId && v.project_id === projectId);
      return this.rows(
        view
          ? [
              {
                id: view.id,
                base_view: view.base_view,
                visibility: view.visibility,
                created_by: view.created_by,
                has_previous_config: view.previous_config !== null,
              },
            ]
          : []
      );
    }
    if (/INSERT INTO project_saved_views \(project_id, created_by, name, base_view, config, sort_order, visibility\)/.test(s)) {
      const [projectId, createdBy, name, baseView, config, sortOrder, visibility] = params as [
        string, string, string, string, string, number, string,
      ];
      const view = this.seedView({
        project_id: projectId,
        created_by: createdBy,
        name,
        base_view: baseView,
        config: JSON.parse(config),
        sort_order: sortOrder,
        visibility,
      });
      return this.rows([this.decorate(view)]);
    }
    if (/UPDATE project_saved_views SET config = previous_config, previous_config = NULL/.test(s)) {
      const [viewId, projectId] = params as [string, string];
      const view = this.views.find(v => v.id === viewId && v.project_id === projectId);
      if (!view || view.previous_config === null) return this.rows([]);
      view.config = view.previous_config;
      view.previous_config = null;
      view.updated_at = new Date().toISOString();
      return this.rows([this.decorate(view)]);
    }
    if (/WITH updated AS \( UPDATE project_saved_views SET/.test(s)) {
      const viewId = params[params.length - 2] as string;
      const projectId = params[params.length - 1] as string;
      const view = this.views.find(v => v.id === viewId && v.project_id === projectId);
      if (!view) return this.rows([]);
      const nameIdx = /\bname = \$(\d+)/.exec(s);
      const configIdx = /\bconfig = \$(\d+)::JSONB/.exec(s);
      if (nameIdx) view.name = params[Number(nameIdx[1]) - 1] as string;
      if (configIdx) {
        // `previous_config = config` is only emitted for Roadmap tabs; it reads the old row.
        if (/previous_config = config/.test(s)) view.previous_config = view.config;
        view.config = JSON.parse(params[Number(configIdx[1]) - 1] as string);
      }
      view.updated_at = new Date().toISOString();
      return this.rows([this.decorate(view)]);
    }
    if (/^DELETE FROM project_saved_views WHERE id = \$1 AND project_id = \$2/.test(s)) {
      const before = this.views.length;
      this.views = this.views.filter(v => !(v.id === params[0] && v.project_id === params[1]));
      return createQueryResult([], before - this.views.length);
    }
    // deletePersonalRoadmapViews: one user's personal roadmap tabs in the listed projects.
    if (/^DELETE FROM project_saved_views WHERE created_by = \$1 AND project_id = ANY\(\$2::UUID\[\]\) AND base_view = 'roadmap' AND visibility = 'personal'/.test(s)) {
      const [userId, projectIds] = params as [string, string[]];
      return this.deleteWhere(
        v => v.created_by === userId && projectIds.includes(v.project_id) && v.base_view === "roadmap" && v.visibility === "personal"
      );
    }
    // deletePersonalRoadmapViewsInTeam: same, for every project of the team.
    if (/^DELETE FROM project_saved_views WHERE created_by = \$1 AND base_view = 'roadmap' AND visibility = 'personal' AND project_id IN \(SELECT id FROM projects WHERE team_id = \$2\)/.test(s)) {
      const [userId, teamId] = params as [string, string];
      return this.deleteWhere(
        v =>
          v.created_by === userId &&
          v.base_view === "roadmap" &&
          v.visibility === "personal" &&
          teamId === this.teamId &&
          v.project_id === this.projectId
      );
    }

    throw new Error(`FakeRoadmapDb: unhandled SQL: ${s.slice(0, 200)}`);
  }

  private deleteWhere(predicate: (v: FakeSavedView) => boolean) {
    const before = this.views.length;
    this.views = this.views.filter(v => !predicate(v));
    return createQueryResult([], before - this.views.length);
  }
}
