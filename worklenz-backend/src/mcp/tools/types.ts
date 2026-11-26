import { z } from "zod";
import { IApiClient } from "../api-client";
import { IMcpAuth, McpScope } from "../types";

export interface IToolContext {
  auth: IMcpAuth;
  api: IApiClient;
}

export interface IToolOutcome {
  data: unknown;
  targetIds?: string[];
}

/** Thrown for bad input; the message is shown to the AI client so it can correct itself. */
export class ToolInputError extends Error {}

export interface IToolDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  scope: McpScope;
  title: string;
  description: string;
  inputSchema: Shape;
  run: (ctx: IToolContext, args: z.infer<z.ZodObject<Shape>>) => Promise<IToolOutcome>;
}

export const defineTool = <Shape extends z.ZodRawShape>(tool: IToolDefinition<Shape>): IToolDefinition<Shape> => tool;
