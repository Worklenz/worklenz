import { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ApiError } from "../api-client";
import { recordToolCall, ToolCallResult } from "../audit";
import { runWithIdempotency } from "../idempotency";
import { log_error } from "../../shared/utils";
import { IToolContext, IToolDefinition, IToolOutcome, ToolInputError } from "./types";

/** Thrown when a tool or underlying endpoint requires a higher plan tier. */
export class PlanRequiredError extends Error {
  constructor(message = "This feature requires a Business plan.") {
    super(message);
    this.name = "PlanRequiredError";
  }
}

const PLAN_REQUIRED_MESSAGE_RE = /business plan|requires a \w+ plan|plan_required/i;

const textResult = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

const describeFailure = (error: unknown): { message: string; code: string } => {
  if (error instanceof ToolInputError) return { message: error.message, code: "invalid_input" };
  if (error instanceof PlanRequiredError) return { message: error.message.slice(0, 300), code: "plan_required" };
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401: return { message: "Your Worklenz connection is no longer valid. Reconnect it from your AI client.", code: "unauthorized" };
      case 403:
        if (PLAN_REQUIRED_MESSAGE_RE.test(error.message)) {
          return { message: error.message.slice(0, 300), code: "plan_required" };
        }
        return { message: "You don't have permission to do that in Worklenz.", code: "forbidden" };
      case 404: return { message: "Not found, or you don't have access.", code: "not_found" };
      case 429: return { message: "Worklenz is busy. Try again in a moment.", code: "busy" };
      case 502:
      case 504: return { message: "Worklenz could not be reached right now. Try again in a moment.", code: "unavailable" };
      default: return { message: error.message.slice(0, 300), code: "api_error" };
    }
  }
  log_error(error);
  return { message: "Something went wrong in Worklenz. Try again in a moment.", code: "server_error" };
};

/** Runs one tool call: scope check, execution, audit record, and a plain-language error if it fails. */
export const runTool = async (tool: IToolDefinition, ctx: IToolContext, args: unknown): Promise<CallToolResult> => {
  const started = Date.now();
  const record = async (result: ToolCallResult, errorCode?: string, targetIds?: string[]) => {
    const saved = await recordToolCall({
      auth: ctx.auth, tool: tool.name, scope: tool.scope, result, errorCode, targetIds, durationMs: Date.now() - started,
    });
    ctx.onAudit?.(saved);
  };

  if (!ctx.auth.scopes.includes(tool.scope)) {
    await record("denied", "insufficient_scope");
    return textResult("This connection is read-only. Reconnect it with read and write access to make changes.", true);
  }

  try {
    const rawArgs = (args && typeof args === "object" && !Array.isArray(args))
      ? (args as Record<string, unknown>)
      : {};
    const idempotencyKey = typeof rawArgs.idempotency_key === "string" ? rawArgs.idempotency_key.trim() : "";

    let outcome: IToolOutcome;
    if (tool.scope === "write" && idempotencyKey) {
      const { idempotency_key: _ignored, ...restArgs } = rawArgs;
      const result = await runWithIdempotency(
        ctx.auth.userId,
        tool.name,
        idempotencyKey,
        restArgs,
        () => tool.run(ctx, restArgs as never)
      );
      outcome = result.outcome;
    } else {
      outcome = await tool.run(ctx, args as never);
    }

    await record("success", undefined, outcome.targetIds);
    return textResult(JSON.stringify(outcome.data));
  } catch (error) {
    const failure = describeFailure(error);
    await record(failure.code === "forbidden" || failure.code === "plan_required" ? "denied" : "error", failure.code);
    return textResult(failure.message, true);
  }
};
