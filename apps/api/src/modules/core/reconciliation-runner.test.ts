import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createReconciliationRunner } from "./reconciliation-runner.js";
import { MemoryStore } from "./store.js";

describe("background reconciliation failure isolation", () => {
  function setup() {
    const server = Fastify();
    const assertOwned = vi.fn(async () => {});
    const runReconciliation = vi.fn(async (work: (check: typeof assertOwned) => Promise<void>) => {
      await work(assertOwned);
      await assertOwned();
      return true;
    });
    const pickup = vi.fn(async () => 0);
    const refunds = vi.fn(async () => ({ recovered: 1, failed: 0 }));
    const expiredPickupRefunds = vi.fn(async () => 0);
    const cancellationRefunds = vi.fn(async () => 0);
    const notifications = vi.fn(async () => 1);
    const runner = createReconciliationRunner({
      app: server, store: new MemoryStore(false), maintenanceMode: false, persistenceMode: "memory",
      scheduler: { runReconciliation, reconcile: async () => {} },
      orders: { cancelPending: vi.fn() },
      payments: { expirePendingOrders: async () => ({ expired: 0, failed: 0 }), reconcileRefunds: refunds },
      communityOperations: { reconcilePickupDeadlines: pickup, reconcileExpiredPickupRefunds: expiredPickupRefunds, reconcileCancellationRefunds: cancellationRefunds },
      notifications: { drainPending: notifications },
    });
    return { app: server, runner, assertOwned, pickup, refunds, expiredPickupRefunds, cancellationRefunds, notifications };
  }

  it("keeps refunds and notifications running through repeated pickup failures and reports recovery", async () => {
    const fixture = setup();
    try {
      fixture.pickup.mockRejectedValueOnce(new Error("pickup window timeout")).mockRejectedValueOnce(new Error("pickup window timeout"));
      for (let attempt = 0; attempt < 2; attempt++) await fixture.runner.reconcile();
      expect(fixture.refunds).toHaveBeenCalledTimes(2);
      expect(fixture.notifications).toHaveBeenCalledTimes(2);
      expect(fixture.runner.getReadinessState()).toMatchObject({ lastCompletedAt: null, lastError: "pickup window timeout" });
      const degraded = await fixture.app.inject("/health/reconciliation");
      expect(degraded.json()).toMatchObject({ status: "degraded", hasError: true });
      expect(degraded.body).not.toContain("pickup window timeout");

      await fixture.runner.reconcile();
      expect(fixture.runner.getReadinessState()).toMatchObject({ lastCompletedAt: expect.any(String), lastError: null });
      expect((await fixture.app.inject("/health/reconciliation")).json()).toMatchObject({ status: "ok", hasError: false });
    } finally { await fixture.app.close(); }
  });

  it("continues cancellation refund follow-up and notification delivery after earlier refund stages fail", async () => {
    const fixture = setup();
    try {
      fixture.refunds.mockRejectedValueOnce(new Error("refund query failed"));
      fixture.expiredPickupRefunds.mockRejectedValueOnce(new Error("expired pickup refund query failed"));
      await fixture.runner.reconcile();
      expect(fixture.cancellationRefunds).toHaveBeenCalledTimes(1);
      expect(fixture.notifications).toHaveBeenCalledTimes(1);
      expect(fixture.runner.getReadinessState().lastError).toBe("refund query failed");
    } finally { await fixture.app.close(); }
  });

  it("stops before later stages if the distributed lease is lost during pickup processing", async () => {
    const fixture = setup();
    try {
      fixture.pickup.mockImplementationOnce(async () => {
        fixture.assertOwned.mockRejectedValue(new Error("lease lost"));
        throw new Error("pickup transaction failed");
      });
      await fixture.runner.reconcile();
      expect(fixture.refunds).not.toHaveBeenCalled();
      expect(fixture.notifications).not.toHaveBeenCalled();
      expect(fixture.runner.getReadinessState().lastError).toBe("lease lost");
    } finally { await fixture.app.close(); }
  });
});
