import { z } from "zod";
import { PUBLIC_API_DEFAULT_LIMIT, PUBLIC_API_MAX_LIMIT } from "./config";
import { PublicApiError } from "./errors";

const uuidSchema = z.string().uuid();
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code like #1890ff.");

/** JavaScript accepts year 0; PostgreSQL does not. */
const hasYearZero = (value: string): boolean => value.startsWith("0000");

const isValidCalendarDate = (value: string): boolean => {
  if (hasYearZero(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD.")
  .refine(isValidCalendarDate, "Invalid calendar date.");

export const isoUtcDateTimeSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => !hasYearZero(value) && !Number.isNaN(Date.parse(value)), "Invalid ISO 8601 timestamp.");

const booleanParamSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const limitParamSchema = (defaultLimit = PUBLIC_API_DEFAULT_LIMIT) =>
  z
    .string()
    .regex(/^\d+$/, "limit must be a positive integer.")
    .transform((value) => parseInt(value, 10))
    .refine((value) => value >= 1 && value <= PUBLIC_API_MAX_LIMIT, `limit must be between 1 and ${PUBLIC_API_MAX_LIMIT}.`)
    .optional()
    .default(defaultLimit);

const cursorParamSchema = z.string().min(1).max(500).optional();
const searchParamSchema = z.string().trim().max(200).optional();

export const projectIdParamSchema = z.object({ id: uuidSchema }).strict();
export const taskIdParamSchema = z.object({ id: uuidSchema }).strict();

export const listProjectsQuerySchema = z
  .object({
    search: searchParamSchema,
    status_id: uuidSchema.optional(),
    client_id: uuidSchema.optional(),
    include_archived: booleanParamSchema.optional().default(false),
    limit: limitParamSchema(PUBLIC_API_DEFAULT_LIMIT),
    cursor: cursorParamSchema,
  })
  .strict();

export const listMembersQuerySchema = z
  .object({
    search: searchParamSchema,
    project_id: uuidSchema.optional(),
    limit: limitParamSchema(50),
    cursor: cursorParamSchema,
  })
  .strict();

export const listClientsQuerySchema = z
  .object({
    search: searchParamSchema,
    limit: limitParamSchema(PUBLIC_API_DEFAULT_LIMIT),
    cursor: cursorParamSchema,
  })
  .strict();

export const listTasksQuerySchema = z
  .object({
    project_id: uuidSchema.optional(),
    search: searchParamSchema,
    status_id: uuidSchema.optional(),
    assignee_id: uuidSchema.optional(),
    created_since: isoUtcDateTimeSchema.optional(),
    updated_since: isoUtcDateTimeSchema.optional(),
    completed_since: isoUtcDateTimeSchema.optional(),
    include_archived: booleanParamSchema.optional().default(false),
    limit: limitParamSchema(PUBLIC_API_DEFAULT_LIMIT),
    cursor: cursorParamSchema,
  })
  .strict();

export const listTimeLogsQuerySchema = z
  .object({
    project_id: uuidSchema.optional(),
    task_id: uuidSchema.optional(),
    user_id: uuidSchema.optional(),
    date_from: dateOnlySchema.optional(),
    date_to: dateOnlySchema.optional(),
    created_since: isoUtcDateTimeSchema.optional(),
    limit: limitParamSchema(PUBLIC_API_DEFAULT_LIMIT),
    cursor: cursorParamSchema,
  })
  .strict()
  .refine((data) => !(data.date_from && data.date_to && data.date_to < data.date_from), {
    message: "date_to must be on or after date_from.",
  });

// --- Write body schemas (pure JSON-Schema-representable for OpenAPI 3.1 generation) ---

export const MAX_PROJECT_NAME_LENGTH = 100;
export const MAX_PROJECT_KEY_LENGTH = 5;
export const MAX_PROJECT_NOTES_LENGTH = 500;
export const MAX_TASK_NAME_LENGTH = 250;
export const MAX_TASK_DESCRIPTION_LENGTH = 4000;
export const MAX_TASK_ASSIGNEES = 20;
export const MAX_COMMENT_LENGTH = 5000;
export const MAX_TIME_LOG_DESCRIPTION_LENGTH = 500;
export const MAX_TIME_LOG_SECONDS = 86_400;

export const createProjectBodySchema = z
  .object({
    name: z.string().trim().min(1, "Project name is required.").max(MAX_PROJECT_NAME_LENGTH),
    key: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PROJECT_KEY_LENGTH)
      .regex(/^[A-Za-z0-9]+$/, "Use letters and digits only.")
      .nullable()
      .optional(),
    client_id: uuidSchema.nullable().optional(),
    color: hexColorSchema.nullable().optional(),
    start_date: dateOnlySchema.nullable().optional(),
    end_date: dateOnlySchema.nullable().optional(),
    status_id: uuidSchema.nullable().optional(),
    notes: z.string().max(MAX_PROJECT_NOTES_LENGTH).nullable().optional(),
    template_id: uuidSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (data) => !(data.start_date && data.end_date && data.end_date < data.start_date),
    { message: "end_date must be on or after start_date." }
  );

export const createTaskBodySchema = z
  .object({
    project_id: uuidSchema,
    name: z.string().trim().min(1, "Task name is required.").max(MAX_TASK_NAME_LENGTH),
    description: z.string().max(MAX_TASK_DESCRIPTION_LENGTH).nullable().optional(),
    status_id: uuidSchema.nullable().optional(),
    priority_id: uuidSchema.nullable().optional(),
    assignee_ids: z.array(uuidSchema).max(MAX_TASK_ASSIGNEES).optional(),
    start_date: dateOnlySchema.nullable().optional(),
    end_date: dateOnlySchema.nullable().optional(),
    parent_task_id: uuidSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (data) => !(data.start_date && data.end_date && data.end_date < data.start_date),
    { message: "end_date must be on or after start_date." }
  );

export const updateTaskBodySchema = z
  .object({
    name: z.string().trim().min(1, "Task name cannot be empty.").max(MAX_TASK_NAME_LENGTH).optional(),
    description: z.string().max(MAX_TASK_DESCRIPTION_LENGTH).nullable().optional(),
    status_id: uuidSchema.optional(),
    priority_id: uuidSchema.optional(),
    assignee_ids: z.array(uuidSchema).max(MAX_TASK_ASSIGNEES).optional(),
    start_date: dateOnlySchema.nullable().optional(),
    end_date: dateOnlySchema.nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.status_id !== undefined ||
      data.priority_id !== undefined ||
      data.assignee_ids !== undefined ||
      data.start_date !== undefined ||
      data.end_date !== undefined,
    { message: "Provide at least one field to update." }
  )
  .refine(
    (data) => !(data.start_date && data.end_date && data.end_date < data.start_date),
    { message: "end_date must be on or after start_date." }
  );

export const createTaskCommentBodySchema = z
  .object({
    content: z.string().trim().min(1, "Comment content is required.").max(MAX_COMMENT_LENGTH),
  })
  .strict();

export const createTaskTimeLogBodySchema = z
  .object({
    seconds: z.number().int().min(1).max(MAX_TIME_LOG_SECONDS),
    description: z.string().max(MAX_TIME_LOG_DESCRIPTION_LENGTH).nullable().optional(),
    logged_at: z.union([isoUtcDateTimeSchema, dateOnlySchema]).nullable().optional(),
  })
  .strict();

/** &, < and > take more room once stored escaped, so check the limit again after cleaning. */
export const assertStoredLength = (field: string, stored: string, max: number): void => {
  if (stored.length > max) {
    throw new PublicApiError(400, "invalid_request", `${field}: Too long (at most ${max} characters; &, < and > count as more).`);
  }
};

export const parseOrThrow = <T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> => {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    throw new PublicApiError(400, "invalid_request", `${path}${issue?.message || "Invalid request parameters."}`);
  }
  return result.data;
};
