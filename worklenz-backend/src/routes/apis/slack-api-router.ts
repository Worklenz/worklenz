import express from "express";
import rateLimit from "express-rate-limit";
import { NextFunction } from "express";
import SlackController, { canManageSlackWorkspace } from "../../controllers/slack-controller";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import idParamValidator from "../../middlewares/validators/id-param-validator";
import configIdParamValidator from "../../middlewares/validators/config-id-param-validator";
import projectIdParamValidator from "../../middlewares/validators/project-id-param-validator";
import requireSlackConfigProjectSettings from "../../middlewares/validators/require-slack-config-project-permission";
import safeControllerFunction from "../../shared/safe-controller-function";
import { requireFeature } from "../../shared/entitlements/gates";
import {
  slackOAuthValidator,
  channelSyncValidator,
  channelConfigValidator,
  channelConfigUpdateValidator,
  testNotificationValidator
} from "../../middlewares/validators/slack-validators";

const slackApiRouter = express.Router();

/** Workspace connection changes are limited to team owners and admins. */
const requireSlackWorkspaceManager = (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction) => {
  if (canManageSlackWorkspace(req.user)) return next();
  return res.status(403).send(new ServerResponse(false, null, "Only team owners and admins can manage the Slack workspace"));
};

// Rate limiting specifically for Slack endpoints
// More restrictive to prevent abuse
const slackRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // 100 requests per 15 minutes
  message: {
    done: false,
    message: "Too many Slack API requests. Please try again later.",
    body: null
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Apply rate limiting to all Slack routes
slackApiRouter.use(slackRateLimiter);

// Status and setup routes (simple endpoints matching frontend expectations)
slackApiRouter.get(
  "/status",
  requireFeature("slack_integration"),
  safeControllerFunction(SlackController.getStatus)
);

slackApiRouter.get(
  "/install-url",
  requireFeature("slack_integration"),
  requireSlackWorkspaceManager,
  safeControllerFunction(SlackController.getInstallUrl)
);

slackApiRouter.get(
  "/oauth/callback",
  safeControllerFunction(SlackController.oauthCallback)
);

slackApiRouter.delete(
  "/disconnect",
  requireFeature("slack_integration"),
  requireSlackWorkspaceManager,
  safeControllerFunction(SlackController.disconnect)
);

slackApiRouter.get(
  "/channels",
  requireFeature("slack_integration"),
  safeControllerFunction(SlackController.getAvailableChannels)
);

slackApiRouter.post(
  "/channels/refresh",
  requireFeature("slack_integration"),
  safeControllerFunction(SlackController.refreshChannels)
);

// Workspace routes (legacy - for direct workspace management)
slackApiRouter.post(
  "/workspace/connect",
  requireFeature("slack_integration"),
  requireSlackWorkspaceManager,
  slackOAuthValidator,
  safeControllerFunction(SlackController.connectWorkspace)
);

slackApiRouter.get(
  "/workspace",
  safeControllerFunction(SlackController.getWorkspace)
);

slackApiRouter.delete(
  "/workspace/:workspaceId",
  requireSlackWorkspaceManager,
  idParamValidator,
  safeControllerFunction(SlackController.disconnectWorkspace)
);

// Channel routes
slackApiRouter.post(
  "/workspace/:workspaceId/channels/sync",
  idParamValidator,
  channelSyncValidator,
  safeControllerFunction(SlackController.syncChannels)
);

slackApiRouter.get(
  "/workspace/:workspaceId/channels",
  idParamValidator,
  safeControllerFunction(SlackController.getChannels)
);

// Channel configuration routes (simplified for frontend)
slackApiRouter.get(
  "/channel-configs",
  safeControllerFunction(SlackController.getAllChannelConfigs)
);

slackApiRouter.post(
  "/channel-configs",
  requireFeature("slack_integration"),
  channelConfigValidator,
  requireSlackConfigProjectSettings,
  safeControllerFunction(SlackController.createChannelConfig)
);

slackApiRouter.patch(
  "/channel-configs/:configId",
  configIdParamValidator,
  channelConfigUpdateValidator,
  requireSlackConfigProjectSettings,
  safeControllerFunction(SlackController.updateChannelConfig)
);

slackApiRouter.delete(
  "/channel-configs/:configId",
  configIdParamValidator,
  requireSlackConfigProjectSettings,
  safeControllerFunction(SlackController.deleteChannelConfig)
);

slackApiRouter.post(
  "/channel-configs/:configId/reactivate",
  configIdParamValidator,
  requireSlackConfigProjectSettings,
  safeControllerFunction(SlackController.reactivateChannelConfig)
);

// Legacy routes for more specific queries
slackApiRouter.get(
  "/channel-configs/project/:projectId",
  requireFeature("slack_integration"),
  projectIdParamValidator,
  safeControllerFunction(SlackController.getProjectChannelConfigs)
);

slackApiRouter.get(
  "/channel-configs/organization",
  safeControllerFunction(SlackController.getOrganizationChannelConfigs)
);

// Test notification - extra rate limiting
const testNotificationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5, // 5 test notifications per minute
  message: {
    done: false,
    message: "Too many test notification requests. Please wait before trying again.",
    body: null
  },
  standardHeaders: true,
  legacyHeaders: false,
});

slackApiRouter.post(
  "/test-notification/:configId",
  testNotificationLimiter,
  configIdParamValidator,
  testNotificationValidator,
  requireSlackConfigProjectSettings,
  safeControllerFunction(SlackController.sendTestNotification)
);

// Channel joining routes
slackApiRouter.post(
  "/channels/join",
  safeControllerFunction(SlackController.joinChannel)
);

slackApiRouter.post(
  "/workspace/:workspaceId/channels/auto-join",
  idParamValidator,
  safeControllerFunction(SlackController.autoJoinPublicChannels)
);

export default slackApiRouter;
