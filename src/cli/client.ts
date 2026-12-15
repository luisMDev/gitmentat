// HTTP client for the GitMentat server API, with the CLI's error model:
// every failure becomes a CliError carrying a stable code and exit code.

/** Exit codes. Stable: agents branch on them. Documented in docs/cli.md. */
export const EXIT = {
  OK: 0,
  /** Unexpected failure (server error, bad response). */
  ERROR: 1,
  /** Bad command line: unknown command or option, missing argument, ambiguous name. */
  USAGE: 2,
  /** GitMentat is not running, or cannot be reached. */
  NOT_RUNNING: 3,
  /** The repository, tab, branch, commit or entry does not exist. */
  NOT_FOUND: 4,
  /** The app refused the change (not a git repository, last tab, bad value...). */
  REJECTED: 5,
  /** The data is not ready yet (first snapshot still building, timeline off); retry later. */
  NOT_READY: 6,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode,
    /** Machine-readable reason: "not_running", "not_found", "not_a_repo", "ambiguous", "usage"... */
    readonly code: string,
    /** Extra data for --json output (e.g. candidates of an ambiguous name). */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Maps an HTTP error response to a CliError. */
export function errorFromResponse(status: number, body: { error?: unknown; code?: unknown; candidates?: unknown } | null): CliError {
  const message = typeof body?.error === "string" && body.error ? body.error : "Request failed with HTTP " + status + ".";
  const code = typeof body?.code === "string" ? body.code : undefined;
  const details = Array.isArray(body?.candidates) && body.candidates.length ? { candidates: body.candidates } : undefined;
  if (code === "ambiguous") return new CliError(message, EXIT.USAGE, code, details);
  if (status === 404) return new CliError(message, EXIT.NOT_FOUND, code ?? "not_found", details);
  if (status === 400 || status === 409 || status === 422) return new CliError(message, EXIT.REJECTED, code ?? "rejected", details);
  if (status === 503) return new CliError(message, EXIT.NOT_READY, code ?? "not_ready", details);
  if (status === 403 || status === 421) {
    return new CliError(message + " (the server refused the request; is GAT_ALLOWED_HOSTS needed?)", EXIT.ERROR, "forbidden");
  }
  return new CliError(message, EXIT.ERROR, code ?? "server_error", details);
}

export class ApiClient {
  constructor(
    /** Base URL without a trailing slash, e.g. "http://127.0.0.1:4317". */
    readonly baseUrl: string,
    private readonly fetchFn: FetchFn = fetch,
    private readonly timeoutMs = 30_000,
  ) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(this.baseUrl + "/api" + path, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new CliError("Lost the connection to GitMentat at " + this.baseUrl + ": " + (e as Error).message, EXIT.NOT_RUNNING, "not_running");
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      if (res.ok) throw new CliError("The server sent a response that is not JSON.", EXIT.ERROR, "bad_response");
    }
    if (!res.ok) throw errorFromResponse(res.status, data as Record<string, unknown> | null);
    return data as T;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }
  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.request<T>("POST", path, body);
  }
  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PUT", path, body);
  }
  delete<T>(path: string): Promise<T> {
    return this.request<T>("DELETE", path);
  }
}
