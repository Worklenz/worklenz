import { marked } from "marked";
import { IApiClient } from "../api-client";
import { ToolInputError } from "./types";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const assertUuid = (value: string, field: string): string => {
  if (!UUID_RE.test(value)) throw new ToolInputError(`${field} must be a valid UUID.`);
  return value;
};

export const assertIsoDate = (value: string, field: string): string => {
  if (!ISO_DATE_RE.test(value)) throw new ToolInputError(`${field} must be in YYYY-MM-DD format.`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw new ToolInputError(`${field} is not a valid date.`);
  return value;
};

export const truncateText = (value: string | null | undefined, maxLength = 300): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
};

/**
 * Converts Markdown (or plain text) to HTML for Worklenz's rich-text task description field.
 * The Express validator runs sanitizeRichTextDescription() on the result before saving.
 */
export const markdownToDescriptionHtml = (markdown: string): string => {
  const trimmed = markdown.trim();
  if (!trimmed) return "";
  const rendered = marked.parse(trimmed, { breaks: true, gfm: true });
  return typeof rendered === "string" ? rendered.trim() : trimmed;
};

export interface IPhaseRecord {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  sprint_status: string | null;
  sprint_goal: string | null;
  usage?: number | string;
  issue_count?: number | string | null;
  done_issue_count?: number | string | null;
  total_points?: number | string | null;
  done_points?: number | string | null;
}

/** Ensures a phase/sprint ID belongs to the specified project before linking tasks to it. */
export const assertPhaseInProject = async (
  api: IApiClient,
  projectId: string,
  phaseId: string
): Promise<IPhaseRecord> => {
  assertUuid(phaseId, "phase_id");
  const phases = await api.get<IPhaseRecord[]>("/api/v1/task-phases", { id: projectId });
  const list = Array.isArray(phases) ? phases : [];
  const match = list.find((p) => p.id === phaseId);
  if (!match) {
    throw new ToolInputError("That phase or sprint does not belong to the specified project.");
  }
  return match;
};

export interface IProjectMemberRecord {
  id: string; // project_member_id
  team_member_id: string;
  user_id: string | null;
  name: string;
  job_title: string | null;
}

/** Ensures every project_member_id belongs to the target project and returns the matched records. */
export const assertMembersInProjectRecords = async (
  api: IApiClient,
  projectId: string,
  memberIds: string[]
): Promise<IProjectMemberRecord[]> => {
  const unique = [...new Set(memberIds)];
  for (const id of unique) assertUuid(id, "assignee_ids[]");
  if (!unique.length) return [];

  const members = await api.get<IProjectMemberRecord[]>(`/api/v1/project-members/${projectId}`);
  const byId = new Map((Array.isArray(members) ? members : []).map((m) => [m.id, m]));
  const invalid = unique.filter((id) => !byId.has(id));
  if (invalid.length) {
    throw new ToolInputError(
      `Some assignee_ids do not belong to this project (${invalid.join(", ")}). Call list_project_members first.`
    );
  }
  return unique.map((id) => byId.get(id)!);
};

/** Ensures every project_member_id belongs to the target project before assigning. */
export const assertMembersInProject = async (
  api: IApiClient,
  projectId: string,
  memberIds: string[]
): Promise<string[]> => {
  const records = await assertMembersInProjectRecords(api, projectId, memberIds);
  return records.map((m) => m.id);
};
