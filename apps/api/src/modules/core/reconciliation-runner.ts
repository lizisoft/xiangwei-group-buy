import type { FastifyInstance } from "fastify";
import type { CampaignScheduler } from "../../modules/campaigns/campaign-scheduler.js";
import type { CommerceStore } from "./store.js";
import { operationalErrorDiagnostics, operationalErrorText } from "./operational-error.js";
import type { CommunityOperationsService } from "../../modules/fulfillment/community-operations-service.js";
import type { NotificationService } from "../../modules/notifications/notification-service.js";
import type { OrderService } from "../../modules/orders/order-service.js";
import type { PaymentService } from "../../modules/payments/payment-service.js";

export interface ReconciliationRunnerDependencies {
  app: FastifyInstance;
  store: CommerceStore;
  scheduler: Pick<CampaignScheduler, "reconcile" | "runReconciliation">;
  orders: Pick<OrderService, "cancelPending">;
  payments: Pick<PaymentService, "expirePendingOrders" | "reconcileRefunds">;
  communityOperations: Pick<CommunityOperationsService, "reconcilePickupDeadlines" | "reconcileExpiredPickupRefunds" | "reconcileCancellationRefunds">;
  notifications: Pick<NotificationService, "drainPending">;
  maintenanceMode: boolean;
  persistenceMode: string;
}

export interface ReconciliationRunner {
  reconcile: () => Promise<void>;
  getReadinessState: () => {
    running: boolean;
    lastCompletedAt: string | null;
    lastError: string | null;
  };
  start: () => Promise<void>;
  stop: () => void;
}

export function createReconciliationRunner(
  dependencies: ReconciliationRunnerDependencies,
): ReconciliationRunner {
  const {
    app,
    store,
    scheduler,
    orders,
    payments,
    communityOperations,
    notifications,
    maintenanceMode,
    persistenceMode,
  } = dependencies;
  let reconciliationRunning = false;
  let lastReconciliationAt: string | null = null;
  let lastReconciliationError: string | null = null;
  let lastAuthenticationCleanupAt = 0;

  const reconcile = async () => {
    if (maintenanceMode) return;
    if (reconciliationRunning) return;
    reconciliationRunning = true;
    try {
      let stepFailure: string | null = null;
      const acquired = await scheduler.runReconciliation(async (assertOwned) => {
        const runStep = async (step: string, work: () => Promise<unknown>) => {
          // Losing ownership stops the cycle, even after a recoverable step error.
          await assertOwned();
          try {
            await work();
          } catch (error) {
            stepFailure ??= operationalErrorText(error);
            app.log.error({ step, error: operationalErrorDiagnostics(error) }, "background reconciliation step failed");
          }
        };
        await assertOwned();
        if (Date.now() - lastAuthenticationCleanupAt >= 60_000) {
          const now = await store.databaseNow();
          const expired = await store.readSnapshot((snapshot) => snapshot.listExpiredAuthenticationData(now, 200));
          if (expired.sessions.length || expired.passwordChangeTokens.length) {
            await store.transaction((transactionStore) => transactionStore.deleteExpiredAuthenticationData(
              now,
              expired.sessions,
              expired.passwordChangeTokens,
            ));
          }
          lastAuthenticationCleanupAt = Date.now();
        }
        await assertOwned();
        await scheduler.reconcile(await store.listCampaignsByStatus(["OPEN"]));
        await assertOwned();
        const expiredPayments = await payments.expirePendingOrders((orderId, userId) => orders.cancelPending(orderId, userId));
        if (expiredPayments.failed > 0)
          app.log.warn(expiredPayments, "pending order expiry kept orders open while payment provider status was unresolved");
        await runStep("pickup-deadlines", () => communityOperations.reconcilePickupDeadlines());
        await runStep("refunds", async () => {
          const refunds = await payments.reconcileRefunds();
          if (refunds.failed > 0)
            app.log.error(refunds, "refund reconciliation completed with recoverable failures");
        });
        await runStep("expired-pickup-refunds", () => communityOperations.reconcileExpiredPickupRefunds());
        await runStep("cancellation-refunds", () => communityOperations.reconcileCancellationRefunds());
        await runStep("notifications", () => notifications.drainPending());
      });
      if (acquired) {
        if (!stepFailure) lastReconciliationAt = new Date().toISOString();
        lastReconciliationError = stepFailure;
      }
    } catch (error) {
      lastReconciliationError = operationalErrorText(error);
      app.log.error(
        { error: operationalErrorDiagnostics(error) },
        "background reconciliation failed",
      );
    } finally {
      reconciliationRunning = false;
    }
  };
  app.get("/health/reconciliation", async () => ({
    mode: maintenanceMode ? "maintenance" : persistenceMode,
    status:
      maintenanceMode ? "maintenance" :
      lastReconciliationError ||
      !lastReconciliationAt ||
      Date.now() - Date.parse(lastReconciliationAt) > 150_000 ||
      store.getAggregatePayloadStatus?.().tier === "critical"
        ? "degraded"
        : "ok",
    running: reconciliationRunning,
    lastCompletedAt: lastReconciliationAt,
    hasError: Boolean(lastReconciliationError),
    aggregatePayload: store.getAggregatePayloadStatus?.() ?? null,
  }));

  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    reconcile,
    getReadinessState: () => ({
      running: reconciliationRunning,
      lastCompletedAt: lastReconciliationAt,
      lastError: lastReconciliationError,
    }),
    start: async () => {
      if (maintenanceMode) return;
      await reconcile();
      timer = setInterval(() => {
        void reconcile();
      }, 30_000);
      timer.unref();
    },
    stop: () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
