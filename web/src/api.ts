export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Mail API writes use JSON and the browser's same-origin session cookie. */
export async function request<T>(
  path: string,
  { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      typeof failure?.error === "string"
        ? failure.error
        : `Request failed (HTTP ${response.status}).`,
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
