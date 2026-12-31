import { z } from "zod";

export const uuidResponseSchema = z.string().uuid();
export const isoDateTimeResponseSchema = z.string().datetime({ offset: true });
export const dateOnlyResponseSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const publicApiErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.enum([
        "unauthorized",
        "forbidden",
        "guest_not_allowed",
        "plan_required",
        "insufficient_scope",
        "not_found",
        "method_not_allowed",
        "invalid_request",
        "invalid_json",
        "conflict",
        "idempotency_in_progress",
        "rate_limited",
        "internal_error",
      ]),
      message: z.string(),
      request_id: z.string(),
    }),
  })
  .strict();

export const meResponseSchema = z
  .object({
    user: z.object({
      id: uuidResponseSchema,
      name: z.string().nullable(),
      email: z.string().nullable(),
      role: z.string(),
    }),
    team: z.object({
      id: uuidResponseSchema,
      name: z.string().nullable(),
      organization_id: uuidResponseSchema,
    }),
    scopes: z.array(z.enum(["read", "write"])),
    webhooks: z.boolean(),
  })
  .strict();

export const projectResponseSchema = z
  .object({
    id: uuidResponseSchema,
    key: z.string(),
    name: z.string(),
    color: z.string().nullable(),
    status: z
      .object({
        id: uuidResponseSchema,
        name: z.string().nullable(),
      })
      .nullable(),
    client: z
      .object({
        id: uuidResponseSchema,
        name: z.string(),
      })
      .nullable(),
    owner: z
      .object({
        id: uuidResponseSchema,
        name: z.string().nullable(),
      })
      .nullable(),
    start_date: dateOnlyResponseSchema.nullable(),
    end_date: dateOnlyResponseSchema.nullable(),
    archived: z.boolean(),
    created_at: isoDateTimeResponseSchema.nullable(),
    updated_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const projectsListResponseSchema = z
  .object({
    data: z.array(projectResponseSchema),
    next_cursor: z.string().nullable(),
  })
  .strict();

export const projectStatusResponseSchema = z
  .object({
    id: uuidResponseSchema,
    name: z.string(),
    color: z.string().nullable(),
    sort_order: z.number().int(),
    category: z.object({
      id: uuidResponseSchema,
      name: z.string(),
      is_todo: z.boolean(),
      is_doing: z.boolean(),
      is_done: z.boolean(),
    }),
  })
  .strict();

export const projectStatusesListResponseSchema = z
  .object({
    data: z.array(projectStatusResponseSchema),
  })
  .strict();

export const projectTemplateResponseSchema = z
  .object({
    id: uuidResponseSchema,
    name: z.string(),
  })
  .strict();

export const projectTemplatesListResponseSchema = z
  .object({
    data: z.array(projectTemplateResponseSchema),
  })
  .strict();

export const priorityResponseSchema = z
  .object({
    id: uuidResponseSchema,
    name: z.string(),
    value: z.number().int(),
  })
  .strict();

export const prioritiesListResponseSchema = z
  .object({
    data: z.array(priorityResponseSchema),
  })
  .strict();

export const memberResponseSchema = z
  .object({
    id: uuidResponseSchema,
    user_id: uuidResponseSchema.nullable(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    role: z.string().nullable(),
    active: z.boolean(),
    created_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const membersListResponseSchema = z
  .object({
    data: z.array(memberResponseSchema),
    next_cursor: z.string().nullable(),
  })
  .strict();

export const clientResponseSchema = z
  .object({
    id: uuidResponseSchema,
    name: z.string(),
    status: z.string().nullable(),
    created_at: isoDateTimeResponseSchema.nullable(),
    updated_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const clientsListResponseSchema = z
  .object({
    data: z.array(clientResponseSchema),
    next_cursor: z.string().nullable(),
  })
  .strict();

export const taskAssigneeResponseSchema = z
  .object({
    id: uuidResponseSchema,
    user_id: uuidResponseSchema.nullable(),
    name: z.string().nullable(),
  })
  .strict();

export const taskResponseSchema = z
  .object({
    id: uuidResponseSchema,
    key: z.string(),
    task_no: z.number().int(),
    name: z.string(),
    description: z.string().nullable(),
    project: z.object({
      id: uuidResponseSchema,
      key: z.string(),
      name: z.string(),
    }),
    status: z
      .object({
        id: uuidResponseSchema,
        name: z.string().nullable(),
        is_done: z.boolean(),
      })
      .nullable(),
    priority: z
      .object({
        id: uuidResponseSchema,
        name: z.string().nullable(),
      })
      .nullable(),
    parent_task_id: uuidResponseSchema.nullable(),
    assignees: z.array(taskAssigneeResponseSchema),
    start_date: dateOnlyResponseSchema.nullable(),
    end_date: dateOnlyResponseSchema.nullable(),
    completed: z.boolean(),
    completed_at: isoDateTimeResponseSchema.nullable(),
    archived: z.boolean(),
    created_at: isoDateTimeResponseSchema.nullable(),
    updated_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const tasksListResponseSchema = z
  .object({
    data: z.array(taskResponseSchema),
    next_cursor: z.string().nullable(),
  })
  .strict();

export const commentResponseSchema = z
  .object({
    id: uuidResponseSchema,
    task_id: uuidResponseSchema,
    project_id: uuidResponseSchema,
    content: z.string(),
    author: z.object({
      id: uuidResponseSchema,
      team_member_id: uuidResponseSchema.nullable(),
      name: z.string().nullable(),
    }),
    created_at: isoDateTimeResponseSchema.nullable(),
    updated_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const timeLogResponseSchema = z
  .object({
    id: uuidResponseSchema,
    task: z.object({
      id: uuidResponseSchema,
      key: z.string(),
      name: z.string(),
    }),
    project: z.object({
      id: uuidResponseSchema,
      name: z.string(),
    }),
    user: z.object({
      id: uuidResponseSchema,
      name: z.string().nullable(),
    }),
    seconds: z.number().int(),
    description: z.string().nullable(),
    logged_by_timer: z.boolean(),
    logged_at: isoDateTimeResponseSchema.nullable(),
    created_at: isoDateTimeResponseSchema.nullable(),
    updated_at: isoDateTimeResponseSchema.nullable(),
  })
  .strict();

export const timeLogsListResponseSchema = z
  .object({
    data: z.array(timeLogResponseSchema),
    next_cursor: z.string().nullable(),
  })
  .strict();
