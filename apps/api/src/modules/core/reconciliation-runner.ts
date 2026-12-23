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
  scheduler: CampaignScheduler;
  orders: OrderService;
  payments: PaymentService;
  communityOperations: CommunityOperationsService;
  notifications: NotificationService;
  maintenanceMode: boolean;
  catalogAdminOnly: boolean;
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
    catalogAdminOnly,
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
      const acquired = await scheduler.runReconciliation(async (assertOwned) => {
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
        if (catalogAdminOnly) return;
        await scheduler.reconcile(await store.listCampaignsByStatus(["OPEN"]));
        await assertOwned();
        const expiredPayments = await payments.expirePendingOrders((orderId, userId) => orders.cancelPending(orderId, userId));
        if (expiredPayments.failed > 0)
          app.log.warn(expiredPayments, "pending order expiry kept orders open while payment provider status was unresolved");
        await assertOwned();
        await communityOperations.reconcilePickupDeadlines();
        await assertOwned();
        const refunds = await payments.reconcileRefunds();
        if (refunds.failed > 0)
          app.log.error(refunds, "refund reconciliation completed with recoverable failures");
        await assertOwned();
        await communityOperations.reconcileExpiredPickupRefunds();
        await assertOwned();
        await communityOperations.reconcileCancellationRefunds();
        await assertOwned();
        await notifications.drainPending();
      });
      if (acquired) {
        lastReconciliationAt = new Date().toISOString();
        lastReconciliationError = null;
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
