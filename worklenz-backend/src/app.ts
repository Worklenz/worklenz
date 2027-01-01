import createError from "http-errors";
import { isWorkspaceLessAllowedPath } from "./shared/workspace-less-access";
import express, { NextFunction, Request, Response } from "express";
import path from "path";
import cookieParser from "cookie-parser";
import logger from "morgan";
import helmet from "helmet";
import compression from "compression";
import passport from "passport";
import { csrfSync } from "csrf-sync";
import cors from "cors";
import flash from "connect-flash";
import hpp from "hpp";
import rateLimit from "express-rate-limit";

import passportConfig from "./passport";
import apiRouter from "./routes/apis";
import importsApiRouter from "./routes/apis/imports-api-router";
import authRouter from "./routes/auth";
import emailTemplatesRouter from "./routes/email-templates";
import public_router from "./routes/public";
import publicDocumentsRouter from "./routes/public/documents";
import clientPortalApiRouter from "./routes/apis/client-portal-api-router";
import { loadAddonRouters, startAddonWorkers } from "./addons/load-addons";
import { isInternalServer, isProduction, log_error } from "./shared/utils";
import { STORAGE_PROVIDER } from "./shared/constants";
import { isSafeInlineFile, setLocalFileHeaders } from "./shared/local-file-headers";
import { blockPrivateFiles } from "./shared/private-portal-files";
import { verifyLocalSignedUrl } from "./shared/storage";
import sessionMiddleware from "./middlewares/session-middleware";
import { mcpBearerAuth, skipForMcp } from "./middlewares/mcp-bearer-auth";
import mcpOAuthRouter from "./mcp/oauth/oauth-router";
import mcpRouter from "./mcp/mcp-router";
import { isMcpLoopbackRequest } from "./mcp/config";
import publicApiRouter from "./public-api/router";
import { isPublicApiPath, sendPublicApiError } from "./public-api/errors";
import safeControllerFunction from "./shared/safe-controller-function";
import AwsSesController from "./controllers/aws-ses-controller";
import { verifySnsNotification } from "./shared/sns-validator";
import BillingController from "./controllers/billing-controller";
import { CSP_POLICIES } from "./shared/csp";
import importWorker from "./services/import-worker";
import githubWebhookWorker from "./services/github/github-webhook-worker";
import { githubWebhookHandler } from "./services/github/github-webhook-handler";
import taskExportWorker from "./services/task-export/task-export-worker";
import auditLogExportWorker from "./services/audit-log-export/audit-log-export-worker";
import { sqlInjectionDetectorWithBlocking } from "./middlewares/sql-injection-detector";
import { createCsrfRotation } from "./middlewares/csrf-rotation";
import linkPreviewMiddleware from "./middlewares/link-preview-middleware";
import swaggerUi from "swagger-ui-express";
import YAML from "yamljs";
import db from "./config/db";
import { pathWithoutQuery } from "./shared/path-without-query";
import { IWorkLenzRequest } from "./interfaces/worklenz-request";

const app = express();

// Keep application-level protection in place even when a deployment is not
// fronted by the nginx rate-limit configuration.
const globalRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 1_000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, _next, options) => {
    if (isPublicApiPath(req.originalUrl)) {
      sendPublicApiError(req, res, options.statusCode, "rate_limited", "Too many requests. Please try again later.");
      return;
    }
    res.status(options.statusCode).send(options.message);
  },
  // MCP tool calls come back in over loopback and are limited per token instead, not per IP.
  skip: (req) => isMcpLoopbackRequest(req.headers),
});

export const startBackgroundWorkers = (): void => {
  startAddonWorkers();
  if (process.env.IMPORT_WORKER_ENABLED !== "false") {
    importWorker.start();
  }

  if (process.env.TASK_EXPORT_WORKER_ENABLED !== "false") {
    taskExportWorker.start();
  }

  if (process.env.GITHUB_WEBHOOK_WORKER_ENABLED !== "false") {
    githubWebhookWorker.start();
  }

  if (process.env.AUDIT_LOG_EXPORT_WORKER_ENABLED !== "false") {
    auditLogExportWorker.start();
  }
};

// Trust first proxy if behind reverse proxy
app.set("trust proxy", 1);

// Basic middleware setup
app.use(compression());
// Public document links carry their access token in the path, so they are never logged.
// Express routes match case-insensitively, so the check does too.
const PUBLIC_DOCS_PATH = /^\/api\/public\/docs\//i;
// Signed file downloads carry their access in the address too.
const ADDRESS_GRANTS_ACCESS = /^\/(?:api\/public\/docs|storage-dl)\//i;
app.use(logger("dev", { skip: req => ADDRESS_GRANTS_ACCESS.test(req.originalUrl || req.url || "") }));
app.use(express.json({
  limit: "50mb",
  verify: (req: Request & { rawBody?: string }, _res, buf) => {
    const url = req.originalUrl || req.url || "";
    if (url.includes("/webhook/directpay/")) {
      req.rawBody = buf.toString("utf8");
    }
    // GitHub signs the exact bytes; keep the raw buffer for HMAC verification.
    if (url.startsWith("/webhook/github") || url.startsWith("/webhook/addons/")) {
      (req as Request & { rawBodyBuffer?: Buffer }).rawBodyBuffer = Buffer.from(buf);
    }
  },
}));
app.use(express.urlencoded({ extended: false, limit: "50mb" }));
// Return Public API (/v1) error envelope for malformed JSON before CORS/session/CSRF run.
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (isPublicApiPath(req.originalUrl || req.url) && err instanceof SyntaxError && (err as any).status === 400) {
    return sendPublicApiError(req, res, 400, "invalid_json", "Malformed JSON request body.");
  }
  return next(err);
});
app.use(cookieParser(process.env.COOKIE_SECRET));
app.use(globalRateLimiter);
app.use(hpp());

// Helmet security headers
app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false,
  }),
);

app.use((_req: Request, res: Response, next: NextFunction) => {
  // Remove server header to hide server information
  res.removeHeader("server");

  // Content Security Policy (already configured via CSP_POLICIES)
  res.setHeader("Content-Security-Policy", CSP_POLICIES);

  // Strict Transport Security (HSTS) - only in production with HTTPS
  if (isProduction()) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains; preload",
    );
  }

  // Prevent clickjacking attacks
  res.setHeader("X-Frame-Options", "DENY");

  // Prevent MIME type sniffing
  res.setHeader("X-Content-Type-Options", "nosniff");

  // XSS Protection (legacy but still useful for older browsers)
  res.setHeader("X-XSS-Protection", "1; mode=block");

  // Control referrer information
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

  // Restrict browser features and APIs
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(), microphone=(), camera=()",
  );

  next();
});

const parseCsvOrigins = (value?: string): string[] => {
  if (!value) return [];
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
};

// CORS configuration
const allowedOrigins = [
  isProduction()
    ? [
      `http://localhost:5000`,
      `http://127.0.0.1:5000`,
      `https://app.worklenz.com`,
      `https://www.app.worklenz.com`,
      `https://clients.worklenz.com`,
      `https://uat.app.worklenz.com`,
      `https://www.uat.app.worklenz.com`,
      `https://uat.clients.worklenz.com`,
      `https://appleid.apple.com`, // Allow Apple Sign-In OAuth requests
    ]
    : [
      "http://localhost:3000",
      "http://localhost:5173",
      "http://localhost:5174",
      "http://127.0.0.1:5173",
      "http://127.0.0.1:3000",
      "http://127.0.0.1:5000",
      `http://localhost:5000`,
      `https://appleid.apple.com`, // Allow Apple Sign-In OAuth requests
    ]
].flat();

allowedOrigins.push(
  ...parseCsvOrigins(process.env.SERVER_CORS),
  ...parseCsvOrigins(process.env.FRONTEND_URL)
);

// MCP OAuth endpoints are public and cookie-less: mounted before the global CORS, session and CSRF.
app.use(mcpOAuthRouter);
app.use("/mcp", mcpRouter);
// Public API (/v1) uses Bearer API keys only, sends no CORS headers, and never touches session or CSRF.
app.use("/v1", publicApiRouter);

app.use(cors({
  origin: (origin, callback) => {
    // In development, allow all requests
    if (!isProduction()) {
      return callback(null, true);
    }

    // In production, allow requests without Origin header (for mobile apps, native clients)
    // Mobile apps and native clients typically don't send Origin headers
    if (!origin) {
      return callback(null, true);
    }

    // If Origin header is present in production, validate it against whitelist
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      console.log("Blocked origin:", origin, process.env.NODE_ENV);
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: [
    "Origin",
    "X-Requested-With",
    "Content-Type",
    "Accept",
    "Authorization",
    "X-CSRF-Token",
    "x-client-token",
    "x-silent-request",
    "Cache-Control",
    "cache-control",
    "Pragma",
    "pragma",
  ],
  exposedHeaders: ["Set-Cookie", "X-CSRF-Token", "Content-Disposition"]
}));

// Handle preflight requests
app.options("*", cors());

// The middleware can be re-enabled for monitoring if needed, but blocking is no longer necessary
// if (isProduction()) {
//   app.use(sqlInjectionDetectorWithBlocking);
// }

// Session setup - must be before passport and CSRF
app.use(mcpBearerAuth);
app.use(skipForMcp(sessionMiddleware));

// Passport initialization
passportConfig(passport);
app.use(passport.initialize());
app.use(skipForMcp(passport.session()));

// Flash messages
app.use(flash());

// Auth check middleware
async function isLoggedIn(req: Request, res: Response, next: NextFunction) {
  // Allow client portal invitation routes to bypass authentication
  const fullPath = pathWithoutQuery(req.originalUrl || req.url || "");

  if (
    req.path.includes("/client-portal/invitation/") ||
    req.path.includes("/client-portal/auth/login") ||
    req.path.includes("/client-portal/auth/refresh") ||
    req.path.includes("/client-portal/handle-organization-invite") ||
    req.path.startsWith("/invite/team/") ||
    req.path.startsWith("/invite/project/") ||
    req.path.includes("/imports/auth/asana/callback") ||
    fullPath.includes("/client-portal/invitation/") ||
    fullPath.includes("/client-portal/auth/login") ||
    fullPath.includes("/client-portal/auth/refresh") ||
    fullPath.includes("/client-portal/handle-organization-invite") ||
    fullPath.startsWith("/invite/team/") ||
    fullPath.startsWith("/invite/project/") ||
    fullPath.includes("/imports/auth/asana/callback")
  ) {
    return next();
  }
  if (!req.user) return next(createError(401));

  try {
    const sessionUser = (req as IWorkLenzRequest).user;

    // A user who has not created or joined a workspace yet may only use the account setup and
    // invitation endpoints; everything else needs a team.
    if (sessionUser?.needs_workspace) {
      if (isWorkspaceLessAllowedPath(req.path, req.method)) return next();
      return res.status(403).send({
        success: false,
        message: "Create or join a workspace to continue.",
        body: { code: "NEEDS_WORKSPACE" },
      });
    }

    const result = await db.query(
      `SELECT 1
       FROM team_members
       WHERE user_id = $1
         AND team_id = $2
         AND active = TRUE
       LIMIT 1`,
      [sessionUser?.id, sessionUser?.team_id],
    );

    if (result.rowCount) return next();

    const fallbackTeamResult = await db.query(
      `SELECT tm.team_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.user_id = $1
         AND tm.active = TRUE
       ORDER BY (t.user_id = $1) DESC, tm.created_at ASC
       LIMIT 1`,
      [sessionUser?.id],
    );
    const fallbackTeamId = fallbackTeamResult.rows[0]?.team_id;

    if (fallbackTeamId) {
      await db.query("SELECT set_active_team($1, $2)", [sessionUser?.id, fallbackTeamId]);
      const refreshedResult = await db.query(
        "SELECT deserialize_user($1) AS user",
        [sessionUser?.id],
      );
      const refreshedUser = refreshedResult.rows[0]?.user;
      if (refreshedUser) {
        (req as IWorkLenzRequest).user = refreshedUser;
      }
      return next();
    }

    req.logout(() => undefined);
    return res.status(403).send({
      success: false,
      message: "Your access to this team has been deactivated.",
    });
  } catch (error) {
    log_error(error);
    return next(createError(500));
  }
}

// Enhanced with stronger token generation
const { invalidCsrfTokenError, generateToken, csrfSynchronisedProtection } =
  csrfSync({
    getTokenFromRequest: (req: Request) => {
      // Express normalizes headers to lowercase, so check both cases
      const token =
        (req.headers["x-csrf-token"] as string) ||
        (req.headers["X-CSRF-Token"] as string) ||
        (req.body && req.body["_csrf"]);

      return token;
    },
    // Note: csrf-sync uses crypto.randomBytes internally, which is secure
    // Token size is determined by the library (typically 32 bytes)
  });

// Only exclude: webhooks, public routes, and specific invitation endpoints
app.use((req, res, next) => {
  // MCP bearer requests carry no cookie, so CSRF does not apply; they are limited to an allowlist.
  if ((req as IWorkLenzRequest).mcpAuth) return next();

  const stateChangingMethods = ["POST", "PUT", "DELETE", "PATCH"];
  const isStateChanging = stateChangingMethods.includes(req.method);

  // Get all possible path variations early
  const path = req.path || "";
  // Query string stripped: an exemption must never be triggered by `?x=/client-portal/` or `?x=/webhook/...`.
  const originalUrl = pathWithoutQuery(req.originalUrl || req.url || "");
  const baseUrl = req.baseUrl || "";

  // Always exclude webhooks (external services can't provide CSRF tokens)
  if (path.startsWith("/webhook/") || originalUrl.startsWith("/webhook/") ||
    originalUrl.includes("/webhook/directpay/")) {
    log_error(`[CSRF] Excluding webhook: ${path}`);
    return next();
  }

  // Shared documents are authorized by the token in the path alone, never by cookies.
  if (PUBLIC_DOCS_PATH.test(originalUrl)) return next();

  // Exclude public routes (read-only or public access)
  if (path.startsWith("/public/") || originalUrl.startsWith("/public/")) {
    log_error(`[CSRF] Excluding public route: ${path}`);
    return next();
  }

  // Exclude specific invitation endpoints (these have their own token validation)
  if (
    path.startsWith("/invite/team/") ||
    path.startsWith("/invite/project/") ||
    path.includes("/client-portal/invitation/") ||
    path.includes("/client-portal/handle-organization-invite") ||
    originalUrl.includes("/client-portal/invitation/") ||
    originalUrl.includes("/client-portal/handle-organization-invite")
  ) {
    log_error(`[CSRF] Excluding invitation route: ${path}`);
    return next();
  }

  // Exclude all client portal endpoints (they use client token authentication)
  // SECURITY NOTE: Client portal uses token-based auth (x-client-token header) instead of cookies.
  // Custom headers are NOT automatically sent by browsers in cross-origin requests, making this
  // inherently CSRF-resistant. CSRF attacks rely on browsers automatically including credentials
  // (cookies), which doesn't apply to custom headers that require explicit JavaScript to send.
  // Additional protections: token verification, origin validation, and rate limiting are still applied.
  // Check multiple path variations to ensure we catch all cases
  const isClientPortalRoute =
    path.startsWith("/client-portal") ||
    path.startsWith("/api/client-portal") ||
    originalUrl.startsWith("/api/client-portal") ||
    originalUrl.startsWith("/client-portal") ||
    originalUrl.includes("/client-portal/") ||
    baseUrl.includes("/client-portal");

  if (isClientPortalRoute) {
    return next();
  }

  // Exclude the CSRF token endpoint itself (GET requests to fetch tokens)
  // Use strict matching to only exempt the actual token endpoint, not routes containing the substring
  if (
    req.path === "/csrf-token" ||
    originalUrl === "/csrf-token" ||
    originalUrl.startsWith("/csrf-token/") ||
    path === "/csrf-token" ||
    path.startsWith("/csrf-token/")
  ) {
    return next();
  }

  // Exclude mobile app authentication endpoints (mobile apps can't send CSRF tokens)
  // Check both with and without /secure prefix since req.path might vary depending on mounting
  const authPaths = [
    "/login",
    "/secure/login",
    "/signup",
    "/secure/signup",
    "/signup/check",
    "/secure/signup/check",
    "/verify",
    "/secure/verify",
    "/reset-password",
    "/secure/reset-password",
    "/update-password",
    "/secure/update-password",
    "/verify-captcha",
    "/secure/verify-captcha",
    "/google/mobile",
    "/secure/google/mobile",
    "/apple/mobile",
    "/secure/apple/mobile",
    "/google",
    "/secure/google",
    "/google/verify",
    "/secure/google/verify",
    "/apple",
    "/secure/apple",
    "/apple/verify",
    "/secure/apple/verify",
    "/apple/desktop/callback",
    "/secure/apple/desktop/callback",
  ];

  if (authPaths.includes(req.path)) {
    return next();
  }

  // This protects POST, PUT, DELETE, PATCH operations from CSRF attacks
  // GET, OPTIONS, HEAD requests don't need CSRF protection
  if (isStateChanging) {
    csrfSynchronisedProtection(req, res, (err) => {
      if (err) {
        console.error(`[CSRF] CSRF protection error:`, err);
        console.error(`[CSRF] Request details:`, {
          method: req.method,
          path: req.path,
          originalUrl: req.originalUrl,
          url: req.url,
        });
      }
      next(err);
    });
  } else {
    next();
  }
});

// Set CSRF token method on request object for compatibility
app.use((req: Request, res: Response, next: NextFunction) => {
  // Add csrfToken method to request object for compatibility
  if (!req.csrfToken && generateToken) {
    req.csrfToken = (overwrite?: boolean) => generateToken(req, overwrite);
  }
  next();
});

// CSRF token refresh endpoint
// Note: This endpoint doesn't require authentication, but needs a session
app.get("/csrf-token", (req: Request, res: Response) => {
  try {
    // Check if session exists (csrf-sync requires session)
    if (!req.session) {
      return res
        .status(401)
        .json({ done: false, message: "Session required for CSRF token" });
    }

    const token = generateToken(req);
    if (!token) {
      log_error("[CSRF] Failed to generate token");
      return res
        .status(500)
        .json({ done: false, message: "Failed to generate CSRF token" });
    }

    // Also send token in header for convenience
    res.setHeader("X-CSRF-Token", token);
    res
      .status(200)
      .json({ done: true, message: "CSRF token refreshed", token });
  } catch (error: any) {
    log_error("[CSRF] Error generating token:", error);
    res
      .status(500)
      .json({
        done: false,
        message: "Failed to generate CSRF token",
        error: error?.message,
      });
  }
});

// Webhook endpoints (no CSRF required; SNS signature verified)
// Support AWS SNS text/plain content type alongside application/json
const snsBodyParser = express.text({ type: ["text/plain", "application/json"], limit: "10mb" });

app.post(
  "/webhook/emails/bounce",
  snsBodyParser,
  safeControllerFunction(verifySnsNotification),
  safeControllerFunction(AwsSesController.handleBounceResponse),
);
app.post(
  "/webhook/emails/complaints",
  snsBodyParser,
  safeControllerFunction(verifySnsNotification),
  safeControllerFunction(AwsSesController.handleComplaintResponse),
);
app.post(
  "/webhook/emails/delivery",
  snsBodyParser,
  safeControllerFunction(verifySnsNotification),
  safeControllerFunction(AwsSesController.handleDeliveryEvents),
);
app.post(
  "/webhook/emails/reply",
  snsBodyParser,
  safeControllerFunction(verifySnsNotification),
  safeControllerFunction(AwsSesController.handleReplies),
);

// DirectPay webhook test endpoint (GET) - verify webhook is reachable
// GitHub App webhooks (HMAC verified inside the handler; no session/CSRF)
app.post("/webhook/github", githubWebhookHandler as any);

app.get("/webhook/directpay/card-response", (req: Request, res: Response) => {
  console.log("[DirectPay Webhook Test] GET request received");
  res.status(200).json({
    message: "DirectPay webhook endpoint is reachable",
    timestamp: new Date().toISOString(),
    url: req.url,
    headers: req.headers
  });
});

// DirectPay webhook (no auth/CSRF required - called by DirectPay server)
// Add raw body parser to handle text/plain and capture raw payload
app.post("/webhook/directpay/card-response",
  express.raw({ type: "*/*", limit: "10mb" }),
  (req: any, res: Response, next: NextFunction) => {
    // Log raw body for debugging
    console.log("[DirectPay Webhook] Raw body type:", typeof req.body);
    console.log("[DirectPay Webhook] Raw body:", req.body);
    console.log("[DirectPay Webhook] Content-Type:", req.headers["content-type"]);

    // If body is Buffer (raw), try to parse it
    if (Buffer.isBuffer(req.body)) {
      try {
        const bodyString = req.body.toString("utf8");
        req.rawBody = bodyString;
        console.log("[DirectPay Webhook] Body string:", bodyString);

        // Try to parse as JSON
        try {
          req.body = JSON.parse(bodyString);
          console.log("[DirectPay Webhook] Parsed JSON body:", req.body);
        } catch (jsonError) {
          // If not JSON, try base64 decode
          try {
            const decoded = Buffer.from(bodyString, "base64").toString("utf8");
            req.body = JSON.parse(decoded);
            console.log("[DirectPay Webhook] Decoded base64 and parsed JSON:", req.body);
          } catch (base64Error) {
            console.error("[DirectPay Webhook] Failed to parse body:", jsonError, base64Error);
            req.body = { raw: bodyString };
          }
        }
      } catch (error) {
        console.error("[DirectPay Webhook] Error processing raw body:", error);
      }
    }
    next();
  },
  safeControllerFunction(BillingController.handleCardAddResponse)
);

// Static file serving
if (isProduction()) {
  app.use(
    express.static(path.join(__dirname, "build"), {
      maxAge: "1y",
      etag: false,
    }),
  );

  // Handle compressed files
  app.get("*.js", (req, res, next) => {
    if (req.header("Accept-Encoding")?.includes("br")) {
      req.url = `${req.url}.br`;
      res.set("Content-Encoding", "br");
      res.set("Content-Type", "application/javascript; charset=UTF-8");
    } else if (req.header("Accept-Encoding")?.includes("gzip")) {
      req.url = `${req.url}.gz`;
      res.set("Content-Encoding", "gzip");
      res.set("Content-Type", "application/javascript; charset=UTF-8");
    }
    next();
  });
} else {
  app.use(express.static(path.join(__dirname, "public")));
}

// Serve locally-stored uploads (avatars, attachments, ...) when the local
// storage provider is active. Must be mounted in every environment - self-hosted
// deployments run with NODE_ENV=production - not just in development.
if (STORAGE_PROVIDER === "local") {
  // Expiring, HMAC-signed downloads (files, previews, exports). Mirrors presigned S3/Azure URLs.
  app.get(/^\/storage-dl\/(.+)$/, (req: Request, res: Response) => {
    let key: string;
    try {
      key = decodeURIComponent(req.params[0]);
    } catch {
      return res.status(400).end();
    }
    const verified = verifyLocalSignedUrl(key, req.query);
    if (!verified) return res.status(403).end();

    const fileName = (verified.name || path.basename(key)).replace(/[\r\n"\\]/g, "_");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    const safeInline = isSafeInlineFile(verified.filePath);
    res.setHeader(
      "Content-Disposition",
      `${verified.inline && safeInline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );
    res.sendFile(verified.filePath, { dotfiles: "deny" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });

  app.use(
    "/storage",
    blockPrivateFiles,
    express.static(path.join(process.cwd(), "storage"), {
      index: false,
      setHeaders: setLocalFileHeaders,
    }),
  );
}

// Swagger UI documentation (development only)
if (!isProduction()) {
  try {
    const swaggerDocument = YAML.load(
      path.join(__dirname, "docs/openapi.yaml"),
    );

    app.use(
      "/api-docs",
      swaggerUi.serve,
      swaggerUi.setup(swaggerDocument, {
        customCss: ".swagger-ui .topbar { display: none }",
        customSiteTitle: "Worklenz API Documentation",
        swaggerOptions: {
          persistAuthorization: true,
          displayRequestDuration: true,
          filter: true,
          tryItOutEnabled: true,
        },
      }),
    );

    const swaggerPort = process.env.PORT || "3000";
    console.log(
      `📚 Swagger UI available at http://localhost:${swaggerPort}/api-docs`,
    );
  } catch (error) {
    console.error("Failed to load OpenAPI documentation:", error);
  }
}

// Rate limiting is handled by nginx - see nginx configuration for rate limit zones:
// - api_general: 200 req/s + burst 50
// - api_auth: 10 req/s + burst 10
// - api_export: 20 req/s + burst 30
// - api_socket: 50 req/s + burst 30

import { blockReadOnlyMembers, refreshReadOnlyState } from "./middlewares/read-only-member-middleware";

// Create CSRF rotation middleware
const csrfRotation = createCsrfRotation(generateToken);

// Routes
// Add CSRF token rotation to state-changing routes
// TEMPORARY: Disable CSRF rotation to prevent token conflicts with concurrent requests
// Backward compatibility for clients still calling /api/imports (without v1 prefix)
app.use("/api/public/docs", publicDocumentsRouter);
app.use("/api/v1", isLoggedIn, refreshReadOnlyState, blockReadOnlyMembers, apiRouter);
app.use("/api/imports", isLoggedIn, refreshReadOnlyState, blockReadOnlyMembers, importsApiRouter);
app.use("/api/client-portal", clientPortalApiRouter);

// Dynamic Addon routers
loadAddonRouters(app, isLoggedIn);
app.use("/secure", authRouter);
app.use("/public", public_router);

if (isInternalServer()) {
  app.use("/email-templates", emailTemplatesRouter);
}

// CSRF error handler
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (err === invalidCsrfTokenError) {
    return res.status(403).json({
      done: false,
      message: "Invalid CSRF token",
      body: null,
    });
  }
  next(err);
});

// Open Graph link previews for Slack/Discord/etc. crawlers (task & comment links)
app.get(
  ["/worklenz/t/:taskId", "/worklenz/c/:commentId", "/worklenz/projects/:projectId"],
  linkPreviewMiddleware
);

// React app handling - serve index.html for all non-API routes
app.get("*", (req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(
    path.join(__dirname, isProduction() ? "build" : "public", "index.html"),
  );
});

// Global error handler
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const status = err.status || 500;

  if (res.headersSent) {
    return;
  }

  if (isPublicApiPath(req.originalUrl || req.url)) {
    const isJsonError = err instanceof SyntaxError && status === 400;
    const code = isJsonError ? "invalid_json" : status === 404 ? "not_found" : "internal_error";
    const message = isJsonError
      ? "Malformed JSON request body."
      : status === 404
        ? "Endpoint not found."
        : "Internal server error.";
    sendPublicApiError(req, res, isJsonError ? 400 : status >= 500 ? 500 : status, code, message);
    return;
  }

  res.status(status);

  // Send structured error response
  res.json({
    done: false,
    message: (isProduction() && status >= 500) ? "Internal Server Error" : err.message,
    body: null,
    ...(process.env.NODE_ENV === "development" ? { stack: err.stack } : {}),
  });
});

export default app;
