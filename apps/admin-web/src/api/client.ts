import { solveLoginChallenge, type LoginChallenge } from "../login-proof.ts";
import { AdminApiError, parseRetryAfterSeconds, type Envelope, type ErrorEnvelope } from "./errors.ts";
import type { StaffRole } from "./types.ts";

const TOKEN = "community-admin-token",
  ROLES = "community-admin-roles",
  USER_ID = "community-admin-user-id",
  USERNAME = "community-admin-username";
const ALLOWED_STAFF_ROLES = new Set<StaffRole>([
  "SUPER_ADMIN",
  "OPERATOR",
  "CUSTOMER_SERVICE",
  "FINANCE",
  "PICKUP_MANAGER",
]);
export function isValidStaffRoles(value: unknown): value is StaffRole[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (role) =>
        typeof role === "string" &&
        ALLOWED_STAFF_ROLES.has(role as StaffRole),
    )
  );
}
export const requiresLogin =
  import.meta.env.PROD || import.meta.env.VITE_AUTH_MODE === "bearer";
export function hasValidAdminSession(
  requireBearer: boolean,
  token: string | null,
  roles: readonly string[],
  userId: string | null,
  username: string | null,
): boolean {
  if (!requireBearer) return true;
  return Boolean(token && roles.length > 0 && userId?.trim() && username?.trim());
}
export interface BrowserIdentity { csrfToken: string; roles: string[]; userId: string; username: string }
let identity: BrowserIdentity | null = null;
let reauthenticationHandler: (() => Promise<void>) | null = null;
let reauthentication: Promise<void> | null = null;
export function setReauthenticationHandler(handler: (() => Promise<void>) | null): void { reauthenticationHandler = handler; }
async function confirmSensitiveAction(): Promise<void> {
  if (!reauthenticationHandler) throw new AdminApiError("此操作需要再次验证登录密码", { code: "REAUTH_REQUIRED", statusCode: 403 });
  if (!reauthentication) reauthentication = reauthenticationHandler().finally(() => { reauthentication = null; });
  await reauthentication;
}
export const auth = {
  // This is an in-memory CSRF value, never a credential accepted as Bearer.
  token: () => identity?.csrfToken ?? null,
  userId: () => identity?.userId ?? null,
  username: () => identity?.username ?? null,
  roles: (): string[] => identity?.roles ?? [],
  save: (csrfToken: string, roles: string[], userId?: string, username?: string) => {
    identity = isValidStaffRoles(roles) && csrfToken && userId
      ? { csrfToken, roles, userId, username: username ?? identity?.username ?? "" } : null;
    auth.removeLegacy();
  },
  removeLegacy: () => {
    if (typeof localStorage === "undefined") return;
    for (const key of [TOKEN, ROLES, USER_ID, USERNAME]) localStorage.removeItem(key);
  },
  clear: () => { identity = null; auth.removeLegacy(); },
};
function headers(json = true): Record<string, string> {
  const value: Record<string, string> = {};
  if (json) value["content-type"] = "application/json";
  if (requiresLogin) {
    const token = auth.token();
    if (token) value["x-csrf-token"] = token;
  } else {
    value["x-demo-user-id"] = "demo-super-admin";
    value["x-demo-role"] = "SUPER_ADMIN";
  }
  return value;
}
export async function request<T>(path: string, init: RequestInit = {}, includeEnvelope = false, mayReauthenticate = true): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: { ...headers(init.body !== undefined), ...(init.headers ?? {}) },
    });
  } catch (error) {
    throw new AdminApiError(
      "暂时无法连接后台服务，请稍后重试；持续失败请联系超级管理员",
      { code: "NETWORK_UNAVAILABLE", details: error },
    );
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ErrorEnvelope;
    const publicAuthEndpoint =
      path === "/api/v1/auth/admin/login" ||
      path === "/api/v1/auth/admin/complete-password-change" ||
      path === "/api/v1/auth/admin/reauthenticate" ||
      path === "/api/v1/admin/me/change-password";
    if (body.code === "REAUTH_REQUIRED" && mayReauthenticate) {
      const userId = auth.userId();
      await confirmSensitiveAction();
      if (!userId || userId !== auth.userId()) throw new AdminApiError("登录身份已变化，请重新操作", { code: "AUTH_REQUIRED", statusCode: 401 });
      return request<T>(path, init, includeEnvelope, false);
    }
    if (response.status === 401 && (!publicAuthEndpoint || body.code === "AUTH_REQUIRED")) {
      auth.clear();
      window.dispatchEvent(new Event("admin-auth-expired"));
    }
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers.get("retry-after"))
        : undefined;
    const error = new AdminApiError(body.message ?? "后台请求未完成", {
      ...(body.code ? { code: body.code } : {}),
      ...(body.requestId ? { requestId: body.requestId } : {}),
      ...(body.details !== undefined ? { details: body.details } : {}),
      statusCode: response.status,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });
    throw error;
  }
  if (response.status === 204) return undefined as T;
  const body = (await response.json()) as Envelope<T>;
  return includeEnvelope ? body as T : body.data;
}
export async function requestBlob(path: string, mayReauthenticate = true): Promise<{ blob: Blob; rowCount: number }> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", headers: headers(false) });
  } catch (error) {
    throw new AdminApiError("暂时无法连接后台服务，请稍后重试；持续失败请联系超级管理员", {
      code: "NETWORK_UNAVAILABLE",
      details: error,
    });
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ErrorEnvelope;
    if (body.code === "REAUTH_REQUIRED" && mayReauthenticate) {
      const userId = auth.userId(); await confirmSensitiveAction();
      if (!userId || userId !== auth.userId()) throw new AdminApiError("登录身份已变化，请重新操作", { code: "AUTH_REQUIRED", statusCode: 401 });
      return requestBlob(path, false);
    }
    if (response.status === 401) {
      auth.clear();
      window.dispatchEvent(new Event("admin-auth-expired"));
    }
    throw new AdminApiError(body.message ?? "后台请求未完成", {
      ...(body.code ? { code: body.code } : {}),
      ...(body.requestId ? { requestId: body.requestId } : {}),
      ...(body.details !== undefined ? { details: body.details } : {}),
      statusCode: response.status,
    });
  }
  const rowCountHeader = response.headers.get("x-exported-row-count");
  const rowCount = rowCountHeader === null ? Number.NaN : Number(rowCountHeader);
  if (!Number.isSafeInteger(rowCount) || rowCount < 0)
    throw new AdminApiError("导出结果缺少有效的记录数，请重试", { code: "INVALID_RESPONSE" });
  return { blob: await response.blob(), rowCount };
}
export const post = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
export const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "PATCH", body: JSON.stringify(body) });

export interface QueuePage<T> { data: T[]; pagination: {total: number; page: number; pageSize: number} }
export interface QueueQuery {page: number; pageSize: number; status?: string; sourceStage?: string}
export const queuePage = <T,>(path: string, query: QueueQuery) => request<QueuePage<T>>(`${path}?${new URLSearchParams({page: String(query.page), pageSize: String(query.pageSize), ...(query.status ? {status: query.status} : {}), ...(query.sourceStage ? {sourceStage: query.sourceStage} : {})})}`, {}, true);

export async function proof(purpose: "login" | "reauth" | "password", username = "") {
  return solveLoginChallenge(await post<LoginChallenge>("/api/v1/auth/admin/challenge", { purpose, username }));
}
