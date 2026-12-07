import { z } from "zod";
import { IApiClient } from "../api-client";
import { IMcpAuth, McpScope } from "../types";

export interface IToolContext {
  auth: IMcpAuth;
  api: IApiClient;
  onAudit?: (saved: boolean) => void;
}

export interface IToolOutcome {
  data: unknown;
  targetIds?: string[];
}

/** Thrown for bad input; the message is shown to the AI client so it can correct itself. */
export class ToolInputError extends Error {}

export interface IToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface IToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  scope: McpScope;
  title: string;
  description: string;
  annotations?: IToolAnnotations;
  inputSchema: Shape;
  run: (ctx: IToolContext, args: z.infer<z.ZodObject<Shape>>) => Promise<IToolOutcome>;
}

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .optional()
  .describe("Optional unique key (e.g. a UUID) to prevent duplicate writes if you retry this call.");

export const defineTool = <Shape extends z.ZodRawShape>(tool: IToolDefinition<Shape>): IToolDefinition<Shape> => tool;
