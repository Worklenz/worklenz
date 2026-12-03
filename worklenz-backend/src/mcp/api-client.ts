import { MCP_LOOPBACK_HEADER, getInternalApiUrl, getLoopbackSecret } from "./config";

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_CHARS = 5_000_000;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly mayHaveCommitted: boolean = false
  ) {
    super(message);
  }
}

export interface IApiClient {
  get: <T>(path: string, query?: Record<string, string | number | undefined>) => Promise<T>;
  post: <T>(path: string, body: unknown) => Promise<T>;
  put: <T>(path: string, body: unknown) => Promise<T>;
  del: <T>(path: string) => Promise<T>;
}

const assertApiPath = (path: string) => {
  if (!path.startsWith("/api/v1/")) throw new Error("Internal API paths must start with /api/v1/.");
};

const parsePayload = async (response: Response): Promise<{ done?: boolean; body?: unknown; message?: string }> => {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) throw new ApiError(502, "The response was too large.");
  try { return JSON.parse(text); } catch { return {}; }
};

const withTimeout = <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  return fn(controller.signal).finally(() => clearTimeout(timer));
};

const sharedHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  [MCP_LOOPBACK_HEADER]: getLoopbackSecret(),
  Accept: "application/json",
});

const handleResponse = async (response: Response): Promise<unknown> => {
  const payload = await parsePayload(response);
  if (!response.ok) throw new ApiError(response.status, (payload as { message?: string }).message ?? `Request failed (${response.status}).`);
  if ((payload as { done?: boolean }).done === false) throw new ApiError(200, (payload as { message?: string }).message ?? "The request was not completed.");
  return (payload as { body?: unknown }).body;
};

/**
 * Calls the Worklenz API as the connected user, through the normal routes and their permission
 * checks. The token is only ever sent to the server's own address.
 */
export const createApiClient = (accessToken: string, baseUrl: string = getInternalApiUrl()): IApiClient => ({
  get: <T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> => {
    try { assertApiPath(path); } catch (err) { return Promise.reject(err); }
    const url = new URL(path, baseUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
    }
    return withTimeout(async (signal) => {
      try {
        const response = await fetch(url, { headers: sharedHeaders(accessToken), signal, redirect: "error" });
        return handleResponse(response) as Promise<T>;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if ((error as Error).name === "AbortError") throw new ApiError(504, "Worklenz took too long to respond.", true);
        throw new ApiError(502, "Could not reach Worklenz.", true);
      }
    });
  },

  post: <T>(path: string, body: unknown): Promise<T> => {
    try { assertApiPath(path); } catch (err) { return Promise.reject(err); }
    return withTimeout(async (signal) => {
      try {
        const response = await fetch(new URL(path, baseUrl), {
          method: "POST",
          headers: { ...sharedHeaders(accessToken), "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
          redirect: "error",
        });
        return handleResponse(response) as Promise<T>;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if ((error as Error).name === "AbortError") throw new ApiError(504, "Worklenz took too long to respond.", true);
        throw new ApiError(502, "Could not reach Worklenz.", true);
      }
    });
  },

  put: <T>(path: string, body: unknown): Promise<T> => {
    try { assertApiPath(path); } catch (err) { return Promise.reject(err); }
    return withTimeout(async (signal) => {
      try {
        const response = await fetch(new URL(path, baseUrl), {
          method: "PUT",
          headers: { ...sharedHeaders(accessToken), "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
          redirect: "error",
        });
        return handleResponse(response) as Promise<T>;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if ((error as Error).name === "AbortError") throw new ApiError(504, "Worklenz took too long to respond.", true);
        throw new ApiError(502, "Could not reach Worklenz.", true);
      }
    });
  },

  del: <T>(path: string): Promise<T> => {
    try { assertApiPath(path); } catch (err) { return Promise.reject(err); }
    return withTimeout(async (signal) => {
      try {
        const response = await fetch(new URL(path, baseUrl), {
          method: "DELETE",
          headers: sharedHeaders(accessToken),
          signal,
          redirect: "error",
        });
        return handleResponse(response) as Promise<T>;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if ((error as Error).name === "AbortError") throw new ApiError(504, "Worklenz took too long to respond.", true);
        throw new ApiError(502, "Could not reach Worklenz.", true);
      }
    });
  },
});
