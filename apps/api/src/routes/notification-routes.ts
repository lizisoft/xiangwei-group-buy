import { z } from "zod";
import { operationsPageSchema } from "./operations-pagination.js";
import type { OrderNotificationType } from "../modules/core/types.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { identifierSchema, notificationManualCompletionSchema, notificationPreferenceSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { NotificationService } from "../modules/notifications/notification-service.js";
import type { SubscriptionMessageProvider } from "../modules/notifications/wechat-subscription-provider.js";

const emptyConsumerCommand = z.strictObject({}).optional();

export interface NotificationRouteDependencies {
  store: CommerceStore;
  notifications: NotificationService;
  subscription: SubscriptionMessageProvider;
}

export function registerNotificationRoutes(
  app: FastifyInstance,
  dependencies: NotificationRouteDependencies,
): void {
  const { store, notifications, subscription } = dependencies;
  app.get("/api/v1/notifications", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    return { data: await store.listOrderNotificationsByUser(actor.userId) };
  });
  app.post("/api/v1/notifications/:id/read", async (request, reply) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    emptyConsumerCommand.parse(request.body);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const value = await store.getOrderNotification(id);
    if (!value || value.userId !== actor.userId)
      throw new BusinessError("RESOURCE_NOT_FOUND", "消息不存在", 404);
    await store.markOrderNotificationRead(id, new Date().toISOString());
    return reply.status(204).send();
  });
  app.post("/api/v1/notifications/preferences", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    const requested = notificationPreferenceSchema.parse(request.body);
    const templateIds: Partial<Record<OrderNotificationType, string>> = {};
    const types = requested.types.filter((type) => {
      const expected = subscription.templateIdFor?.(type);
      if (!subscription.templateIdFor) return true;
      if (!expected || requested.templateIds?.[type] !== expected)
        throw new BusinessError('VALIDATION_ERROR', '订阅模板与当前服务不一致，请更新小程序后重新订阅', 409);
      templateIds[type] = expected;
      return true;
    });
    const value = { userId: actor.userId, types, templateIds, updatedAt: new Date().toISOString() };
    await store.saveNotificationPreference(value);
    return { data: value };
  });
  app.get("/api/v1/notifications/preferences", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    const value = await store.getNotificationPreference(actor.userId);
    const types = value?.types.filter((type) => !subscription.templateIdFor ||
      !!subscription.templateIdFor(type) && value.templateIds?.[type] === subscription.templateIdFor(type)) ?? [];
    return { data: { userId: actor.userId, types, templateIds: value?.templateIds ?? {}, updatedAt: value?.updatedAt ?? null } };
  });
  app.get("/api/v1/admin/notifications/manual", async (request) => {
    requireActor(request, ["CUSTOMER_SERVICE", "SUPER_ADMIN"]);
    const page = await store.listOperationsQueue("notifications", operationsPageSchema.parse(request.query));
    const orders = await Promise.all([...new Set(page.items.map(value => value.orderId))].map(id => store.getOrder(id)));
    const orderById = new Map(orders.filter(value => value !== null).map(order => [order.id, order]));
    return {
      pagination: {total: page.total, page: page.page, pageSize: page.pageSize},
      data: page.items.map((value) => ({
        id: value.id,
        orderId: value.orderId,
        orderNo: orderById.get(value.orderId)?.orderNo ?? null,
        userDisplay: `用户 ${value.userId.slice(0, 3)}***`,
        type: value.type,
        title: value.title,
        status: value.status,
        createdAt: value.createdAt,
        deliveryAttempts: value.deliveryAttempts,
        lastDeliveryError: value.lastDeliveryError,
        lastActivityAt:
          value.manualCompletedAt ??
          value.deliveredAt ??
          value.providerResultRecordedAt ??
          value.providerSubmissionStartedAt ??
          value.nextAttemptAt ??
          value.createdAt,
        manualCompletedAt: value.manualCompletedAt,
        manualCompletedBy: value.manualCompletedBy ?? null,
        manualCompletionNote: value.manualCompletionNote ?? null,
        manualCompletionChannel: value.manualCompletionChannel ?? null,
        manualCompletionExternalReference:
          value.manualCompletionExternalReference ?? null,
        manualCompletionResult: value.manualCompletionResult ?? null,
        providerSubmissionStartedAt: value.providerSubmissionStartedAt,
        providerResultRecordedAt: value.providerResultRecordedAt,
        submissionUnknownReason: value.submissionUnknownReason,
      })),
    };
  });
  app.post("/api/v1/admin/notifications/:id/retry", async (request) => {
    requireActor(request, ["CUSTOMER_SERVICE", "SUPER_ADMIN"]);
    return {
      data: await notifications.retryPending(
        identifierSchema.parse((request.params as { id: string }).id),
      ),
    };
  });
  app.post(
    "/api/v1/admin/notifications/:id/manual-complete",
    async (request, reply) => {
      const actor = requireActor(request, [
        "CUSTOMER_SERVICE",
        "SUPER_ADMIN",
      ]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const completion = notificationManualCompletionSchema.parse(request.body);
      const value = await store.transaction(async (transactionStore) => {
        const before = await transactionStore.getOrderNotification(id);
        if (!before)
          throw new BusinessError("RESOURCE_NOT_FOUND", "通知不存在", 404);
        const after = await transactionStore.markOrderNotificationManualCompleted(
          id,
          actor.userId,
          completion.note,
          await transactionStore.databaseNow(),
          {
            channel: completion.channel,
            externalReference: completion.externalReference,
            result: completion.result,
          },
        );
        if (!after)
          throw new BusinessError(
            "INVALID_STATE_TRANSITION",
            "当前通知不能标记为人工完成",
            409,
          );
        if (before.status !== "MANUAL_COMPLETED")
          await transactionStore.saveAuditLog({
            id: randomUUID(),
            actorId: actor.userId,
            action: "ORDER_NOTIFICATION_MANUAL_COMPLETED",
            resourceType: "ORDER_NOTIFICATION",
            resourceId: id,
            requestId: request.id,
            beforeData: before,
            afterData: after,
            createdAt: after.manualCompletedAt!,
          });
        return after;
      });
      return reply.send({ data: value });
    },
  );
}
