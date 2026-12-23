import { qualityEligibility, verifiedDeliveryAt } from "./quality-eligibility.js";
import { createHash, randomUUID } from "node:crypto";
import { BusinessError } from "@hometown/domain";
import type {
  CommunityQualityCase,
  CommunityQualityReason,
  FulfillmentAllocation,
  FulfillmentException,
} from "../core/types.js";
import type { CommunityQualityStore } from "./community-operations-store.js";
import { completeCampaignIfSettled } from "./campaign-completion.js";
export type CommunityQualityCaseInput = {
  clientRequestId: string;
  items: Array<{
    catalogSkuId: string;
    quantity: number;
    reason: CommunityQualityReason;
    description: string;
  }>;
};
/** Quality claims must never alter the original delivery or actual pickup counts. */
export class CommunityQualityService {
  public constructor(private readonly store: CommunityQualityStore) {}
  private payloadHash(input: CommunityQualityCaseInput): string {
    const items = [...input.items]
      .sort((left, right) =>
        left.catalogSkuId.localeCompare(right.catalogSkuId),
      )
      .map((item) => ({
        catalogSkuId: item.catalogSkuId,
        quantity: item.quantity,
        reason: item.reason,
        description: item.description,
      }));
    return createHash("sha256").update(JSON.stringify({ items })).digest("hex");
  }
  public async submit(
    orderId: string,
    userId: string,
    input: CommunityQualityCaseInput,
    requestId: string,
  ): Promise<CommunityQualityCase> {
    return this.store.transaction(async (store) => {
      const order = await store.getOrderForUpdate(orderId);
      if (!order || order.userId !== userId)
        throw new BusinessError("RESOURCE_NOT_FOUND", "订单不存在", 404);
      const payloadHash = this.payloadHash(input);
      const duplicate =
        await store.getCommunityQualityCaseByOrderRequestForUpdate(
          order.id,
          input.clientRequestId,
        );
      if (duplicate) {
        if (duplicate.payloadHash !== payloadHash)
          throw new BusinessError(
            "IDEMPOTENCY_CONFLICT",
            "相同品质售后请求号的内容不能变更",
            409,
          );
        return duplicate;
      }
      const existing = await store.listCommunityQualityCasesByOrderForUpdate(
        order.id,
      );
      const now = await store.databaseNow();
      const eligibility = qualityEligibility(
        order, order.homeDelivery ? [] : await store.listCommunityPickupReceiptsByOrder(order.id),
        existing, Date.parse(now),
      );
      if (!["READY_FOR_PICKUP", "PICKED_UP", "COMPLETED"].includes(order.status) || !eligibility.deadlineAt)
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "请在实际领取或确认送达后 24 小时内提交品质售后，其他情况请联系平台客服。",
          409,
        );
      const items = [] as CommunityQualityCase["items"];
      const salesLines = [] as Array<{
        before: unknown;
        after: unknown;
      }>;
      for (const requested of input.items) {
        const line = order.items.find(
          (item) => item.orderLineId && item.skuId === requested.catalogSkuId,
        );
        if (!line?.orderLineId)
          throw new BusinessError(
            "VALIDATION_ERROR",
            "品质售后商品必须属于订单",
            400,
            { catalogSkuId: requested.catalogSkuId },
          );
        let remaining = requested.quantity;
        for (const source of eligibility.available.get(requested.catalogSkuId) ?? []) {
          const disputedQuantity = Math.min(source.quantity, remaining);
          if (disputedQuantity <= 0) continue;
          items.push({
            id: randomUUID(),
            communityQualityCaseId: "",
            pickupReceiptId: source.pickupReceiptId,
            ...(eligibility.deliveredAt ? { homeDeliveredAt: eligibility.deliveredAt } : {}),
            orderLineId: line.orderLineId,
            catalogSkuId: line.skuId,
            pickedUpQuantitySnapshot: line.pickedUpQuantity,
            disputedQuantity,
            reason: requested.reason,
            description: requested.description,
          });
          source.quantity -= disputedQuantity;
          remaining -= disputedQuantity;
          if (remaining === 0) break;
        }
        if (remaining > 0)
          throw new BusinessError(
            "VALIDATION_ERROR",
            "申报数量不能超过 24 小时内领取或送达且尚未申报的数量",
            400,
            {
              catalogSkuId: requested.catalogSkuId,
              requestedQuantity: requested.quantity,
              unavailableQuantity: remaining,
            },
          );
        const snapshot = {
          id: line.orderLineId,
          fulfilledQuantity: line.fulfilledQuantity,
          pickedUpQuantity: line.pickedUpQuantity,
          exceptionQuantity: line.exceptionQuantity,
          refundedQuantity: line.refundedQuantity,
          refundedAmountCents: line.refundedAmountCents,
        };
        salesLines.push({ before: snapshot, after: structuredClone(snapshot) });
      }
      const qualityCase: CommunityQualityCase = {
        id: randomUUID(),
        orderId: order.id,
        userId,
        clientRequestId: input.clientRequestId,
        payloadHash,
        status: "REGISTERED",
        registeredAt: now,
        acceptedBy: null,
        acceptedAt: null,
        acceptanceNote: null,
        decisionBy: null,
        decidedAt: null,
        decisionNote: null,
        refundApprovedBy: null,
        refundApprovedAt: null,
        financeExecutedBy: null,
        financeExecutedAt: null,
        refundExceptionId: null,
        items,
      };
      qualityCase.items.forEach((item) => {
        item.communityQualityCaseId = qualityCase.id;
      });
      if (!(await store.saveCommunityQualityCase(qualityCase))) {
        const raced =
          await store.getCommunityQualityCaseByOrderRequestForUpdate(
            order.id,
            input.clientRequestId,
          );
        if (raced && raced.payloadHash === payloadHash) return raced;
        if (raced)
          throw new BusinessError(
            "IDEMPOTENCY_CONFLICT",
            "相同品质售后请求号的内容不能变更",
            409,
          );
        throw new BusinessError(
          "CONCURRENT_MODIFICATION",
          "品质售后提交发生并发冲突，请重试",
          409,
        );
      }
      await store.saveAuditLog({
        id: randomUUID(),
        actorId: userId,
        action: "COMMUNITY_QUALITY_CASE_REGISTERED",
        resourceType: "COMMUNITY_QUALITY_CASE",
        resourceId: qualityCase.id,
        requestId,
        beforeData: null,
        afterData: { qualityCase, salesLines },
        createdAt: now,
      });
      return qualityCase;
    });
  }
  public async accept(
    caseId: string,
    actorId: string,
    note: string,
    requestId: string,
  ): Promise<CommunityQualityCase> {
    return this.store.transaction(async (store) => {
      const value = await store.getCommunityQualityCaseForUpdate(caseId);
      if (!value)
        throw new BusinessError(
          "RESOURCE_NOT_FOUND",
          "社区品质售后不存在",
          404,
        );
      if (
        value.status === "ACCEPTED" ||
        value.status === "REFUNDING" ||
        value.status === "RESOLVED"
      )
        return value;
      if (value.status !== "REGISTERED")
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "当前品质售后不能受理",
          409,
        );
      const now = await store.databaseNow();
      value.status = "ACCEPTED";
      value.acceptedBy = actorId;
      value.acceptedAt = now;
      value.acceptanceNote = note;
      await store.saveCommunityQualityCase(value);
      await store.saveAuditLog({
        id: randomUUID(),
        actorId,
        action: "COMMUNITY_QUALITY_CASE_ACCEPTED",
        resourceType: "COMMUNITY_QUALITY_CASE",
        resourceId: value.id,
        requestId,
        beforeData: null,
        afterData: value,
        createdAt: now,
      });
      return value;
    });
  }
  public async decide(
    caseId: string,
    actorId: string,
    approved: boolean,
    note: string,
    requestId: string,
  ): Promise<CommunityQualityCase> {
    return this.store.transaction(async (store) => {
      const value = await store.getCommunityQualityCaseForUpdate(caseId);
      if (!value)
        throw new BusinessError(
          "RESOURCE_NOT_FOUND",
          "社区品质售后不存在",
          404,
        );
      if (value.status === "REJECTED") {
        if (!approved) return value;
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "已拒绝的品质售后不能改为批准退款",
          409,
        );
      }
      if (["REFUNDING", "RESOLVED"].includes(value.status)) {
        if (approved) return value;
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "已批准退款的品质售后不能改为拒绝",
          409,
        );
      }
      if (value.status !== "ACCEPTED")
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "只有已受理品质售后可以由运营决定",
          409,
        );
      const now = await store.databaseNow();
      value.decisionBy = actorId;
      value.decidedAt = now;
      value.decisionNote = note;
      if (!approved) {
        value.status = "REJECTED";
        await store.saveCommunityQualityCase(value);
        await store.saveAuditLog({
          id: randomUUID(),
          actorId,
          action: "COMMUNITY_QUALITY_CASE_REJECTED",
          resourceType: "COMMUNITY_QUALITY_CASE",
          resourceId: value.id,
          requestId,
          beforeData: null,
          afterData: value,
          createdAt: now,
        });
        const order = await store.getOrderForUpdate(value.orderId);
        if (order) await completeCampaignIfSettled(store, order.campaignId);
        return value;
      }
      const order = await store.getOrderForUpdate(value.orderId);
      if (!order)
        throw new BusinessError("RESOURCE_NOT_FOUND", "订单不存在", 404);
      const exception: FulfillmentException = {
        id: randomUUID(),
        campaignId: order.campaignId,
        orderId: order.id,
        clientRequestId: `quality:${value.id}`,
        deliveryPlanId: order.deliveryPlanId,
        sourceStage: "CUSTOMER_CLAIM",
        // Only an actual pickup posts sales revenue. Delivery confirmation
        // leaves the payment in customer contract liabilities.
        refundAccountingStage: order.homeDelivery ? "PRE_REVENUE" : "POST_REVENUE",
        status: "REFUND_CONFIRMED",
        responsibility: "PLATFORM",
        registeredBy: value.userId,
        confirmedBy: actorId,
        resolutionNote: note,
        registeredAt: now,
        confirmedAt: now,
        items: [],
      };
      const allocations: FulfillmentAllocation[] = [];
      const deliveredAt = verifiedDeliveryAt(order, Date.parse(now));
      for (const item of value.items) {
        const line = order.items.find(
          (candidate) => candidate.orderLineId === item.orderLineId,
        );
        if (!line?.orderLineId || line.skuId !== item.catalogSkuId ||
            (order.homeDelivery
              ? !deliveredAt || item.homeDeliveredAt !== deliveredAt || item.pickupReceiptId !== null ||
                item.disputedQuantity > line.quantity - Math.max(line.exceptionQuantity, line.refundedQuantity)
              : item.disputedQuantity > line.pickedUpQuantity))
          throw new BusinessError(
            "INVENTORY_INCONSISTENT",
            "品质售后销售快照不一致",
            409,
          );
        const exceptionItem = {
          id: randomUUID(),
          exceptionId: exception.id,
          catalogSkuId: item.catalogSkuId,
          expectedQuantity: item.disputedQuantity,
          acceptedQuantity: 0,
          rejectedQuantity: 0,
          shortQuantity:
            item.reason === "PICKUP_SHORTAGE" ? item.disputedQuantity : 0,
          damagedQuantity:
            item.reason === "PICKUP_SHORTAGE" ? 0 : item.disputedQuantity,
          reason: item.reason,
          description: item.description,
          evidenceUrl: null,
        };
        exception.items.push(exceptionItem);
        allocations.push({
          id: randomUUID(),
          exceptionId: exception.id,
          exceptionItemId: exceptionItem.id,
          orderLineId: item.orderLineId,
          orderId: order.id,
          catalogSkuId: item.catalogSkuId,
          fulfilledQuantity: 0,
          exceptionQuantity: item.disputedQuantity,
          refundedQuantity: 0,
          createdAt: now,
          refundedAt: null,
        });
      }
      await store.saveFulfillmentException(exception);
      await store.saveFulfillmentAllocations(allocations);
      value.status = "REFUNDING";
      value.refundExceptionId = exception.id;
      value.refundApprovedBy = actorId;
      value.refundApprovedAt = now;
      await store.saveCommunityQualityCase(value);
      await store.saveAuditLog({
        id: randomUUID(),
        actorId,
        action: "COMMUNITY_QUALITY_CASE_REFUND_APPROVED",
        resourceType: "COMMUNITY_QUALITY_CASE",
        resourceId: value.id,
        requestId,
        beforeData: null,
        afterData: { value, exception, allocations },
        createdAt: now,
      });
      return value;
    });
  }
  public async markFinanceExecuted(
    caseId: string,
    actorId: string,
    requestId: string,
  ): Promise<CommunityQualityCase> {
    return this.store.transaction(async (store) => {
      const value = await store.getCommunityQualityCaseForUpdate(caseId);
      if (!value || !value.refundExceptionId)
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "品质售后尚未获准退款",
          409,
        );
      if (value.status === "RESOLVED") return value;
      const refunds = await store.listPartialRefundsByException(
        value.refundExceptionId,
      );
      if (
        !refunds.length ||
        refunds.some((refund) => refund.status !== "SUCCEEDED")
      )
        return value;
      value.financeExecutedBy = actorId;
      value.financeExecutedAt = await store.databaseNow();
      value.status = "RESOLVED";
      await store.saveCommunityQualityCase(value);
      await store.saveAuditLog({
        id: randomUUID(),
        actorId,
        action: "COMMUNITY_QUALITY_CASE_FINANCE_EXECUTED",
        resourceType: "COMMUNITY_QUALITY_CASE",
        resourceId: value.id,
        requestId,
        beforeData: null,
        afterData: value,
        createdAt: value.financeExecutedAt,
      });
      const order = await store.getOrderForUpdate(value.orderId);
      if (order) await completeCampaignIfSettled(store, order.campaignId);
      return value;
    });
  }
}
