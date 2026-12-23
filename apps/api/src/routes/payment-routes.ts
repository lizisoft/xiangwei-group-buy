import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { identifierSchema } from "@hometown/api-contracts";
import { requireActor } from "../modules/auth/auth.js";
import type { PaymentProvider } from "../modules/payments/payment-provider.js";
import type { PaymentService } from "../modules/payments/payment-service.js";

const emptyConsumerCommand = z.strictObject({}).optional();

export interface PaymentRouteDependencies {
  payments: PaymentService;
  provider: PaymentProvider;
}

export function registerPaymentRoutes(
  app: FastifyInstance,
  dependencies: PaymentRouteDependencies,
): void {
  const { payments, provider } = dependencies;
  app.post("/api/v1/orders/:id/pay", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    emptyConsumerCommand.parse(request.body);
    return {
      data: await payments.initiate(
        identifierSchema.parse((request.params as { id: string }).id),
        actor.userId,
      ),
    };
  });
  app.post("/api/v1/order-checkouts/:id/pay", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    emptyConsumerCommand.parse(request.body);
    return {
      data: await payments.initiateBatch(
        identifierSchema.parse((request.params as { id: string }).id),
        actor.userId,
      ),
    };
  });
  app.post("/api/v1/order-checkouts/:id/pay/mock-confirm", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    await payments.confirmMockBatch(
      identifierSchema.parse((request.params as { id: string }).id),
      actor.userId,
    );
    return { data: { status: "SUCCEEDED" } };
  });
  app.post("/api/v1/orders/:id/pay/mock-confirm", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    await payments.confirmMock(
      identifierSchema.parse((request.params as { id: string }).id),
      actor.userId,
    );
    return { data: { status: "SUCCEEDED" } };
  });
  app.post("/api/v1/payments/wechat/notify", async (request, reply) => {
    await payments.handleNotification(
      provider.parseNotification(
        request.rawBody,
        request.headers as Record<string, string | undefined>,
      ),
    );
    return reply.send({ code: "SUCCESS", message: "成功" });
  });
  app.post("/api/v1/payments/wechat/refund-notify", async (request, reply) => {
    await payments.handleRefundNotification(
      provider.parseRefundNotification(
        request.rawBody,
        request.headers as Record<string, string | undefined>,
      ),
    );
    return reply.send({ code: "SUCCESS", message: "成功" });
  });
}
