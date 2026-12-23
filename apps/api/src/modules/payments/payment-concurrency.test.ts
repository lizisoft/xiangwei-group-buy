import { describe, expect, it, vi } from "vitest";
import { moneyCents } from "@hometown/domain";
import { MemoryStore } from "../core/store.js";
import { LedgerService } from "../finance/ledger-service.js";
import { OrderService } from "../orders/order-service.js";
import { CampaignService } from "../campaigns/campaign-service.js";
import { PaymentService } from "./payment-service.js";
import type { PaymentProvider } from "./payment-provider.js";

const provider: PaymentProvider = {
  name: "mock",
  initiate: async () => ({
    providerPaymentId: null,
    clientPayload: { mock: "true" },
    providerContext: {},
  }),
  parseNotification: () => {
    throw new Error("unused");
  },
  refund: async () => ({
    providerRefundId: "provider-refund",
    status: "PROCESSING",
  }),
  queryRefund: async () => ({
    providerRefundId: "provider-refund",
    status: "SUCCEEDED",
  }),
  parseRefundNotification: () => {
    throw new Error("unused");
  },
};
async function fixture() {
  const store = new MemoryStore(false);
  const now = new Date().toISOString();
  await store.saveUser({
    id: "customer",
    wechatOpenId: "openid",
    status: "ACTIVE",
    createdAt: now,
  });
  await store.saveOrder({
    id: "order",
    orderNo: "ORDER-1",
    userId: "customer",
    campaignId: "campaign",
    serviceAreaId: "area",
    pickupPointId: "point",
    deliveryPlanId: "plan",
    status: "PENDING_PAYMENT",
    totalCents: moneyCents(1200),
    items: [],
    createdAt: now,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    paidAt: null,
    pickedUpAt: null,
  });
  await store.savePayment({
    id: "payment",
    orderId: "order",
    provider: "mock",
    providerPaymentId: null,
    status: "CREATED",
    amountCents: moneyCents(1200),
    clientPayload: { mock: "true" },
    providerContext: {},
    initiationLeaseUntil: null,
    initiationClaimToken: null,
    createdAt: now,
    succeededAt: null,
  });
  return store;
}

describe("payment and refund concurrency", () => {
  it("requires provider verification before staff retry and reuses the held refund number", async () => {
    const store = await fixture();
    const order = await store.getOrder("order");
    const payment = await store.getPaymentByOrder("order");
    await store.saveOrder({ ...order!, status: "REFUNDING" });
    await store.savePayment({ ...payment!, status: "REFUNDING" });
    await store.saveOrderRefund({ id: "held", orderId: "order", paymentId: "payment", providerRefundNo: "STABLE-REFUND", providerRefundId: null, status: "MANUAL_HOLD", amountCents: moneyCents(1200), createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null, recoveryAttempts: 5 });
    const queryRefund = vi.fn(async () => ({ kind: "NOT_FOUND" as const }));
    const refund = vi.fn(async (input: { providerRefundNo: string }) => ({ providerRefundId: null, status: "PROCESSING" as const, input }));
    const service = new PaymentService(store, { ...provider, queryRefund, refund }, new LedgerService());
    await expect(service.retryManualRefund("FULL", "held", "finance", "request-retry")).rejects.toThrow();
    expect(refund).not.toHaveBeenCalled();
    await service.checkManualRefund("FULL", "held", "finance", "request-check");
    expect(queryRefund).toHaveBeenCalledWith({ providerRefundNo: "STABLE-REFUND" });
    expect(await store.getOrderRefund("held")).toMatchObject({
      manualProviderStatus: "NOT_FOUND",
      manualHoldReason: expect.stringContaining("恢复"),
    });
    await service.retryManualRefund("FULL", "held", "finance", "request-retry");
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund.mock.calls[0]?.[0].providerRefundNo).toBe("STABLE-REFUND");
    await service.checkManualRefund("FULL", "held", "finance", "request-check-again");
    await expect(service.retryManualRefund("FULL", "held", "finance", "request-retry-again")).rejects.toThrow();
    expect(refund).toHaveBeenCalledTimes(1);
    expect(await store.listAuditLogs(10)).toEqual(expect.arrayContaining([expect.objectContaining({ action: "FINANCE_REFUND_MANUAL_CHECKED" }), expect.objectContaining({ action: "FINANCE_REFUND_MANUAL_RETRY" })]));
    await store.savePartialRefund({ id: "held-abnormal", exceptionId: "exception", orderId: "order", paymentId: "payment", providerRefundNo: "ABNORMAL-REFUND", providerRefundId: null, status: "MANUAL_HOLD", amountCents: moneyCents(100), createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null, recoveryAttempts: 5 });
    const abnormalProvider: PaymentProvider = { ...provider, queryRefund: async () => ({ providerRefundId: "wx-refund", status: "ABNORMAL" }) , refund };
    const abnormalService = new PaymentService(store, abnormalProvider, new LedgerService());
    await abnormalService.checkManualRefund("PARTIAL", "held-abnormal", "finance", "request-abnormal");
    expect((await store.getPartialRefund("held-abnormal"))).toMatchObject({ status: "MANUAL_HOLD", manualProviderStatus: "ABNORMAL" });
    await expect(abnormalService.retryManualRefund("PARTIAL", "held-abnormal", "finance", "request-abnormal-retry")).rejects.toThrow();
    expect(refund).toHaveBeenCalledTimes(1);
  });
  it("does not describe a provider-confirmed FAILED refund as system-recoverable", async () => {
    const store = await fixture();
    await store.saveOrder({ ...(await store.getOrder("order"))!, status: "REFUNDING" });
    await store.savePayment({ ...(await store.getPaymentByOrder("order"))!, status: "REFUNDING" });
    await store.saveOrderRefund({ id: "failed-held", orderId: "order", paymentId: "payment", providerRefundNo: "FAILED-REFUND", providerRefundId: null, status: "MANUAL_HOLD", amountCents: moneyCents(1200), createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null, recoveryAttempts: 5 });
    const refund = vi.fn(provider.refund);
    const service = new PaymentService(store, { ...provider, queryRefund: async () => ({ providerRefundId: null, status: "FAILED" as const }), refund }, new LedgerService());

    await service.checkManualRefund("FULL", "failed-held", "finance", "check-failed-refund");

    expect(await store.getOrderRefund("failed-held")).toMatchObject({
      status: "MANUAL_HOLD",
      manualProviderStatus: "FAILED",
      manualHoldReason: expect.stringContaining("系统不提供重提"),
    });
    await expect(service.retryManualRefund("FULL", "failed-held", "finance", "retry-failed-refund")).rejects.toThrow();
    expect(refund).not.toHaveBeenCalled();
  });
  it("keeps an exhausted manual retry PROCESSING in the finance tracking state without resetting the budget", async () => {
    const store = await fixture();
    await store.saveOrder({ ...(await store.getOrder("order"))!, status: "REFUNDING" });
    await store.savePayment({ ...(await store.getPaymentByOrder("order"))!, status: "REFUNDING" });
    const initial = { id: "manual-processing", orderId: "order", paymentId: "payment", providerRefundNo: "STABLE-PROCESSING", providerRefundId: null, status: "MANUAL_HOLD" as const, amountCents: moneyCents(1200), createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null, recoveryAttempts: 5, manualRetryAttempts: 0, manualProviderStatus: "NOT_FOUND" as const, manualHoldReason: "机构确认退款单不存在，可按原退款单号确认后恢复" };
    await store.saveOrderRefund(initial);
    const submit = vi.fn(async () => ({ providerRefundId: "provider-processing", status: "PROCESSING" as const }));
    const query = vi.fn(async () => ({ providerRefundId: "provider-processing", status: "PROCESSING" as const }));
    const service = new PaymentService(store, { ...provider, refund: submit, queryRefund: query }, new LedgerService());

    await service.retryManualRefund("FULL", initial.id, "finance", "manual-processing-retry");
    expect(await store.getOrderRefund(initial.id)).toMatchObject({
      status: "MANUAL_HOLD",
      manualProviderStatus: "PROCESSING",
      manualHoldReason: expect.stringContaining("PROCESSING"),
      manualRetryAttempts: 1,
      recoveryAttempts: 6,
      providerRefundNo: initial.providerRefundNo,
    });
    await service.reconcileRefunds();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    expect(await store.getOrderRefund(initial.id)).toMatchObject({ status: "MANUAL_HOLD", manualProviderStatus: "PROCESSING", recoveryAttempts: 6 });
  });
  it("keeps a manual PROCESSING query held and out of automatic provider work after budget exhaustion", async () => {
    const store = await fixture();
    await store.saveOrder({ ...(await store.getOrder("order"))!, status: "REFUNDING" });
    await store.savePayment({ ...(await store.getPaymentByOrder("order"))!, status: "REFUNDING" });
    await store.saveOrderRefund({ id: "manual-check-processing", orderId: "order", paymentId: "payment", providerRefundNo: "STABLE-CHECK-PROCESSING", providerRefundId: null, status: "MANUAL_HOLD", amountCents: moneyCents(1200), createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null, recoveryAttempts: 5, manualRetryAttempts: 0, nextAttemptAt: null });
    const query = vi.fn(async () => ({ providerRefundId: "provider-processing", status: "PROCESSING" as const }));
    const submit = vi.fn(async () => ({ providerRefundId: null, status: "PROCESSING" as const }));
    const service = new PaymentService(store, { ...provider, queryRefund: query, refund: submit }, new LedgerService());

    await service.checkManualRefund("FULL", "manual-check-processing", "finance", "manual-check-processing");

    expect(await store.getOrderRefund("manual-check-processing")).toMatchObject({
      status: "MANUAL_HOLD",
      manualProviderStatus: "PROCESSING",
      manualHoldReason: expect.stringContaining("PROCESSING"),
      recoveryAttempts: 5,
      manualRetryAttempts: 0,
      nextAttemptAt: null,
    });
    expect((await store.listPendingOrderRefunds(100)).some((value) => value.id === "manual-check-processing")).toBe(false);
    await service.reconcileRefunds();
    expect(query).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    expect(await store.getOrderRefund("manual-check-processing")).toMatchObject({ status: "MANUAL_HOLD", manualProviderStatus: "PROCESSING", recoveryAttempts: 5 });
  });
  it("allows only payment or cancellation to win and deduplicates callbacks", async () => {
    const store = await fixture();
    const service = new PaymentService(store, provider, new LedgerService());
    const notification = {
      eventId: "payment-event",
      type: "TRANSACTION.SUCCESS",
      orderNo: "ORDER-1",
      providerPaymentId: "wechat-payment",
      amountCents: 1200,
      bodyHash: "hash",
    };
    const [paid, cancelled] = await Promise.allSettled([
      service.handleNotification(notification),
      store.cancelPendingOrder("order"),
    ]);
    expect([paid.status, cancelled.status]).toContain("fulfilled");
    const order = await store.getOrder("order");
    expect(["PAID_WAITING_CLOSE", "REFUNDING"]).toContain(order?.status);
    if (order?.status === "REFUNDING") expect(await store.listOrderRefunds(10)).toHaveLength(1);
    {
      await expect(
        service.handleNotification(notification),
      ).resolves.toBeUndefined();
      expect(
        (await store.listLedgerTransactions("order")).filter(
          (v) => v.eventType === "PAYMENT_SUCCEEDED",
        ),
      ).toHaveLength(1);
    }
  });
  it.each(["cancel", "expire"])("persists a recoverable late-payment refund after %s without restoring inventory", async (mode) => {
    const store = await fixture();
    const orders = new OrderService(store, new CampaignService(store, { schedule: async () => {} }));
    if (mode === "expire") {
      await store.saveOrder({ ...(await store.getOrder("order"))!, expiresAt: new Date(0).toISOString() });
      expect(await orders.expirePendingOrders()).toBe(1);
    } else await orders.cancelPending("order", "customer");
    expect((await store.getPaymentByOrder("order"))?.status).toBe("FAILED");
    const release = vi.spyOn(store, "releaseCampaignInventory");
    const reserve = vi.spyOn(store, "reserveCampaignInventory");
    const submit = vi.fn(provider.refund);
    const localProvider = { ...provider, refund: submit };
    const service = new PaymentService(store, localProvider, new LedgerService());
    const callback = { eventId: "late-pay", type: "TRANSACTION.SUCCESS", orderNo: "ORDER-1", providerPaymentId: "wechat-payment", amountCents: 1200, bodyHash: "late-hash" };
    await expect(service.handleNotification({ ...callback, amountCents: 1199 })).rejects.toThrow("金额不一致");
    await service.handleNotification(callback);
    await service.handleNotification(callback);
    await service.handleNotification({ ...callback, eventId: "late-pay-again" });
    expect((await store.getOrder("order"))?.status).toBe("REFUNDING");
    expect((await store.getPaymentByOrder("order"))?.status).toBe("REFUNDING");
    expect(await store.listOrderRefunds(10)).toEqual([expect.objectContaining({ status: "CREATED", providerRefundNo: "RFORDER-1", amountCents: 1200 })]);
    expect(submit).not.toHaveBeenCalled();
    // A fresh service recovers the committed obligation after a process restart.
    await new PaymentService(store, localProvider, new LedgerService()).reconcileRefunds();
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await store.getOrder("order"))?.status).toBe("REFUNDED");
    await service.handleNotification({ ...callback, eventId: "late-after-refund" });
    await expect(service.handleNotification({ ...callback, eventId: "wrong-provider-id", providerPaymentId: "other-payment" })).rejects.toThrow("支付机构交易号不一致");
    expect(await store.listOrderRefunds(10)).toHaveLength(1);
    expect((await store.getOrder("order"))?.status).toBe("REFUNDED");
    expect((await store.listLedgerTransactions("order")).map((entry) => entry.eventType).sort()).toEqual(["PAYMENT_SUCCEEDED", "REFUND_SUCCEEDED"]);
    expect(release).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });
  it("applies a repeated refund callback once", async () => {
    const store = await fixture();
    const service = new PaymentService(store, provider, new LedgerService());
    await service.handleNotification({
      eventId: "pay",
      type: "TRANSACTION.SUCCESS",
      orderNo: "ORDER-1",
      providerPaymentId: "wechat-payment",
      amountCents: 1200,
      bodyHash: "pay-hash",
    });
    await service.requestFullRefund("order");
    const refund = (await store.listOrderRefunds(10))[0]!;
    const callback = {
      eventId: "refund-event",
      type: "REFUND.SUCCESS",
      providerRefundNo: refund.providerRefundNo,
      providerRefundId: "wechat-refund",
      status: "SUCCEEDED" as const,
      bodyHash: "refund-hash",
    };
    await service.handleRefundNotification(callback);
    await service.handleRefundNotification(callback);
    expect((await store.getOrder("order"))?.status).toBe("REFUNDED");
    expect(
      (await store.listLedgerTransactions("order")).filter(
        (v) => v.eventType === "REFUND_SUCCEEDED",
      ),
    ).toHaveLength(1);
  });
  it("recovers a response-lost refund exactly once by querying the stable provider number", async () => {
    const store = await fixture();
    let submits = 0;
    const ambiguousProvider: PaymentProvider = {
      ...provider,
      refund: async () => { submits += 1; throw new Error("response lost after provider accepted"); },
      queryRefund: async () => ({ providerRefundId: "provider-refund", status: "SUCCEEDED" }),
    };
    const service = new PaymentService(store, ambiguousProvider, new LedgerService());
    await service.handleNotification({ eventId: "pay-recovery", type: "TRANSACTION.SUCCESS", orderNo: "ORDER-1", providerPaymentId: "wechat-payment", amountCents: 1200, bodyHash: "pay-recovery-hash" });
    await expect(service.requestFullRefund("order")).rejects.toThrow("response lost");
    const pending = (await store.listOrderRefunds(10))[0]!;
    expect(pending).toMatchObject({ status: "SUBMISSION_UNKNOWN", submissionAttempts: 1 });
    await store.saveOrderRefund({ ...pending, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    expect(submits).toBe(1);
    expect((await store.getOrder("order"))?.status).toBe("REFUNDED");
  });
  it("holds a signed success with mismatched original payment facts until a matching query arrives", async () => {
    const store = await fixture();
    const originalPayment = { outTradeNo: "ORDER-1", transactionId: "wx-original", totalCents: 1200, refundCents: 1200 };
    const queryRefund = vi.fn<PaymentProvider["queryRefund"]>()
      .mockResolvedValueOnce({ providerRefundId: "provider-refund", status: "SUCCEEDED", originalPayment: { ...originalPayment, totalCents: 1201 } })
      .mockResolvedValueOnce({ providerRefundId: "provider-refund", status: "SUCCEEDED", originalPayment });
    const service = new PaymentService(store, { ...provider, queryRefund }, new LedgerService());
    await service.handleNotification({ eventId: "refund-query-original", type: "TRANSACTION.SUCCESS", orderNo: "ORDER-1", providerPaymentId: "wx-original", amountCents: 1200, bodyHash: "refund-query-original" });
    await service.requestFullRefund("order");
    let refund = (await store.listOrderRefunds(10))[0]!;
    await store.saveOrderRefund({ ...refund, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    refund = (await store.listOrderRefunds(10))[0]!;
    expect(refund.status).toBe("SUBMISSION_UNKNOWN");
    expect((await store.getOrder("order"))?.status).toBe("REFUNDING");
    expect((await store.listLedgerTransactions("order")).some(row => row.eventType === "REFUND_SUCCEEDED")).toBe(false);
    await store.saveOrderRefund({ ...refund, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    expect((await store.getOrder("order"))?.status).toBe("REFUNDED");
  });
  it("records not-found and query-timeout recovery facts without changing the stable full refund number", async () => {
    const store = await fixture();
    let submissions = 0;
    let acceptRetry = false;
    const recoveryProvider: PaymentProvider = {
      ...provider,
      refund: async () => {
        submissions += 1;
        if (!acceptRetry) throw new Error("request did not reach provider");
        return { providerRefundId: "provider-refund", status: "SUCCEEDED" };
      },
      queryRefund: async () => ({ kind: "NOT_FOUND" }),
    };
    const service = new PaymentService(store, recoveryProvider, new LedgerService());
    await service.handleNotification({ eventId: "pay-not-found", type: "TRANSACTION.SUCCESS", orderNo: "ORDER-1", providerPaymentId: "wechat-payment", amountCents: 1200, bodyHash: "pay-not-found-hash" });
    await expect(service.requestFullRefund("order")).rejects.toThrow("did not reach");
    const unknown = (await store.listOrderRefunds(10))[0]!;
    await store.saveOrderRefund({ ...unknown, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    const retryable = (await store.listOrderRefunds(10))[0]!;
    expect(retryable).toMatchObject({
      status: "RETRYABLE_FAILURE",
      providerRefundNo: unknown.providerRefundNo,
      lastError: "provider refund not found",
    });
    acceptRetry = true;
    await store.saveOrderRefund({ ...retryable, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    expect(submissions).toBe(2);
    expect((await store.listOrderRefunds(10))[0]).toMatchObject({
      status: "SUCCEEDED",
      providerRefundNo: unknown.providerRefundNo,
    });
    const afterRetry = (await store.listOrderRefunds(10))[0]!;
    await store.saveOrderRefund({ ...afterRetry, status: "SUBMISSION_UNKNOWN", queryAttempts: 4, recoveryAttempts: 4, nextAttemptAt: new Date(0).toISOString() });
    const timeoutProvider: PaymentProvider = { ...recoveryProvider, queryRefund: async () => { throw new Error("provider timeout"); } };
    await new PaymentService(store, timeoutProvider, new LedgerService()).reconcileRefunds();
    expect((await store.listOrderRefunds(10))[0]).toMatchObject({ status: "MANUAL_HOLD", lastError: "provider timeout" });
  });
  it("uses the same ambiguity recovery contract for partial refunds and accepts a late callback once", async () => {
    const store = await fixture();
    let submissions = 0;
    let acceptRetry = false;
    const ambiguousProvider: PaymentProvider = {
      ...provider,
      refund: async () => {
        submissions += 1;
        if (!acceptRetry) throw new Error("response lost");
        return { providerRefundId: "partial-provider-refund", status: "SUCCEEDED" };
      },
      queryRefund: async () => ({ kind: "NOT_FOUND" }),
    };
    const service = new PaymentService(store, ambiguousProvider, new LedgerService());
    await store.savePartialRefund({
      id: "partial", exceptionId: "exception", orderId: "order", paymentId: "payment",
      providerRefundNo: "PARTIAL-1", providerRefundId: null, status: "CREATED",
      amountCents: moneyCents(100), createdAt: new Date().toISOString(),
      submissionLeaseUntil: null, submissionClaimToken: null,
      submissionAttempts: 0, queryAttempts: 0, nextAttemptAt: new Date(0).toISOString(),
      lastError: null, manualHoldReason: null,
    });
    await expect(service.reconcileRefunds()).resolves.toMatchObject({ failed: 1 });
    const unknown = (await store.listPartialRefunds(10))[0]!;
    expect(unknown).toMatchObject({ status: "SUBMISSION_UNKNOWN", submissionAttempts: 1 });
    await store.savePartialRefund({ ...unknown, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    const retryable = (await store.listPartialRefunds(10))[0]!;
    expect(retryable).toMatchObject({ status: "RETRYABLE_FAILURE", providerRefundNo: "PARTIAL-1" });
    acceptRetry = true;
    await store.savePartialRefund({ ...retryable, nextAttemptAt: new Date(0).toISOString() });
    await service.reconcileRefunds();
    expect(submissions).toBe(2);
    expect((await store.listPartialRefunds(10))[0]).toMatchObject({ status: "SUCCEEDED" });
    await store.savePartialRefund({ ...(await store.listPartialRefunds(10))[0]!, status: "MANUAL_HOLD" });
    await service.handleRefundNotification({ eventId: "late-partial", type: "REFUND.SUCCESS", providerRefundNo: "PARTIAL-1", providerRefundId: "partial-provider-refund", status: "SUCCEEDED", bodyHash: "late-partial-hash" });
    expect((await store.listPartialRefunds(10))[0]).toMatchObject({ status: "SUCCEEDED" });
  });
  it("does not let a stale refund query overwrite a successful callback for full or partial refunds", async () => {
    const store = await fixture();
    let resolveFull: ((value: { providerRefundId: string | null; status: "PROCESSING" }) => void) | undefined;
    let resolvePartial: ((value: { providerRefundId: string | null; status: "PROCESSING" }) => void) | undefined;
    let fullStarted!: () => void;
    let partialStarted!: () => void;
    const fullStartedPromise = new Promise<void>((resolve) => { fullStarted = resolve; });
    const partialStartedPromise = new Promise<void>((resolve) => { partialStarted = resolve; });
    const racingProvider: PaymentProvider = {
      ...provider,
      refund: async () => { throw new Error("response lost"); },
      queryRefund: async ({ providerRefundNo }) => {
        if (providerRefundNo === "PARTIAL-RACE") {
          partialStarted();
          return new Promise((resolve) => { resolvePartial = resolve; });
        }
        fullStarted();
        return new Promise((resolve) => { resolveFull = resolve; });
      },
    };
    const service = new PaymentService(store, racingProvider, new LedgerService());
    await service.handleNotification({ eventId: "pay-race", type: "TRANSACTION.SUCCESS", orderNo: "ORDER-1", providerPaymentId: "wechat-payment", amountCents: 1200, bodyHash: "pay-race-hash" });
    await expect(service.requestFullRefund("order")).rejects.toThrow("response lost");
    const full = (await store.listOrderRefunds(10))[0]!;
    await store.saveOrderRefund({ ...full, nextAttemptAt: new Date(0).toISOString() });
    const fullReconcile = service.reconcileRefunds();
    await fullStartedPromise;
    await service.handleRefundNotification({ eventId: "full-race-callback", type: "REFUND.SUCCESS", providerRefundNo: full.providerRefundNo, providerRefundId: "full-provider", status: "SUCCEEDED", bodyHash: "full-race-hash" });
    resolveFull!({ providerRefundId: "full-provider", status: "PROCESSING" });
    await fullReconcile;
    expect((await store.listOrderRefunds(10))[0]).toMatchObject({ status: "SUCCEEDED" });

    await store.savePartialRefund({
      id: "partial-race", exceptionId: "exception-race", orderId: "order", paymentId: "payment",
      providerRefundNo: "PARTIAL-RACE", providerRefundId: null, status: "SUBMISSION_UNKNOWN",
      amountCents: moneyCents(100), createdAt: new Date().toISOString(), submissionLeaseUntil: null,
      submissionClaimToken: null, nextAttemptAt: new Date(0).toISOString(), recoveryVersion: 0,
    });
    const partialReconcile = service.reconcileRefunds();
    await partialStartedPromise;
    await service.handleRefundNotification({ eventId: "partial-race-callback", type: "REFUND.SUCCESS", providerRefundNo: "PARTIAL-RACE", providerRefundId: "partial-provider", status: "SUCCEEDED", bodyHash: "partial-race-hash" });
    resolvePartial!({ providerRefundId: "partial-provider", status: "PROCESSING" });
    await partialReconcile;
    expect((await store.listPartialRefunds(10))[0]).toMatchObject({ status: "SUCCEEDED" });
  });
  it("holds provider-declared refund failures for manual handling and continues later obligations", async () => {
    const store = await fixture();
    let calls = 0;
    const providerWithFailureBudget: PaymentProvider = {
      ...provider,
      refund: async ({ providerRefundNo }) => {
        calls += 1;
        return providerRefundNo === "SECOND-REFUND"
          ? { providerRefundId: "second", status: "SUCCEEDED" }
          : { providerRefundId: null, status: "FAILED" };
      },
    };
    const service = new PaymentService(store, providerWithFailureBudget, new LedgerService());
    await store.saveOrderRefund({
      id: "first", orderId: "order", paymentId: "payment", providerRefundNo: "FIRST-REFUND",
      providerRefundId: null, status: "CREATED", amountCents: moneyCents(1200),
      createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null,
      nextAttemptAt: new Date(0).toISOString(), recoveryAttempts: 0,
    });
    await store.saveOrder({ ...(await store.getOrder("order"))!, id: "order-2", orderNo: "ORDER-2" });
    await store.savePayment({ ...(await store.getPaymentByOrder("order"))!, id: "payment-2", orderId: "order-2" });
    await store.saveOrderRefund({
      id: "second", orderId: "order-2", paymentId: "payment-2", providerRefundNo: "SECOND-REFUND",
      providerRefundId: null, status: "CREATED", amountCents: moneyCents(1200),
      createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null,
      nextAttemptAt: new Date(0).toISOString(), recoveryAttempts: 0,
    });
    await service.reconcileRefunds();
    expect((await store.getOrderRefundByProviderNo("SECOND-REFUND"))?.status).toBe("SUCCEEDED");
    expect((await store.getOrderRefundByProviderNo("FIRST-REFUND"))).toMatchObject({ status: "MANUAL_HOLD", submissionAttempts: 1, recoveryAttempts: 1, manualProviderStatus: "FAILED" });
    await store.savePartialRefund({
      id: "partial-budget", exceptionId: "exception-budget", orderId: "order", paymentId: "payment",
      providerRefundNo: "PARTIAL-BUDGET", providerRefundId: null, status: "CREATED",
      amountCents: moneyCents(100), createdAt: new Date().toISOString(), submissionLeaseUntil: null,
      submissionClaimToken: null, nextAttemptAt: new Date(0).toISOString(), recoveryAttempts: 0,
    });
    await service.reconcileRefunds();
    expect((await store.getPartialRefund("partial-budget"))).toMatchObject({ status: "MANUAL_HOLD", submissionAttempts: 1, recoveryAttempts: 1, manualProviderStatus: "FAILED" });
    await service.reconcileRefunds();
    await service.reconcileRefunds();
    expect(calls).toBe(3);
  });
  it("stops at the fifth total provider call when submit or query returns PROCESSING", async () => {
    const store = await fixture();
    let submissions = 0;
    let queries = 0;
    const processingProvider: PaymentProvider = {
      ...provider,
      refund: async () => {
        submissions += 1;
        return { providerRefundId: "processing", status: "PROCESSING" };
      },
      queryRefund: async () => {
        queries += 1;
        return { providerRefundId: "processing", status: "PROCESSING" };
      },
    };
    const service = new PaymentService(store, processingProvider, new LedgerService());
    await store.saveOrderRefund({
      id: "full-boundary", orderId: "order", paymentId: "payment", providerRefundNo: "FULL-BOUNDARY",
      providerRefundId: null, status: "RETRYABLE_FAILURE", amountCents: moneyCents(1200),
      createdAt: new Date().toISOString(), submissionLeaseUntil: null, submissionClaimToken: null,
      submissionAttempts: 2, queryAttempts: 2, recoveryAttempts: 4, nextAttemptAt: new Date(0).toISOString(),
    });
    await service.reconcileRefunds();
    expect((await store.getOrderRefundByProviderNo("FULL-BOUNDARY"))).toMatchObject({ status: "MANUAL_HOLD", recoveryAttempts: 5, manualProviderStatus: "PROCESSING", manualHoldReason: expect.stringContaining("PROCESSING") });
    await service.reconcileRefunds();
    expect({ submissions, queries }).toEqual({ submissions: 1, queries: 0 });

    await store.saveOrder({ ...(await store.getOrder("order"))!, id: "order-boundary-2", orderNo: "ORDER-BOUNDARY-2" });
    await store.savePayment({ ...(await store.getPaymentByOrder("order"))!, id: "payment-boundary-2", orderId: "order-boundary-2" });
    await store.saveOrderRefund({
      id: "full-query-boundary", orderId: "order-boundary-2", paymentId: "payment-boundary-2",
      providerRefundNo: "FULL-QUERY-BOUNDARY", providerRefundId: null, status: "PROCESSING",
      amountCents: moneyCents(1200), createdAt: new Date().toISOString(), submissionLeaseUntil: null,
      submissionClaimToken: null, submissionAttempts: 2, queryAttempts: 2, recoveryAttempts: 4,
      nextAttemptAt: new Date(0).toISOString(),
    });
    await service.reconcileRefunds();
    expect((await store.getOrderRefundByProviderNo("FULL-QUERY-BOUNDARY"))).toMatchObject({ status: "MANUAL_HOLD", recoveryAttempts: 5, manualProviderStatus: "PROCESSING", manualHoldReason: expect.stringContaining("PROCESSING") });

    await store.savePartialRefund({
      id: "partial-boundary", exceptionId: "exception-boundary", orderId: "order", paymentId: "payment",
      providerRefundNo: "PARTIAL-BOUNDARY", providerRefundId: null, status: "PROCESSING",
      amountCents: moneyCents(100), createdAt: new Date().toISOString(), submissionLeaseUntil: null,
      submissionClaimToken: null, submissionAttempts: 2, queryAttempts: 2, recoveryAttempts: 4,
      nextAttemptAt: new Date(0).toISOString(),
    });
    await service.reconcileRefunds();
    expect((await store.getPartialRefund("partial-boundary"))).toMatchObject({ status: "MANUAL_HOLD", recoveryAttempts: 5, manualProviderStatus: "PROCESSING", manualHoldReason: expect.stringContaining("PROCESSING") });
    await service.reconcileRefunds();
    expect({ submissions, queries }).toEqual({ submissions: 1, queries: 2 });
    await store.savePartialRefund({
      id: "partial-submit-boundary", exceptionId: "exception-submit-boundary", orderId: "order", paymentId: "payment",
      providerRefundNo: "PARTIAL-SUBMIT-BOUNDARY", providerRefundId: null, status: "RETRYABLE_FAILURE",
      amountCents: moneyCents(100), createdAt: new Date().toISOString(), submissionLeaseUntil: null,
      submissionClaimToken: null, submissionAttempts: 2, queryAttempts: 2, recoveryAttempts: 4,
      nextAttemptAt: new Date(0).toISOString(),
    });
    await service.reconcileRefunds();
    expect((await store.getPartialRefund("partial-submit-boundary"))).toMatchObject({ status: "MANUAL_HOLD", recoveryAttempts: 5, manualProviderStatus: "PROCESSING", manualHoldReason: expect.stringContaining("PROCESSING") });
    await service.reconcileRefunds();
    expect({ submissions, queries }).toEqual({ submissions: 2, queries: 2 });
    await service.handleRefundNotification({ eventId: "late-boundary", type: "REFUND.SUCCESS", providerRefundNo: "PARTIAL-BOUNDARY", providerRefundId: "late", status: "SUCCEEDED", bodyHash: "late-boundary-hash" });
    expect((await store.getPartialRefund("partial-boundary"))).toMatchObject({ status: "SUCCEEDED" });
  });
  it("compensates a historical REFUNDING paid order once and does not duplicate an existing obligation", async () => {
    const store = await fixture();
    let submits = 0;
    const countingProvider: PaymentProvider = {
      ...provider,
      refund: async () => {
        submits += 1;
        return { providerRefundId: "provider-refund", status: "PROCESSING" };
      },
    };
    const service = new PaymentService(store, countingProvider, new LedgerService());
    await service.handleNotification({
      eventId: "pay-orphan",
      type: "TRANSACTION.SUCCESS",
      orderNo: "ORDER-1",
      providerPaymentId: "wechat-payment",
      amountCents: 1200,
      bodyHash: "pay-orphan-hash",
    });
    const paid = await store.getOrder("order");
    await store.saveOrderStatus({ ...paid!, status: "REFUNDING" });
    expect(await store.listOrderRefunds(10)).toHaveLength(0);

    await service.reconcileRefunds();
    const compensated = await store.listOrderRefunds(10);
    expect(compensated).toHaveLength(1);
    expect(compensated[0]).toMatchObject({
      orderId: "order",
      providerRefundNo: "RFORDER-1",
    });
    expect(submits).toBe(1);

    await service.reconcileRefunds();
    expect(await store.listOrderRefunds(10)).toHaveLength(1);
    expect(submits).toBe(1);
  });
});
