import type { FastifyRequest } from "fastify";
import type { CommerceStore } from "../modules/core/store.js";

export function maskPhone(value: string): string {
  return /^1[3-9]\d{9}$/.test(value)
    ? `${value.slice(0, 3)}****${value.slice(-4)}`
    : "[REDACTED]";
}

export function summarizePartialRefundStatuses(refunds: readonly { status: string }[]) {
  const financeRefundStatuses = refunds.map((refund) => refund.status);
  return {
    financeRefundStatuses,
    financeRefundStatus:
      financeRefundStatuses.length === 0
        ? null
        : financeRefundStatuses.find((status) => status !== "SUCCEEDED") ??
          "SUCCEEDED",
  };
}

export type AuditFn = (
  request: FastifyRequest,
  actorId: string,
  action: string,
  resourceType: string,
  resourceId: string,
  beforeData: unknown,
  afterData: unknown,
) => Promise<void>;

export type AuditInTransactionFn = (
  transactionStore: CommerceStore,
  request: FastifyRequest,
  actorId: string,
  action: string,
  resourceType: string,
  resourceId: string,
  beforeData: unknown,
  afterData: unknown,
) => Promise<void>;

export type RejectExternalEvidenceFn = (
  request: FastifyRequest,
  actorId: string,
  resourceType: string,
  resourceId: string,
  payload: unknown,
) => Promise<void>;
