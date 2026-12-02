import express from "express";

import McpConnectionsController from "../../controllers/mcp-connections-controller";
import safeControllerFunction from "../../shared/safe-controller-function";

const mcpConnectionsApiRouter = express.Router();

mcpConnectionsApiRouter.get("/", safeControllerFunction(McpConnectionsController.list));
mcpConnectionsApiRouter.delete("/:id", safeControllerFunction(McpConnectionsController.revoke));

export default mcpConnectionsApiRouter;
