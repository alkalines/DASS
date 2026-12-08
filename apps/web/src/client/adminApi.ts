// Administrator API client for the proxied /admin/api/* endpoints.
// Authentication stays in the Rust backend (HTTP Basic); this client
// only makes same-origin requests and surfaces backend error strings
// unmodified. Writes send exactly `x-dass-admin: 1` and
// `Content-Type: application/json`, matching the embedded panel.

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AdminUser {
  username: string;
  display_name: string | null;
}

export interface AdminConnection {
  session_id: string;
  room_id: string;
  role: string;
  source_ip: string | null;
  connected_at_unix_seconds: number;
  ingress_bytes_per_second: number;
  egress_bytes_per_second: number;
}

export interface AdminUserStatus {
  username: string;
  online: boolean;
  connections: AdminConnection[];
  rooms: string[];
  publishing: string[];
  watching: string[];
}

export interface AdminRoom {
  room_id: string;
  members: number;
  publishers: string[];
  viewers: string[];
  others: string[];
  streams: string[];
}

export interface AdminStreamViewer {
  session_id: string;
  username: string;
}

export interface AdminStream {
  publisher_id: string;
  username: string;
  room_id: string;
  started_at_unix_seconds: number;
  viewers: AdminStreamViewer[];
  viewer_count: number;
  pending_view_requests: number;
  connection_state: string;
  ingress_bytes_per_second: number;
  egress_bytes_per_second: number;
}

export interface AdminStatus {
  users: AdminUserStatus[];
  rooms: AdminRoom[];
  streams: AdminStream[];
  watch_available: boolean;
  metrics: Record<string, unknown> & { events?: Array<{ at_unix_seconds: number; severity: string; code: string }> };
}

export interface AdminLogEntry {
  source: string;
  at_unix_ms?: number;
  received_at_unix_ms?: number;
  client_id?: string;
  connection?: number;
  level: string;
  event: string;
  details?: unknown;
  [key: string]: unknown;
}

export interface AdminLogs {
  entries: AdminLogEntry[];
  capacity: number;
}

export interface AdminSettings {
  restart_required: boolean;
  saved: Record<string, string>;
  active: Record<string, string>;
  read_only: string[];
}

export interface AdminAdministrator {
  username: string;
  must_change_password: boolean;
}

export interface AdministratorsResponse {
  current_username: string;
  must_change_password: boolean;
  administrators: AdminAdministrator[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function createAdminFetch(
  username: string,
  password: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): FetchLike {
  const credential = btoa(String.fromCharCode(...new TextEncoder().encode(`${username}:${password}`)));
  return createAuthorizedAdminFetch(() => `Basic ${credential}`, signal, fetchImpl);
}

export function createAuthorizedAdminFetch(
  authorization: () => string | Promise<string>,
  signal: AbortSignal,
  fetchImpl: FetchLike = fetch,
): FetchLike {
  return (path, init) => {
    signal.throwIfAborted();
    if (!path.startsWith("/admin/api/") || !new URL(path, "http://localhost").pathname.startsWith("/admin/api/")) {
      throw new Error("Administrator credentials are only sent to the DASS admin API.");
    }
    return Promise.resolve(authorization()).then((value) => {
      signal.throwIfAborted();
      const headers = new Headers(init?.headers);
      headers.set("authorization", value);
      return fetchImpl(path, { ...init, headers, signal, credentials: "omit", redirect: "error" });
    });
  };
}

export async function adminApi<T>(path: string, options: { method?: string; body?: unknown; fetchImpl?: FetchLike } = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (method !== "GET") {
    headers["x-dass-admin"] = "1";
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body ?? {});
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`/admin/api/${path}`, {
    method,
    headers,
    body,
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new AdminApiError(response.status, text || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function listUsers(fetchImpl?: FetchLike): Promise<AdminUser[]> {
  return adminApi<AdminUser[]>("users", { fetchImpl });
}

export function saveUser(username: string, edit: { password?: string | null; display_name?: string | null }, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`users/${encodeURIComponent(username)}`, { method: "PUT", body: edit, fetchImpl });
}

export function removeUser(username: string, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`users/${encodeURIComponent(username)}`, { method: "DELETE", fetchImpl });
}

export function getStatus(fetchImpl?: FetchLike): Promise<AdminStatus> {
  return adminApi<AdminStatus>("status", { fetchImpl });
}

export function getLogs(fetchImpl?: FetchLike): Promise<AdminLogs> {
  return adminApi<AdminLogs>("logs", { fetchImpl });
}

export function getVersion(fetchImpl?: FetchLike): Promise<{ version: string }> {
  return adminApi<{ version: string }>("version", { fetchImpl });
}

export function getSettings(fetchImpl?: FetchLike): Promise<AdminSettings> {
  return adminApi<AdminSettings>("settings", { fetchImpl });
}

export function saveSettings(settings: Record<string, string>, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>("settings", { method: "PUT", body: settings, fetchImpl });
}

export function getAdministrators(fetchImpl?: FetchLike): Promise<AdministratorsResponse> {
  return adminApi<AdministratorsResponse>("administrators", { fetchImpl });
}

export function saveAdministrator(username: string, password: string, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`administrators/${encodeURIComponent(username)}`, { method: "PUT", body: { password }, fetchImpl });
}

export function removeAdministrator(username: string, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`administrators/${encodeURIComponent(username)}`, { method: "DELETE", fetchImpl });
}

export function disconnectAllSessions(fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>("disconnect", { method: "POST", body: {}, fetchImpl });
}

export function disconnectSession(sessionId: string, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`sessions/${encodeURIComponent(sessionId)}/disconnect`, { method: "POST", body: {}, fetchImpl });
}

export function stopStream(publisherId: string, fetchImpl?: FetchLike): Promise<void> {
  return adminApi<void>(`streams/${encodeURIComponent(publisherId)}/stop`, { method: "POST", body: {}, fetchImpl });
}

// Form-validation helpers (backend remains the policy authority; its
// error strings are always surfaced unmodified by the pages).

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function validateAdminPassword(password: string): string | undefined {
  const bytes = utf8ByteLength(password);
  if (bytes < 12 || bytes > 512) return "Password must contain 12–512 UTF-8 bytes.";
  return undefined;
}

export function validatePasswordConfirmation(password: string, confirmation: string): string | undefined {
  return password === confirmation ? undefined : "Passwords do not match.";
}

export function errorMessage(error: unknown): string {
  if (error instanceof AdminApiError) return error.message;
  if (error instanceof Error) return error.message;
  return "Request failed. Try again.";
}
