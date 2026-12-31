import db from "../config/db";
import { PlanTier } from "../shared/entitlements/types";
import { log_error } from "../shared/utils";
import { PUBLIC_API_RATE_LIMITS, getWorkspaceDailyLimit } from "./config";
import { IPublicApiAuth } from "./types";

export type RateLimitCheckResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; message: string };

interface IWindowBucket {
  bucketKey: string;
  windowStart: Date;
  expiresAt: Date;
  limit: number;
  message: string;
}

const getMinuteWindow = (nowMs: number) => {
  const startMs = Math.floor(nowMs / 60_000) * 60_000;
  const endMs = startMs + 60_000;
  return {
    start: new Date(startMs),
    expiresAt: new Date(endMs + 60_000), // small grace window for clean expiry
    retryAfterSeconds: Math.max(1, Math.ceil((endMs - nowMs) / 1000)),
  };
};

const getUtcDayWindow = (nowMs: number) => {
  const now = new Date(nowMs);
  const startMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const endMs = startMs + 86_400_000;
  return {
    start: new Date(startMs),
    expiresAt: new Date(endMs + 3_600_000),
    retryAfterSeconds: Math.max(1, Math.ceil((endMs - nowMs) / 1000)),
  };
};

/**
 * Single atomic fixed-window upsert. Increments only when count < limit; returns true if admitted.
 */
const incrementBucketIfUnderLimit = async (bucket: IWindowBucket): Promise<boolean> => {
  const result = await db.query(
    `INSERT INTO public_api_rate_counters (bucket_key, window_start, expires_at, count)
     VALUES ($1, $2::timestamptz, $3::timestamptz, 1)
     ON CONFLICT (bucket_key, window_start)
     DO UPDATE SET count = public_api_rate_counters.count + 1
       WHERE public_api_rate_counters.count < $4
     RETURNING count`,
    [bucket.bucketKey, bucket.windowStart.toISOString(), bucket.expiresAt.toISOString(), bucket.limit]
  );
  return (result.rows?.length ?? 0) > 0;
};

const decrementBucket = async (bucket: IWindowBucket): Promise<void> => {
  await db
    .query(
      `UPDATE public_api_rate_counters
          SET count = GREATEST(count - 1, 0)
        WHERE bucket_key = $1
          AND window_start = $2::timestamptz`,
      [bucket.bucketKey, bucket.windowStart.toISOString()]
    )
    .catch(log_error);
};

/**
 * Checks per-key minute limit, per-key write minute limit (when isWrite), and per-workspace daily limit.
 * Uses fixed-window PostgreSQL counters with atomic conditional upserts — no advisory locks or table scans.
 */
export const checkPublicApiRateLimit = async (
  auth: IPublicApiAuth,
  planTier: PlanTier | undefined,
  isWrite: boolean,
  nowMs: number = Date.now()
): Promise<RateLimitCheckResult> => {
  const minute = getMinuteWindow(nowMs);
  const day = getUtcDayWindow(nowMs);
  const dailyLimit = getWorkspaceDailyLimit(planTier);

  const buckets: Array<IWindowBucket & { retryAfterSeconds: number }> = [
    {
      bucketKey: `org:${auth.organizationId}:all:day`,
      windowStart: day.start,
      expiresAt: day.expiresAt,
      limit: dailyLimit,
      retryAfterSeconds: day.retryAfterSeconds,
      message: "Daily workspace API rate limit exceeded.",
    },
    {
      bucketKey: `key:${auth.apiKeyId}:all:min`,
      windowStart: minute.start,
      expiresAt: minute.expiresAt,
      limit: PUBLIC_API_RATE_LIMITS.perKeyPerMinute,
      retryAfterSeconds: minute.retryAfterSeconds,
      message: "Per-key API rate limit exceeded.",
    },
  ];

  if (isWrite) {
    buckets.push({
      bucketKey: `key:${auth.apiKeyId}:write:min`,
      windowStart: minute.start,
      expiresAt: minute.expiresAt,
      limit: PUBLIC_API_RATE_LIMITS.perKeyWritesPerMinute,
      retryAfterSeconds: minute.retryAfterSeconds,
      message: "Per-key API write rate limit exceeded.",
    });
  }

  const incremented: IWindowBucket[] = [];
  for (const bucket of buckets) {
    const admitted = await incrementBucketIfUnderLimit(bucket);
    if (!admitted) {
      await Promise.all(incremented.map((prev) => decrementBucket(prev)));
      return {
        allowed: false,
        retryAfterSeconds: bucket.retryAfterSeconds,
        message: bucket.message,
      };
    }
    incremented.push(bucket);
  }

  return { allowed: true };
};
