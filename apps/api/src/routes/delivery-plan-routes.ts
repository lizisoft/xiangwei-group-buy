import type { FastifyInstance } from "fastify";
import { bookVehicleSchema, emergencyVehicleCorrectionSchema, identifierSchema } from "@hometown/api-contracts";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { DeliveryPlanService } from "../modules/fulfillment/delivery-plan-service.js";
import type { DeliveryPlan } from "../modules/core/types.js";
import type { AuditInTransactionFn } from "./route-helpers.js";

export interface DeliveryPlanRouteDependencies {
  store: CommerceStore;
  deliveryPlans: DeliveryPlanService;
  auditInTransaction: AuditInTransactionFn;
  publicPlan: (plan: DeliveryPlan) => unknown;
}

export function registerDeliveryPlanRoutes(
  app: FastifyInstance,
  dependencies: DeliveryPlanRouteDependencies,
): void {
  const { store, deliveryPlans, auditInTransaction, publicPlan } = dependencies;
  app.get("/api/v1/admin/delivery-plans", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    return { data: await deliveryPlans.list() };
  });
  app.post("/api/v1/admin/delivery-plans/:id/book-vehicle", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const after = await store.transaction(async (transactionStore) => {
      const before = await transactionStore.getDeliveryPlan(id);
      const value = await deliveryPlans.bookVehicle(
        id,
        bookVehicleSchema.parse(request.body),
        transactionStore,
      );
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "DELIVERY_VEHICLE_BOOKED",
        "DELIVERY_PLAN",
        id,
        before,
        value,
      );
      return value;
    });
    return { data: after };
  });
  app.post(
    "/api/v1/admin/delivery-plans/:id/emergency-correction",
    async (request) => {
      const actor = requireActor(request, ["SUPER_ADMIN"]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const input = emergencyVehicleCorrectionSchema.parse(request.body);
      const after = await store.transaction(async (transactionStore) => {
        const before = await transactionStore.getDeliveryPlan(id);
        const value = await deliveryPlans.correctVehicleAfterDispatch(
          id,
          input,
          transactionStore,
        );
        await auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "DELIVERY_VEHICLE_EMERGENCY_CORRECTED",
          "DELIVERY_PLAN",
          id,
          before,
          { ...value, emergencyReason: input.reason },
        );
        return value;
      });
      return { data: after };
    },
  );
  app.get("/api/v1/pickup/delivery-plans", async (request) => {
    const actor = requireActor(request, ["PICKUP_MANAGER"]);
    const values = [];
    for (const plan of await store.listDeliveryPlans())
      if (
        plan.status === "ARRIVED" &&
        (await store.hasActivePickupPointAssignment(
          actor.userId,
          plan.pickupPointId,
        ))
      )
        values.push(publicPlan(plan));
    return { data: values };
  });
}
