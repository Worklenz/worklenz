import { z } from "zod";
import { PUBLIC_API_IDEMPOTENCY_KEY_MAX_LENGTH } from "./config";
import {
  clientResponseSchema,
  clientsListResponseSchema,
  commentResponseSchema,
  meResponseSchema,
  memberResponseSchema,
  membersListResponseSchema,
  prioritiesListResponseSchema,
  priorityResponseSchema,
  projectResponseSchema,
  projectsListResponseSchema,
  projectStatusesListResponseSchema,
  projectStatusResponseSchema,
  projectTemplateResponseSchema,
  projectTemplatesListResponseSchema,
  publicApiErrorResponseSchema,
  taskResponseSchema,
  tasksListResponseSchema,
  timeLogResponseSchema,
  timeLogsListResponseSchema,
} from "./schemas";
import {
  createProjectBodySchema,
  createTaskBodySchema,
  createTaskCommentBodySchema,
  createTaskTimeLogBodySchema,
  listClientsQuerySchema,
  listMembersQuerySchema,
  listProjectsQuerySchema,
  listTasksQuerySchema,
  listTimeLogsQuerySchema,
  projectIdParamSchema,
  taskIdParamSchema,
  updateTaskBodySchema,
} from "./validation";

type JsonSchemaObject = Record<string, unknown>;

const toOpenApiSchema = (schema: z.ZodTypeAny, io: "input" | "output" = "output"): JsonSchemaObject => {
  const converted = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    unrepresentable: "any",
  }) as JsonSchemaObject;
  const copy: JsonSchemaObject = { ...converted };
  delete copy.$schema;
  return copy;
};

const queryParametersFromSchema = (schema: z.ZodTypeAny) => {
  const jsonSchema = toOpenApiSchema(schema, "input");
  const properties = (jsonSchema.properties || {}) as Record<string, JsonSchemaObject>;
  const required = new Set(Array.isArray(jsonSchema.required) ? (jsonSchema.required as string[]) : []);
  return Object.keys(properties)
    .sort()
    .map((name) => ({
      name,
      in: "query" as const,
      required: required.has(name),
      schema: properties[name],
    }));
};

const pathParametersFromSchema = (schema: z.ZodTypeAny) => {
  const jsonSchema = toOpenApiSchema(schema, "input");
  const properties = (jsonSchema.properties || {}) as Record<string, JsonSchemaObject>;
  return Object.keys(properties)
    .sort()
    .map((name) => ({
      name,
      in: "path" as const,
      required: true,
      schema: properties[name],
    }));
};

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

const errorResponse = (description: string, headers?: Record<string, unknown>) => ({
  description,
  ...(headers ? { headers } : {}),
  content: {
    "application/json": {
      schema: ref("ErrorResponse"),
    },
  },
});

const commonErrorResponses = {
  "400": errorResponse("Invalid request parameters or body."),
  "401": errorResponse("Missing, invalid, expired, or revoked API key."),
  "403": errorResponse("Forbidden (insufficient scope, read-only member, guest, plan limit, or permission denied)."),
  "404": errorResponse("Resource not found or not visible to the API key owner."),
  "429": errorResponse("Rate limit exceeded.", {
    "Retry-After": {
      description: "Seconds to wait before retrying.",
      schema: { type: "integer", minimum: 1 },
    },
  }),
  "500": errorResponse("Internal server error."),
};

const idempotencyKeyParameter = {
  name: "Idempotency-Key",
  in: "header" as const,
  required: false,
  description:
    "Optional idempotency key (valid for 24 hours). Replaying with the same body returns the original response; reusing with a different body returns 409.",
  schema: {
    type: "string",
    minLength: 1,
    maxLength: PUBLIC_API_IDEMPOTENCY_KEY_MAX_LENGTH,
  },
};

const idempotencyReplayHeader = {
  "X-Idempotency-Replayed": {
    description: "Set to 'true' when the response is replayed from a previous request with the same Idempotency-Key.",
    schema: { type: "string", enum: ["true"] },
  },
};

export const buildPublicApiOpenApiSpec = () => ({
  openapi: "3.1.0",
  info: {
    title: "Worklenz Public API",
    version: "1.0.0",
    description:
      "Public REST API for Worklenz integrations. Authenticate with a team-scoped API key (prefix `wlz_pat_`) via the `Authorization: Bearer` header. All timestamps are ISO 8601 in UTC; date-only fields use `YYYY-MM-DD`. Names and comments are plain text; task descriptions are HTML.",
  },
  servers: [
    {
      url: "/v1",
      description: "Worklenz Public API v1",
    },
  ],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "wlz_pat_...",
        description: "Team-scoped Worklenz Personal API Key.",
      },
    },
    parameters: {
      IdempotencyKey: idempotencyKeyParameter,
    },
    schemas: {
      ErrorResponse: toOpenApiSchema(publicApiErrorResponseSchema),
      MeResponse: toOpenApiSchema(meResponseSchema),
      Project: toOpenApiSchema(projectResponseSchema),
      ProjectsListResponse: toOpenApiSchema(projectsListResponseSchema),
      ProjectStatus: toOpenApiSchema(projectStatusResponseSchema),
      ProjectStatusesListResponse: toOpenApiSchema(projectStatusesListResponseSchema),
      ProjectTemplate: toOpenApiSchema(projectTemplateResponseSchema),
      ProjectTemplatesListResponse: toOpenApiSchema(projectTemplatesListResponseSchema),
      Priority: toOpenApiSchema(priorityResponseSchema),
      PrioritiesListResponse: toOpenApiSchema(prioritiesListResponseSchema),
      Member: toOpenApiSchema(memberResponseSchema),
      MembersListResponse: toOpenApiSchema(membersListResponseSchema),
      Client: toOpenApiSchema(clientResponseSchema),
      ClientsListResponse: toOpenApiSchema(clientsListResponseSchema),
      Task: toOpenApiSchema(taskResponseSchema),
      TasksListResponse: toOpenApiSchema(tasksListResponseSchema),
      Comment: toOpenApiSchema(commentResponseSchema),
      TimeLog: toOpenApiSchema(timeLogResponseSchema),
      TimeLogsListResponse: toOpenApiSchema(timeLogsListResponseSchema),
      CreateProjectRequest: toOpenApiSchema(createProjectBodySchema, "input"),
      CreateTaskRequest: toOpenApiSchema(createTaskBodySchema, "input"),
      UpdateTaskRequest: toOpenApiSchema(updateTaskBodySchema, "input"),
      CreateTaskCommentRequest: toOpenApiSchema(createTaskCommentBodySchema, "input"),
      CreateTaskTimeLogRequest: toOpenApiSchema(createTaskTimeLogBodySchema, "input"),
    },
  },
  paths: {
    "/me": {
      get: {
        operationId: "getMe",
        summary: "Get authenticated API key identity",
        description: "Connection test returning the key owner, bound team, scopes, and webhook availability. Requires `read` scope.",
        "x-required-scope": "read",
        responses: {
          "200": {
            description: "Authenticated key metadata.",
            content: { "application/json": { schema: ref("MeResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/projects": {
      get: {
        operationId: "listProjects",
        summary: "List projects",
        description: "Returns cursor-paginated projects visible to the API key owner, newest first. Requires `read` scope.",
        "x-required-scope": "read",
        parameters: queryParametersFromSchema(listProjectsQuerySchema),
        responses: {
          "200": {
            description: "Paginated list of projects.",
            content: { "application/json": { schema: ref("ProjectsListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
      post: {
        operationId: "createProject",
        summary: "Create a project",
        description: "Creates a project (optionally from a custom template). Requires Owner or Admin role and `write` scope.",
        "x-required-scope": "write",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("CreateProjectRequest") } },
        },
        responses: {
          "201": {
            description: "Created project.",
            headers: idempotencyReplayHeader,
            content: { "application/json": { schema: ref("Project") } },
          },
          "409": errorResponse("Duplicate project name or idempotency conflict."),
          ...commonErrorResponses,
        },
      },
    },
    "/projects/{id}/statuses": {
      get: {
        operationId: "listProjectStatuses",
        summary: "List project task statuses",
        description: "Returns ordered task statuses for a visible project. Requires `read` scope.",
        "x-required-scope": "read",
        parameters: pathParametersFromSchema(projectIdParamSchema),
        responses: {
          "200": {
            description: "List of task statuses.",
            content: { "application/json": { schema: ref("ProjectStatusesListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/project-templates": {
      get: {
        operationId: "listProjectTemplates",
        summary: "List project templates",
        description: "Returns the templates that can be passed as `template_id` when creating a project. Requires Owner or Admin role. Requires `read` scope.",
        "x-required-scope": "read",
        responses: {
          "200": {
            description: "List of project templates.",
            content: { "application/json": { schema: ref("ProjectTemplatesListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/priorities": {
      get: {
        operationId: "listPriorities",
        summary: "List task priorities",
        description: "Returns the task priorities, lowest first. Requires `read` scope.",
        "x-required-scope": "read",
        responses: {
          "200": {
            description: "List of task priorities.",
            content: { "application/json": { schema: ref("PrioritiesListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/members": {
      get: {
        operationId: "listMembers",
        summary: "List team members",
        description: "Returns cursor-paginated active team members (excluding pure guests). Requires `read` scope.",
        "x-required-scope": "read",
        parameters: queryParametersFromSchema(listMembersQuerySchema),
        responses: {
          "200": {
            description: "Paginated list of members.",
            content: { "application/json": { schema: ref("MembersListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/clients": {
      get: {
        operationId: "listClients",
        summary: "List clients",
        description: "Returns cursor-paginated non-PII client records for the bound team. Requires `read` scope.",
        "x-required-scope": "read",
        parameters: queryParametersFromSchema(listClientsQuerySchema),
        responses: {
          "200": {
            description: "Paginated list of clients.",
            content: { "application/json": { schema: ref("ClientsListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
    "/tasks": {
      get: {
        operationId: "listTasks",
        summary: "List tasks",
        description: "Returns cursor-paginated tasks visible to the API key owner. Requires `read` scope.",
        "x-required-scope": "read",
        parameters: queryParametersFromSchema(listTasksQuerySchema),
        responses: {
          "200": {
            description: "Paginated list of tasks.",
            content: { "application/json": { schema: ref("TasksListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
      post: {
        operationId: "createTask",
        summary: "Create a task",
        description: "Creates a task or subtask in a visible project. Requires `write` scope.",
        "x-required-scope": "write",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("CreateTaskRequest") } },
        },
        responses: {
          "201": {
            description: "Created task.",
            headers: idempotencyReplayHeader,
            content: { "application/json": { schema: ref("Task") } },
          },
          "409": errorResponse("Idempotency conflict."),
          ...commonErrorResponses,
        },
      },
    },
    "/tasks/{id}": {
      patch: {
        operationId: "updateTask",
        summary: "Update a task",
        description: "Atomically updates one or more task fields. Empty body returns 400. Requires `write` scope.",
        "x-required-scope": "write",
        parameters: pathParametersFromSchema(taskIdParamSchema),
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("UpdateTaskRequest") } },
        },
        responses: {
          "200": {
            description: "Updated task.",
            content: { "application/json": { schema: ref("Task") } },
          },
          "409": errorResponse("Incomplete task dependencies prevent marking the task done."),
          ...commonErrorResponses,
        },
      },
    },
    "/tasks/{id}/comments": {
      post: {
        operationId: "createTaskComment",
        summary: "Add a plain-text comment to a task",
        description: "Creates a plain-text comment (HTML stripped/escaped) on a visible task. Requires `write` scope.",
        "x-required-scope": "write",
        parameters: [
          ...pathParametersFromSchema(taskIdParamSchema),
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("CreateTaskCommentRequest") } },
        },
        responses: {
          "201": {
            description: "Created comment.",
            headers: idempotencyReplayHeader,
            content: { "application/json": { schema: ref("Comment") } },
          },
          "409": errorResponse("Idempotency conflict."),
          ...commonErrorResponses,
        },
      },
    },
    "/tasks/{id}/time-logs": {
      post: {
        operationId: "createTaskTimeLog",
        summary: "Log time against a task",
        description: "Logs time for the API key owner against a visible task, subject to daily time limit and date restrictions. Requires `write` scope.",
        "x-required-scope": "write",
        parameters: [
          ...pathParametersFromSchema(taskIdParamSchema),
          { $ref: "#/components/parameters/IdempotencyKey" },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("CreateTaskTimeLogRequest") } },
        },
        responses: {
          "201": {
            description: "Created time log.",
            headers: idempotencyReplayHeader,
            content: { "application/json": { schema: ref("TimeLog") } },
          },
          "409": errorResponse("Idempotency conflict."),
          ...commonErrorResponses,
        },
      },
    },
    "/time-logs": {
      get: {
        operationId: "listTimeLogs",
        summary: "List time logs",
        description: "Returns cursor-paginated time logs visible to the API key owner. Requires `read` scope.",
        "x-required-scope": "read",
        parameters: queryParametersFromSchema(listTimeLogsQuerySchema),
        responses: {
          "200": {
            description: "Paginated list of time logs.",
            content: { "application/json": { schema: ref("TimeLogsListResponse") } },
          },
          ...commonErrorResponses,
        },
      },
    },
  },
});
