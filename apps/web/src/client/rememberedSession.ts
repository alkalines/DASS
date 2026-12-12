import { AdminApiError } from "./adminApi";

export interface RememberedAccount {
  username: string;
  is_admin: boolean;
  token: string;
}

async function requestSession(method: string, signal?: AbortSignal, body?: { username: string; password: string }) {
  const response = await fetch("/web/api/session", {
    method,
    headers: { "x-dass-web": "1", ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body),
    credentials: "same-origin",
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    if (response.status === 401) {
      throw new AdminApiError(401, method === "POST" ? "Incorrect DASS username or password." : "Your remembered sign-in is no longer valid.");
    }
    throw new AdminApiError(response.status, "DASS could not restore or save your sign-in.");
  }
  return response;
}

export async function rememberAccount(username: string, password: string, signal: AbortSignal): Promise<RememberedAccount> {
  const response = await requestSession("POST", signal, { username, password });
  return response.json();
}

export async function restoreAccount(signal: AbortSignal): Promise<RememberedAccount | undefined> {
  const response = await requestSession("PUT", signal);
  // 204: no remembered-session cookie — the ordinary signed-out page load.
  if (response.status === 204) return undefined;
  return response.json();
}

export async function forgetAccount(): Promise<void> {
  await requestSession("DELETE");
}
