import { Client, Notification } from "pg";
import dbConfig from "../config/db-config";
import { IO } from "../shared/io";

export const USER_SESSIONS_REVOKED_CHANNEL = "user_sessions_revoked";
const RECONNECT_DELAY_MS = 5000;

/** Closes the sockets this server instance holds for a user. */
export function disconnectUserSockets(userId: string): void {
  IO.getInstance()?.in(`user:${userId}`).disconnectSockets(true);
}

/**
 * Sockets live on whichever instance accepted them, so revoking a user's sessions is announced
 * through Postgres and every instance closes its own.
 */
export default class DbUserSessionsRevokedListener {
  private static client: Client | null = null;
  private static stopped = false;

  public static async connect(): Promise<void> {
    this.stopped = false;
    const client = new Client(dbConfig);
    try {
      client.on("error", error => this.retry(client, error));
      await client.connect();
      client.on("notification", (notification: Notification) => {
        if (notification.channel === USER_SESSIONS_REVOKED_CHANNEL && notification.payload)
          disconnectUserSockets(notification.payload);
      });
      await client.query(`LISTEN ${USER_SESSIONS_REVOKED_CHANNEL}`);
      this.client = client;
    } catch (error) {
      this.retry(client, error);
    }
  }

  public static disconnect(): void {
    this.stopped = true;
    void this.client?.end().catch(() => undefined);
    this.client = null;
  }

  private static retry(client: Client, error: unknown): void {
    console.error("DbUserSessionsRevokedListener lost its connection.", error);
    client.removeAllListeners();
    client.on("error", () => undefined);
    void client.end().catch(() => undefined);
    if (this.client === client) this.client = null;
    if (!this.stopped) setTimeout(() => void this.connect(), RECONNECT_DELAY_MS).unref();
  }
}
