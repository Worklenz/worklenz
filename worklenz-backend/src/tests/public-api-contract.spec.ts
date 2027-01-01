import fs from "fs";
import path from "path";
import { buildPublicApiOpenApiSpec } from "../public-api/openapi-spec";
import {
  clientResponseSchema,
  commentResponseSchema,
  meResponseSchema,
  memberResponseSchema,
  projectResponseSchema,
  projectStatusResponseSchema,
  publicApiErrorResponseSchema,
  taskResponseSchema,
  timeLogResponseSchema,
} from "../public-api/schemas";
import { serializeComment } from "../public-api/handlers/comments";
import { serializeProject } from "../public-api/handlers/projects";
import { serializeTask } from "../public-api/handlers/tasks";
import { serializeTimeLog } from "../public-api/handlers/time-logs";

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: unknown[];
};

type ContractFieldSpec = {
  types: string[];
  required: boolean;
  properties?: Record<string, ContractFieldSpec>;
  items?: ContractFieldSpec;
};

/**
 * Frozen published response contract for Public API /v1.
 * Adding new fields is permitted; removing a field, making a required field optional,
 * or changing/dropping a published type requires /v2.
 */
const PUBLISHED_CONTRACTS: Record<string, Record<string, ContractFieldSpec>> = {
  ErrorResponse: {
    error: {
      types: ["object"],
      required: true,
      properties: {
        code: { types: ["string"], required: true },
        message: { types: ["string"], required: true },
        request_id: { types: ["string"], required: true },
      },
    },
  },
  ProjectTemplate: {
    id: { types: ["string"], required: true },
    name: { types: ["string"], required: true },
  },
  Priority: {
    id: { types: ["string"], required: true },
    name: { types: ["string"], required: true },
    value: { types: ["integer"], required: true },
  },
  MeResponse: {
    user: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
        email: { types: ["string", "null"], required: true },
        role: { types: ["string"], required: true },
      },
    },
    team: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
        organization_id: { types: ["string"], required: true },
      },
    },
    scopes: { types: ["array"], required: true, items: { types: ["string"], required: true } },
    webhooks: { types: ["boolean"], required: true },
  },
  Project: {
    id: { types: ["string"], required: true },
    key: { types: ["string"], required: true },
    name: { types: ["string"], required: true },
    color: { types: ["string", "null"], required: true },
    status: {
      types: ["object", "null"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
      },
    },
    client: {
      types: ["object", "null"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string"], required: true },
      },
    },
    owner: {
      types: ["object", "null"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
      },
    },
    start_date: { types: ["string", "null"], required: true },
    end_date: { types: ["string", "null"], required: true },
    archived: { types: ["boolean"], required: true },
    created_at: { types: ["string", "null"], required: true },
    updated_at: { types: ["string", "null"], required: true },
  },
  ProjectStatus: {
    id: { types: ["string"], required: true },
    name: { types: ["string"], required: true },
    color: { types: ["string", "null"], required: true },
    sort_order: { types: ["integer"], required: true },
    category: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string"], required: true },
        is_todo: { types: ["boolean"], required: true },
        is_doing: { types: ["boolean"], required: true },
        is_done: { types: ["boolean"], required: true },
      },
    },
  },
  Member: {
    id: { types: ["string"], required: true },
    user_id: { types: ["string", "null"], required: true },
    name: { types: ["string", "null"], required: true },
    email: { types: ["string", "null"], required: true },
    role: { types: ["string", "null"], required: true },
    active: { types: ["boolean"], required: true },
    created_at: { types: ["string", "null"], required: true },
  },
  Client: {
    id: { types: ["string"], required: true },
    name: { types: ["string"], required: true },
    status: { types: ["string", "null"], required: true },
    created_at: { types: ["string", "null"], required: true },
    updated_at: { types: ["string", "null"], required: true },
  },
  Task: {
    id: { types: ["string"], required: true },
    key: { types: ["string"], required: true },
    task_no: { types: ["integer"], required: true },
    name: { types: ["string"], required: true },
    description: { types: ["string", "null"], required: true },
    project: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        key: { types: ["string"], required: true },
        name: { types: ["string"], required: true },
      },
    },
    status: {
      types: ["object", "null"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
        is_done: { types: ["boolean"], required: true },
      },
    },
    priority: {
      types: ["object", "null"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
      },
    },
    parent_task_id: { types: ["string", "null"], required: true },
    assignees: {
      types: ["array"],
      required: true,
      items: {
        types: ["object"],
        required: true,
        properties: {
          id: { types: ["string"], required: true },
          user_id: { types: ["string", "null"], required: true },
          name: { types: ["string", "null"], required: true },
        },
      },
    },
    start_date: { types: ["string", "null"], required: true },
    end_date: { types: ["string", "null"], required: true },
    completed: { types: ["boolean"], required: true },
    completed_at: { types: ["string", "null"], required: true },
    archived: { types: ["boolean"], required: true },
    created_at: { types: ["string", "null"], required: true },
    updated_at: { types: ["string", "null"], required: true },
  },
  Comment: {
    id: { types: ["string"], required: true },
    task_id: { types: ["string"], required: true },
    project_id: { types: ["string"], required: true },
    content: { types: ["string"], required: true },
    author: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        team_member_id: { types: ["string", "null"], required: true },
        name: { types: ["string", "null"], required: true },
      },
    },
    created_at: { types: ["string", "null"], required: true },
    updated_at: { types: ["string", "null"], required: true },
  },
  TimeLog: {
    id: { types: ["string"], required: true },
    task: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        key: { types: ["string"], required: true },
        name: { types: ["string"], required: true },
      },
    },
    project: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string"], required: true },
      },
    },
    user: {
      types: ["object"],
      required: true,
      properties: {
        id: { types: ["string"], required: true },
        name: { types: ["string", "null"], required: true },
      },
    },
    seconds: { types: ["integer"], required: true },
    description: { types: ["string", "null"], required: true },
    logged_by_timer: { types: ["boolean"], required: true },
    logged_at: { types: ["string", "null"], required: true },
    created_at: { types: ["string", "null"], required: true },
    updated_at: { types: ["string", "null"], required: true },
  },
};

const getSchemaTypes = (schema: JsonSchema): string[] => {
  if (Array.isArray(schema.anyOf)) {
    return Array.from(new Set(schema.anyOf.flatMap(getSchemaTypes))).sort();
  }
  if (Array.isArray(schema.type)) return [...schema.type].sort();
  if (typeof schema.type === "string") return [schema.type];
  return [];
};

const unwrapObjectSchema = (schema: JsonSchema): JsonSchema | null => {
  if (schema.type === "object" && schema.properties) return schema;
  if (Array.isArray(schema.anyOf)) {
    return schema.anyOf.find((s) => s.type === "object" && s.properties) ?? null;
  }
  return null;
};

const assertContractMatches = (
  schema: JsonSchema,
  expected: Record<string, ContractFieldSpec>,
  pathLabel: string
) => {
  const properties = schema.properties || {};
  const required = new Set(schema.required || []);

  for (const [field, spec] of Object.entries(expected)) {
    const fieldPath = `${pathLabel}.${field}`;
    const prop = properties[field];
    expect({ field: fieldPath, exists: Boolean(prop) }).toEqual({ field: fieldPath, exists: true });
    if (spec.required) {
      expect({ field: fieldPath, required: required.has(field) }).toEqual({
        field: fieldPath,
        required: true,
      });
    }
    const actualTypes = getSchemaTypes(prop);
    expect({ field: fieldPath, types: actualTypes }).toEqual({
      field: fieldPath,
      types: [...spec.types].sort(),
    });
    if (spec.properties) {
      const nestedObj = unwrapObjectSchema(prop);
      expect({ field: fieldPath, hasObject: Boolean(nestedObj) }).toEqual({
        field: fieldPath,
        hasObject: true,
      });
      assertContractMatches(nestedObj!, spec.properties, fieldPath);
    }
    if (spec.items) {
      expect({ field: fieldPath, hasItems: Boolean(prop.items) }).toEqual({
        field: fieldPath,
        hasItems: true,
      });
      const itemTypes = getSchemaTypes(prop.items!);
      expect({ field: `${fieldPath}[]`, types: itemTypes }).toEqual({
        field: `${fieldPath}[]`,
        types: [...spec.items.types].sort(),
      });
      if (spec.items.properties) {
        const nestedItem = unwrapObjectSchema(prop.items!);
        expect({ field: `${fieldPath}[]`, hasObject: Boolean(nestedItem) }).toEqual({
          field: `${fieldPath}[]`,
          hasObject: true,
        });
        assertContractMatches(nestedItem!, spec.items.properties, `${fieldPath}[]`);
      }
    }
  }
};

const UUID = "11111111-1111-4111-8111-111111111111";
const ISO = "2026-12-31T08:00:00.000Z";

describe("Public API (/v1) OpenAPI and response contract", () => {
  const openApiPath = path.resolve(__dirname, "../public-api/openapi.json");
  const committed = JSON.parse(fs.readFileSync(openApiPath, "utf8"));
  const generated = buildPublicApiOpenApiSpec();

  it("keeps src/public-api/openapi.json strictly in sync with zod schemas", () => {
    expect(committed).toEqual(generated);
  });

  it("documents OpenAPI 3.1, bearer auth, Idempotency-Key, cursors, errors, and all 14 operations", () => {
    expect(committed.openapi).toBe("3.1.0");
    expect(committed.components.securitySchemes.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(committed.security).toEqual([{ bearerAuth: [] }]);

    const operations = [
      ["/me", "get"],
      ["/projects", "get"],
      ["/projects", "post"],
      ["/projects/{id}/statuses", "get"],
      ["/project-templates", "get"],
      ["/priorities", "get"],
      ["/members", "get"],
      ["/clients", "get"],
      ["/tasks", "get"],
      ["/tasks", "post"],
      ["/tasks/{id}", "patch"],
      ["/tasks/{id}/comments", "post"],
      ["/tasks/{id}/time-logs", "post"],
      ["/time-logs", "get"],
    ] as const;

    for (const [routePath, method] of operations) {
      const op = committed.paths[routePath]?.[method];
      expect({ routePath, method, exists: Boolean(op) }).toEqual({
        routePath,
        method,
        exists: true,
      });
      expect(op.responses["429"]?.headers?.["Retry-After"]).toBeDefined();
      expect(op.responses["400"]?.content?.["application/json"]?.schema).toEqual({
        $ref: "#/components/schemas/ErrorResponse",
      });
    }

    for (const postPath of ["/projects", "/tasks", "/tasks/{id}/comments", "/tasks/{id}/time-logs"]) {
      const params = committed.paths[postPath].post.parameters || [];
      expect(params).toContainEqual({ $ref: "#/components/parameters/IdempotencyKey" });
    }

    for (const listPath of ["/projects", "/members", "/clients", "/tasks", "/time-logs"]) {
      const paramNames = (committed.paths[listPath].get.parameters || []).map((p: any) => p.name);
      expect(paramNames).toContain("limit");
      expect(paramNames).toContain("cursor");
    }
  });

  it("preserves every published response field and type (breaking change guard)", () => {
    for (const [schemaName, contract] of Object.entries(PUBLISHED_CONTRACTS)) {
      const schema = committed.components.schemas[schemaName] as JsonSchema;
      expect({ schemaName, exists: Boolean(schema) }).toEqual({ schemaName, exists: true });
      assertContractMatches(schema, contract, schemaName);
    }
  });

  it("serialisers match their published zod response schemas", () => {
    expect(
      publicApiErrorResponseSchema.safeParse({
        error: { code: "invalid_request", message: "Bad input", request_id: "req_1" },
      }).success
    ).toBe(true);
    expect(
      meResponseSchema.safeParse({
        user: { id: UUID, name: "Alice", email: "a@example.com", role: "Owner" },
        team: { id: UUID, name: "Team A", organization_id: UUID },
        scopes: ["read", "write"],
        webhooks: false,
      }).success
    ).toBe(true);
    expect(
      projectResponseSchema.safeParse(
        serializeProject({
          id: UUID,
          key: "WEB",
          name: "Website",
          color_code: "#1890ff",
          status_id: UUID,
          status_name: "Active",
          client_id: UUID,
          client_name: "Acme",
          owner_id: UUID,
          owner_name: "Alice",
          start_date: "2026-01-01",
          end_date: "2026-02-01",
          archived: false,
          created_at: ISO,
          updated_at: ISO,
        })
      ).success
    ).toBe(true);
    expect(
      projectStatusResponseSchema.safeParse({
        id: UUID,
        name: "To Do",
        color: "#888888",
        sort_order: 0,
        category: { id: UUID, name: "To Do", is_todo: true, is_doing: false, is_done: false },
      }).success
    ).toBe(true);
    expect(
      memberResponseSchema.safeParse({
        id: UUID,
        user_id: UUID,
        name: "Alice",
        email: "a@example.com",
        role: "Owner",
        active: true,
        created_at: ISO,
      }).success
    ).toBe(true);
    expect(
      clientResponseSchema.safeParse({
        id: UUID,
        name: "Acme",
        status: "active",
        created_at: ISO,
        updated_at: ISO,
      }).success
    ).toBe(true);
    expect(
      taskResponseSchema.safeParse(
        serializeTask({
          id: UUID,
          task_no: 4,
          name: "Ship API",
          description: "<p>Done</p>",
          project_id: UUID,
          project_key: "WEB",
          project_name: "Website",
          status_id: UUID,
          status_name: "Done",
          status_is_done: true,
          priority_id: UUID,
          priority_name: "High",
          parent_task_id: null,
          assignees: [{ id: UUID, user_id: UUID, name: "Alice" }],
          start_date: "2026-01-01",
          end_date: "2026-01-10",
          done: false,
          completed_at: ISO,
          archived: false,
          created_at: ISO,
          updated_at: ISO,
        })
      ).success
    ).toBe(true);
    expect(
      commentResponseSchema.safeParse(
        serializeComment({
          id: UUID,
          task_id: UUID,
          project_id: UUID,
          content: "Hello",
          author_id: UUID,
          author_team_member_id: UUID,
          author_name: "Alice",
          created_at: ISO,
          updated_at: ISO,
        })
      ).success
    ).toBe(true);
    expect(
      timeLogResponseSchema.safeParse(
        serializeTimeLog({
          id: UUID,
          task_id: UUID,
          task_no: 4,
          task_name: "Ship API",
          project_id: UUID,
          project_key: "WEB",
          project_name: "Website",
          user_id: UUID,
          user_name: "Alice",
          time_spent: 1800,
          description: "Worked on routes",
          logged_by_timer: false,
          created_at: ISO,
          updated_at: ISO,
        })
      ).success
    ).toBe(true);
  });
});
