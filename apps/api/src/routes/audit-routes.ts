import type { FastifyInstance } from "fastify";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import { maskPhone } from "./route-helpers.js";

const sensitiveAuditKeys = new Set([
  "password",
  "passwordhash",
  "passwordsalt",
  "token",
  "tokenhash",
  "authorization",
  "initialcredential",
  "temporarypassword",
  "credential",
  "wechatopenid",
  "openid",
  "contactphone",
  "phone",
  "clientpayload",
  "providercontext",
  "payload",
]);

export function redactAuditData(value: unknown, key?: string): unknown {
  const normalized = key?.toLowerCase();
  if (
    normalized &&
    (sensitiveAuditKeys.has(normalized) ||
      normalized.includes("password") ||
      normalized.includes("token") ||
      normalized.includes("credential") ||
      normalized.includes("openid") ||
      normalized.endsWith("phone") ||
      normalized.includes("payload"))
  )
    return "[REDACTED]";
  if (typeof value === "string")
    return /^1[3-9]\d{9}$/.test(value) ? maskPhone(value) : value;
  if (Array.isArray(value)) return value.map((entry) => redactAuditData(entry));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([entryKey, entry]) => [
      entryKey,
      redactAuditData(entry, entryKey),
    ]),
  );
}

export function registerAuditRoutes(app: FastifyInstance, store: CommerceStore): void {
  app.get("/api/v1/admin/audit-logs", async (request) => {
    requireActor(request, ["SUPER_ADMIN"]);
    return {
      data: (await store.listAuditLogs(500)).map((entry) => ({
        ...entry,
        beforeData: redactAuditData(entry.beforeData),
        afterData: redactAuditData(entry.afterData),
      })),
    };
  });
}
