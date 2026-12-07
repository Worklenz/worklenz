import express from "express";

import McpOAuthController from "../../controllers/mcp-oauth-controller";
import safeControllerFunction from "../../shared/safe-controller-function";

const mcpOAuthApiRouter = express.Router();

mcpOAuthApiRouter.get("/authorize/preview", safeControllerFunction(McpOAuthController.preview));
mcpOAuthApiRouter.post("/authorize/approve", safeControllerFunction(McpOAuthController.approve));
mcpOAuthApiRouter.post("/authorize/deny", safeControllerFunction(McpOAuthController.deny));

export default mcpOAuthApiRouter;
