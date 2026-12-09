export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
};

export function createApiClient(
  base: string,
  getToken: () => Promise<string | undefined>,
  refreshToken: () => Promise<string | undefined>,
) {
  return async function request<T>(
    path: `/api/v1/${string}`,
    { method = "GET", body, signal }: RequestOptions = {},
  ): Promise<{ data: T; meta?: unknown }> {
    if (!path.startsWith("/api/v1/") || /[\\#]/.test(path) ||
        !new URL(path, "https://api.invalid").pathname.startsWith("/api/v1/")) {
      throw new ApiError(0, "INVALID_PATH", "Invalid API path.");
    }
    async function send(token?: string) {
      if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please sign in again.");
      try {
        return await fetch(base.replace(/\/$/, "") + path, {
          method, signal, redirect: "error", cache: "no-store",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
            ...(body !== undefined && { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiError(0, "API_UNAVAILABLE", "Could not reach the dashboard API.");
      }
    }
    let response = await send(await getToken());
    if (response.status === 401 && method === "GET" && !signal?.aborted) {
      response = await send(await refreshToken());
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const messages: Record<number, string> = {
        401: "Please sign in again.",
        403: "You do not have permission to access this resource.",
      };
      throw new ApiError(
        response.status,
        typeof payload?.error?.code === "string" ? payload.error.code : `HTTP_${response.status}`,
        messages[response.status] ?? (typeof payload?.error?.message === "string"
          ? payload.error.message : "The dashboard API request failed."),
      );
    }
    if (!payload || !Object.prototype.hasOwnProperty.call(payload, "data")) {
      throw new ApiError(response.status, "INVALID_RESPONSE", "The dashboard API returned an unexpected response.");
    }
    return payload;
  };
}
