#!/usr/bin/env node

// config should be imported at the top of this file.
import "./config";

import {Server, Socket} from "socket.io";
import http, {IncomingHttpHeaders} from "http";

import app, { startBackgroundWorkers } from "../app";
import { stopAddonWorkers } from "../addons/load-addons";
import {register} from "../socket.io";
import {on_login} from "../socket.io/commands/on-connect";
import {IO} from "../shared/io";
import {isLoginRevoked} from "../shared/access-epoch";
import {ISocketSession} from "../interfaces/socket-session";
import sessionMiddleware from "../middlewares/session-middleware";
import {getLoggedInUserIdFromSocket} from "../socket.io/util";
import {isStaffAdmitted, joinStaffRoom} from "../socket.io/staff-room";
import {startCronJobs} from "../cron_jobs";
import {startDomainRecheckJob} from "../cron_jobs/domain-recheck-job";
import { startAddonJobs } from "../addons/load-addons";
import {startRecurringTasksJob} from "../cron_jobs/recurring-tasks";
import {startProjectFilesCleanupJob} from "../cron_jobs/project-files-cleanup-job";
import {startTaskAttachmentsCleanupJob} from "../cron_jobs/task-attachments-cleanup-job";
import {startSprintAutoScheduleJob} from "../cron_jobs/sprint-auto-schedule-job";
import {startPublicApiCleanupJob} from "../cron_jobs/public-api-cleanup-job";
import {startTaskExportCleanupJob} from "../cron_jobs/task-export-cleanup-job";
import {startAuditLogExportCleanupJob} from "../cron_jobs/audit-log-export-cleanup-job";
import {startAuditLogRetentionJob} from "../cron_jobs/audit-log-retention-job";
import {startSeatReconciliationJob} from "../cron_jobs/seat-reconciliation-job";
import {startCfdDailySnapshotJob} from "../cron_jobs/cfd-daily-snapshot-job";
import FileConstants from "../shared/file-constants";
import {initRedis} from "../redis/client";
import DbTaskStatusChangeListener from "../pg_notify_listeners/db-task-status-changed";
import DbUserSessionsRevokedListener from "../pg_notify_listeners/db-user-sessions-revoked";
import { getEmailConfigurationErrors } from "../shared/email";
import { getDeploymentMode } from "../shared/deployment-mode";
import { isPaddleServiceConfigured } from "../shared/paddle-requests";
import { initializeI18n } from "../config/i18n";
import { startTelemetryHeartbeat } from "../services/telemetry-heartbeat";
import {
  ClientHandshakeIdentity,
  bindClientSocketRooms,
  verifyClientHandshakeToken,
} from "../socket.io/client-handshake-auth";

function normalizePort(val?: string) {
  const p = parseInt(val || "0", 10);
  if (isNaN(p)) return val; // named pipe
  if (p >= 0) return p; // port number
  return false;
}

const port = normalizePort(process.env.PORT);
console.info(`Worklenz deployment mode: ${getDeploymentMode()}`);
// Signup licenses new organizations from this at runtime, so a cloud server that loses it would
// silently hand out self-hosted licenses.
if (!process.env.WORKLENZ_DEPLOYMENT_MODE?.trim()) {
  console.warn("[config] WORKLENZ_DEPLOYMENT_MODE is not set; running as self_hosted, so new signups get a self-hosted license and no trial. Set it to cloud on cloud deployments.");
}
const emailConfigurationErrors = getEmailConfigurationErrors();
if (emailConfigurationErrors.length) {
  console.warn(`Email delivery is not configured: ${emailConfigurationErrors.join("; ")}`);
}
app.set("port", port);

const server = http.createServer(app);

const io = new Server(server, {
  transports: ["websocket"],
  path: "/socket",
  cors: {
    origin: (process.env.SOCKET_IO_CORS || "*").split(",")
  },
  cookie: true
});

const wrap = (middleware: any) => (socket: any, next: any) => middleware(socket.request, {}, next);

io.use(wrap(sessionMiddleware));

io.use(async (socket, next) => {
  // Check for regular user authentication
  const userId = getLoggedInUserIdFromSocket(socket);
  if (userId) {
    try {
      const sessionUser = (socket.request as ISocketSession).session?.passport?.user;
      const revoked = await isLoginRevoked({ id: userId, access_epoch: sessionUser?.access_epoch });
      return revoked ? next(new Error("401 unauthorized")) : next();
    } catch (error) {
      console.error("[SOCKET.IO] session check failed", error);
      return next(new Error("503 service unavailable"));
    }
  }
  
  // Check for client portal authentication via handshake auth
  const auth = socket.handshake.auth;
  if (auth && auth.type === 'client') {
    try {
      const clientAuth = await verifyClientHandshakeToken(auth.token);
      if (clientAuth) {
        (socket.data as { clientAuth?: ClientHandshakeIdentity }).clientAuth = clientAuth;
        return next();
      }
    } catch (error) {
      console.error("[SOCKET.IO] client handshake check failed", error);
      return next(new Error("503 service unavailable"));
    }
  }
  
  return next(new Error("401 unauthorized"));
});

io.engine.on("initial_headers", (headers: IncomingHttpHeaders) => {
  headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains";
  headers["X-Content-Type-Options"] = "nosniff";
  headers["X-Frame-Options"] = "Deny";
  headers["X-XSS-Protection"] = "1; mode=block";
});

io.on("connection", (socket: Socket) => {
  // Bind users.socket_id from the authenticated session on connect so
  // real-time broadcasts (and REST→room fan-out) work even if the client
  // misses re-emitting LOGIN after a silent reconnect.
  const userId = getLoggedInUserIdFromSocket(socket);
  if (userId) {
    void joinStaffRoom(socket, userId).then(() => {
      // Only after the check: a refused socket must not replace the address of the user's live one.
      if (isStaffAdmitted(socket)) return on_login(io, socket, userId);
    }).catch(error => {
      console.error("[SOCKET.IO] session check failed", error);
      // Close the connection itself, so the app reconnects by itself and is checked again.
      socket.conn.close();
    });
  }
  const clientAuth = (socket.data as { clientAuth?: ClientHandshakeIdentity }).clientAuth;
  if (clientAuth) {
    void bindClientSocketRooms(socket, clientAuth).catch(error => {
      console.error("[SOCKET.IO] client session room bind failed", error);
      // Close the connection itself: the app reconnects by itself after a lost connection and is checked
      // again, but never after `socket.disconnect()`, which would leave live updates off.
      socket.conn.close();
    });
  }
  register(io, socket);
});

IO.setInstance(io);

function onError(error: any) {
  DbTaskStatusChangeListener.disconnect();
  DbUserSessionsRevokedListener.disconnect();

  if (error.syscall !== "listen") {
    throw error;
  }

  const bind = typeof port === "string"
    ? `Pipe ${port}`
    : `Port ${port}`;

  // handle specific listen errors with friendly messages
  switch (error.code) {
    case "EACCES":
      console.error(`${bind} requires elevated privileges`);
      process.exit(1);
      break;
    case "EADDRINUSE":
      console.error(`${bind} is already in use`);
      process.exit(1);
      break;
    default:
      throw error;
  }
}

function onListening() {
  const addr = server.address();
  if (!addr) return;

  const bind = typeof addr === "string"
    ? `pipe ${addr}`
    : `port ${addr.port}`;

  if (process.env.ENABLE_EMAIL_CRONJOBS === "true") {
    startCronJobs();
    startAddonJobs();
  }
  // Sends no email, so it does not depend on the switch above: a stale domain must always lapse.
  startDomainRecheckJob();
  startBackgroundWorkers();
  startTelemetryHeartbeat();
  process.env.ENABLE_RECURRING_JOBS === "true" && startRecurringTasksJob();
  startProjectFilesCleanupJob();
  startTaskAttachmentsCleanupJob();
  startPublicApiCleanupJob();
  startSprintAutoScheduleJob();
  startTaskExportCleanupJob();
  startAuditLogExportCleanupJob();
  startAuditLogRetentionJob();
  startSeatReconciliationJob();
  startCfdDailySnapshotJob();
  if (getDeploymentMode() === "cloud" && !isPaddleServiceConfigured()) {
    console.error("[config] The license manager URL is not set (PRODUCTION_SERVER_URL or UAT_SERVER_URL); Paddle checkout will fail.");
  }
  // void initRedis();
  FileConstants.init();
  void DbTaskStatusChangeListener.connect();
  void DbUserSessionsRevokedListener.connect();

  console.info(`Listening on ${bind}`);
}

// Docker gives a container 10 seconds to stop before killing it.
const SHUTDOWN_TIMEOUT_MS = 8000;
let isShuttingDown = false;

async function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  const httpClosed = new Promise<void>(resolve => server.close(() => resolve()));
  // Open sockets would hold the server until the deadline. Closing the transport lets clients reconnect.
  io.engine.close();
  const deadline = new Promise<void>(resolve => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS));
  const cleanup = stopAddonWorkers().catch(error => console.error("[Addon] Worker shutdown failed:", error));
  await Promise.race([Promise.all([httpClosed, cleanup]), deadline]);
  DbTaskStatusChangeListener.disconnect();
  DbUserSessionsRevokedListener.disconnect();
  process.exit(0);
}

server.on("error", onError);
server.on("listening", onListening);

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

const startServer = async (): Promise<void> => {
  try {
    await initializeI18n();
    server.listen(port);
  } catch (error) {
    console.error("Failed to initialize i18n", error);
    process.exit(1);
  }
};

void startServer();
