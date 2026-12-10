import db from "../../config/db";

/** Team-member rows holding the PROJECT_MANAGER access level on a project. */
export async function getProjectManager(projectId: string): Promise<{ team_member_id: string }[]> {
  const q = `SELECT team_member_id FROM project_members WHERE project_id = $1 AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')`;
  const result = await db.query(q, [projectId]);
  return result.rows || [];
}

export async function setProjectPriority(projectId: string, priorityId: string | null, teamId: string | null): Promise<void> {
  const q = `
    UPDATE projects
    SET priority_id = $2::UUID
    WHERE id = $1
      AND team_id = $3;
  `;
  await db.query(q, [projectId, priorityId, teamId]);
}
