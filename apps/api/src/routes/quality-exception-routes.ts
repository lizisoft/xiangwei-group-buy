import { actorCan } from "../modules/auth/access-control.js";
import { exceptionReadModel } from "../modules/fulfillment/exception-readmodel.js";
import { exceptionRefundFacts } from "../modules/finance/refund-readmodel.js";
import { operationsPageSchema } from "./operations-pagination.js";
import type { FastifyInstance } from "fastify";
import { communityQualityAcceptanceSchema, communityQualityCaseSchema, communityQualityDecisionSchema, identifierSchema, partialRefundExecutionSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { CommunityQualityService } from "../modules/fulfillment/community-quality-service.js";
import type { PaymentService } from "../modules/payments/payment-service.js";
import { summarizePartialRefundStatuses, type RejectExternalEvidenceFn } from "./route-helpers.js";

export interface QualityExceptionRouteDependencies {
  store: CommerceStore;
  communityQuality: CommunityQualityService;
  payments: PaymentService;
  rejectExternalEvidence: RejectExternalEvidenceFn;
}

export function registerQualityExceptionRoutes(
  app: FastifyInstance,
  dependencies: QualityExceptionRouteDependencies,
): void {
  const { store, communityQuality, payments, rejectExternalEvidence } = dependencies;
  app.post("/api/v1/orders/:id/quality-cases", async (request, reply) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    await rejectExternalEvidence(
      request,
      actor.userId,
      "ORDER",
      id,
      request.body,
    );
    return reply
      .status(201)
      .send({
        data: await communityQuality.submit(
          id,
          actor.userId,
          communityQualityCaseSchema.parse(request.body),
          request.id,
        ),
      });
  });
  app.get("/api/v1/admin/quality-cases", async (request) => {
    const actor = requireActor(request, [
      "CUSTOMER_SERVICE",
      "OPERATOR",
      "FINANCE",
      "SUPER_ADMIN",
    ]);
    const visibleStatuses = actor.permissions
      ? actor.roles.includes("SUPER_ADMIN") ? undefined : [...new Set([
        ...(actorCan(actor,"service.view") ? ["ACCEPTED","REJECTED"] : []),
        ...(actorCan(actor,"service.intake") ? ["REGISTERED"] : []),
        ...(actorCan(actor,"service.progress") || actorCan(actor,"finance.view") ? ["REFUNDING","RESOLVED"] : []),
      ])]
      : actor.roles.includes("SUPER_ADMIN") ? undefined
        : actor.roles.includes("CUSTOMER_SERVICE") ? ["REGISTERED", "ACCEPTED", "REJECTED"]
          : actor.roles.includes("OPERATOR") ? ["ACCEPTED", "REFUNDING", "REJECTED", "RESOLVED"] : ["REFUNDING", "RESOLVED"];
    const page = await store.listOperationsQueue("quality", {
      ...operationsPageSchema.parse(request.query),
      ...(visibleStatuses ? {allowedStatuses: visibleStatuses} : {}),
    });
    const casesWithRefunds = page.items.filter(value => value.refundExceptionId);
    const [orders, refunds, exceptions] = await Promise.all([
      Promise.all([...new Set(page.items.map(value => value.orderId))].map(id => store.getOrder(id))),
      Promise.all(casesWithRefunds.map(value => store.listPartialRefundsByException(value.refundExceptionId!))),
      Promise.all(page.items.map(value => value.refundExceptionId ? store.getFulfillmentException(value.refundExceptionId) : Promise.resolve(null))),
    ]);
    const orderById = new Map(orders.filter(value => value !== null).map(order => [order.id, order]));
    const partialRefundsByException = new Map(casesWithRefunds.map((value, index) => [value.refundExceptionId!, refunds[index]!]));
    return {
      pagination: {total: page.total, page: page.page, pageSize: page.pageSize},
      data: await Promise.all(page.items.map(async (value, index) => {
          const order = orderById.get(value.orderId);
          const orderItemById = new Map(
            order?.items
              .filter((item): item is typeof item & { orderLineId: string } =>
                Boolean(item.orderLineId),
              )
              .map((item) => [item.orderLineId, item]) ?? [],
          );
          const exception = exceptions[index];
          return {
            id: value.id,
            orderId: value.orderId,
            orderNo: order?.orderNo ?? null,
            status: value.status,
            homeDeliveredAt: value.items[0]?.homeDeliveredAt ?? null,
            registeredAt: value.registeredAt,
            acceptedBy: value.acceptedBy,
            acceptedAt: value.acceptedAt,
            acceptanceNote: value.acceptanceNote,
            decisionBy: value.decisionBy,
            decidedAt: value.decidedAt,
            decisionNote: value.decisionNote,
            refundApprovedBy: value.refundApprovedBy,
            refundApprovedAt: value.refundApprovedAt,
            financeExecutedBy: value.financeExecutedBy,
            financeExecutedAt: value.financeExecutedAt,
            refundExceptionId: value.refundExceptionId,
            ...summarizePartialRefundStatuses(
              value.refundExceptionId
                ? partialRefundsByException.get(value.refundExceptionId) ?? []
                : [],
            ),
            ...(exception ? await exceptionRefundFacts(store, exception) : {refundAmountCents: null, financialFactsError: "退款事实缺失，请联系管理员核查，暂不可执行退款", refundAmountKind: null, refundStatus: null}),
            items: value.items.map((item) => ({
              catalogSkuId: item.catalogSkuId,
              name:
                orderItemById.get(item.orderLineId)?.name ?? item.catalogSkuId,
              quantity: item.disputedQuantity,
              reason: item.reason,
              description: item.description,
            })),
          };
        })),
    };
  });
  app.post("/api/v1/admin/quality-cases/:id/accept", async (request) => {
    const actor = requireActor(request, ["CUSTOMER_SERVICE", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    return {
      data: await communityQuality.accept(
        id,
        actor.userId,
        communityQualityAcceptanceSchema.parse(request.body).note,
        request.id,
      ),
    };
  });
  app.post("/api/v1/admin/quality-cases/:id/decision", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const input = communityQualityDecisionSchema.parse(request.body);
    return {
      data: await communityQuality.decide(
        id,
        actor.userId,
        input.approved,
        input.note,
        request.id,
      ),
    };
  });
  app.post("/api/v1/admin/quality-cases/:id/refund", async (request) => {
    const actor = requireActor(request, ["FINANCE", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const value = await store.getCommunityQualityCaseForUpdate(id);
    if (!value?.refundExceptionId || value.status === "REJECTED")
      throw new BusinessError(
        "INVALID_STATE_TRANSITION",
        "品质售后尚未批准退款",
        409,
      );
    if (value.status === "RESOLVED") return { data: value };
    if (value.status !== "REFUNDING")
      throw new BusinessError(
        "INVALID_STATE_TRANSITION",
        "只有运营已批准的品质售后可以由财务执行退款",
        409,
      );
    await payments.executePartialRefund(value.refundExceptionId, {
      actorId: actor.userId,
      requestId: request.id,
      confirmationNote: "品质售后退款",
    });
    const executed = await communityQuality.markFinanceExecuted(
      id,
      actor.userId,
      request.id,
    );
    const financeRefundSummary = summarizePartialRefundStatuses(
      await store.listPartialRefundsByException(value.refundExceptionId),
    );
    return {
      data: { ...executed, ...financeRefundSummary },
    };
  });
  app.get("/api/v1/admin/fulfillment-exceptions", async (request) => {
    requireActor(request, [
      "OPERATOR",
      "FINANCE",
      "CUSTOMER_SERVICE",
      "SUPER_ADMIN",
    ]);
    const page = await store.listOperationsQueue("exceptions", operationsPageSchema.parse(request.query));
    return {
      pagination: {total: page.total, page: page.page, pageSize: page.pageSize},
      data: await Promise.all(page.items.map(async value => ({
        ...await exceptionReadModel(store, value),
        financeRefundFacts: await exceptionRefundFacts(store, value),
      }))),
    };
  });
  app.post(
    "/api/v1/admin/fulfillment-exceptions/:id/refund",
    async (request) => {
      const actor = requireActor(request, ["FINANCE", "SUPER_ADMIN"]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const input = partialRefundExecutionSchema.parse(request.body);
      const exception = await store.getFulfillmentException(id);
      if (exception) {
        const facts = await exceptionReadModel(store, exception);
        if (facts.financialFactsError) throw new BusinessError("FINANCIAL_INCONSISTENT", facts.financialFactsError, 409);
      }
      await payments.executePartialRefund(id, {
        actorId: actor.userId,
        requestId: request.id,
        confirmationNote: input.confirmationNote,
      });
      return { data: await store.getFulfillmentException(id) };
    },
  );
}
