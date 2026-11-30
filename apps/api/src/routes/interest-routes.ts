import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { createServiceAreaInterestSchema, identifierSchema, updateServiceAreaInterestStatusSchema, updateOwnServiceAreaInterestSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import type { AppConfig } from "../config.js";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import { maskPhone } from "./route-helpers.js";

export interface InterestRouteDependencies {
  store: CommerceStore;
  config: AppConfig;
}

export function registerInterestRoutes(
  app: FastifyInstance,
  dependencies: InterestRouteDependencies,
): void {
  const { store, config } = dependencies;
  app.post("/api/v1/service-area-interests", async (request, reply) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    const input = createServiceAreaInterestSchema.parse(request.body);
    if (input.privacyVersion !== config.PRIVACY_NOTICE_VERSION)
      throw new BusinessError("VALIDATION_ERROR", "隐私说明已更新", 400);
    const value = {
      id: randomUUID(),
      userId: actor.userId,
      regionText: input.regionText,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      privacyVersion: input.privacyVersion,
      privacyConsentedAt: new Date().toISOString(),
      status: "NEW" as const,
      statusNote: null,
      statusChangedBy: null,
      statusChangedAt: null,
      createdAt: new Date().toISOString(),
    };
    await store.saveServiceAreaInterest(value);
    return reply.status(201).send({ data: value });
  });
  app.get("/api/v1/service-area-interests", async (request) => {
    const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
    return {
      data: (await store.listServiceAreaInterestsByUser(actor.userId)).map(
        (value) => ({
          id: value.id,
          regionText: value.regionText,
          contactName: value.contactName,
          maskedContactPhone: maskPhone(value.contactPhone),
          status: value.status,
          statusNote: value.statusNote,
          statusChangedAt: value.statusChangedAt,
          createdAt: value.createdAt,
        }),
      ),
    };
  });
  app.post(
    "/api/v1/service-area-interests/:id/correct",
    async (request) => {
      const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const input = updateOwnServiceAreaInterestSchema.parse(request.body);
      if (input.privacyVersion !== config.PRIVACY_NOTICE_VERSION)
        throw new BusinessError("VALIDATION_ERROR", "隐私说明已更新", 400);
      return {
        data: await store.transaction(async (transactionStore) => {
          const value = await transactionStore.getServiceAreaInterest(id);
          if (!value || value.userId !== actor.userId)
            throw new BusinessError("RESOURCE_NOT_FOUND", "区域意向不存在", 404);
          if (value.status !== "NEW")
            throw new BusinessError(
              "INVALID_STATE_TRANSITION",
              "只有尚未处理的开通意向可以直接更正；已处理意向请联系客服",
              409,
            );
          const before = structuredClone(value);
          Object.assign(value, {
            regionText: input.regionText,
            contactName: input.contactName,
            contactPhone: input.contactPhone,
            privacyVersion: input.privacyVersion,
            privacyConsentedAt: await transactionStore.databaseNow(),
          });
          await transactionStore.saveServiceAreaInterest(value);
          await transactionStore.saveAuditLog({
            id: randomUUID(),
            actorId: actor.userId,
            action: "SERVICE_AREA_INTEREST_CORRECTED_BY_USER",
            resourceType: "SERVICE_AREA_INTEREST",
            resourceId: id,
            requestId: request.id,
            beforeData: before,
            afterData: value,
            createdAt: value.privacyConsentedAt!,
          });
          return {
            id: value.id,
            regionText: value.regionText,
            contactName: value.contactName,
            maskedContactPhone: maskPhone(value.contactPhone),
            status: value.status,
            createdAt: value.createdAt,
          };
        }),
      };
    },
  );
  app.post(
    "/api/v1/service-area-interests/:id/withdraw",
    async (request) => {
      const actor = requireActor(request, ["USER", "SUPER_ADMIN"]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      return {
        data: await store.transaction(async (transactionStore) => {
          const value = await transactionStore.getServiceAreaInterest(id);
          if (!value || value.userId !== actor.userId)
            throw new BusinessError("RESOURCE_NOT_FOUND", "区域意向不存在", 404);
          if (value.status === "CLOSED") return { id, status: "CLOSED" as const };
          const before = structuredClone(value);
          const now = await transactionStore.databaseNow();
          value.status = "CLOSED";
          value.statusNote = "用户主动撤回开通意向";
          value.statusChangedBy = actor.userId;
          value.statusChangedAt = now;
          await transactionStore.saveServiceAreaInterest(value);
          await transactionStore.saveAuditLog({
            id: randomUUID(),
            actorId: actor.userId,
            action: "SERVICE_AREA_INTEREST_WITHDRAWN_BY_USER",
            resourceType: "SERVICE_AREA_INTEREST",
            resourceId: id,
            requestId: request.id,
            beforeData: before,
            afterData: value,
            createdAt: now,
          });
          return { id, status: value.status };
        }),
      };
    },
  );
  app.get("/api/v1/admin/service-area-interests", async (request) => {
    requireActor(request, ["CUSTOMER_SERVICE", "OPERATOR", "SUPER_ADMIN"]);
    const query = request.query as { page?: string; pageSize?: string; status?: string };
    const page = Math.max(1, Math.min(100_000, Number.parseInt(query.page ?? "1", 10) || 1));
    const pageSize = Math.max(1, Math.min(100, Number.parseInt(query.pageSize ?? "20", 10) || 20));
    const status = query.status && ["NEW", "CONTACTED", "CLOSED"].includes(query.status)
      ? query.status as "NEW" | "CONTACTED" | "CLOSED" : undefined;
    if (query.status && !status) throw new BusinessError("VALIDATION_ERROR", "区域意向状态无效", 400);
    const result = await store.listServiceAreaInterestPage({ page, pageSize, ...(status ? { status } : {}) });
    return {
      data: result.items.map((value) => ({
        id: value.id,
        contactName: value.contactName,
        maskedContactPhone: maskPhone(value.contactPhone),
        regionText: value.regionText,
        privacyConsentedAt: value.privacyConsentedAt!,
        createdAt: value.createdAt,
        status: value.status,
        statusNote: value.statusNote ?? null,
        statusChangedAt: value.statusChangedAt ?? null,
      })),
      pagination: { total: result.total, page: result.page, pageSize: result.pageSize },
    };
  });
  app.post(
    "/api/v1/admin/service-area-interests/:id/status",
    async (request) => {
      const actor = requireActor(request, [
        "CUSTOMER_SERVICE",
        "OPERATOR",
        "SUPER_ADMIN",
      ]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const input = updateServiceAreaInterestStatusSchema.parse(request.body);
      const value = await store.transaction(async (transactionStore) => {
        const current = await transactionStore.getServiceAreaInterest(id);
        if (!current)
          throw new BusinessError("RESOURCE_NOT_FOUND", "区域意向不存在", 404);
        if (!current.privacyVersion || !current.privacyConsentedAt)
          throw new BusinessError(
            "FORBIDDEN",
            "未经隐私同意的区域意向不能进入运营队列",
            403,
          );
        if (current.status === input.status) return current;
        const allowed =
          (current.status === "NEW" && input.status === "CONTACTED") ||
          (current.status === "CONTACTED" && input.status === "CLOSED");
        if (!allowed)
          throw new BusinessError(
            "INVALID_STATE_TRANSITION",
            "区域开通意向只能按 NEW→CONTACTED→CLOSED 顺序处理",
            409,
          );
        const now = await transactionStore.databaseNow();
        const before = structuredClone(current);
        current.status = input.status;
        current.statusNote = input.note;
        current.statusChangedBy = actor.userId;
        current.statusChangedAt = now;
        await transactionStore.saveServiceAreaInterest(current);
        await transactionStore.saveAuditLog({
          id: randomUUID(),
          actorId: actor.userId,
          action: "SERVICE_AREA_INTEREST_STATUS_UPDATED",
          resourceType: "SERVICE_AREA_INTEREST",
          resourceId: current.id,
          requestId: request.id,
          beforeData: before,
          afterData: current,
          createdAt: now,
        });
        return current;
      });
      return {
        data: {
          id: value.id,
          contactName: value.contactName,
          maskedContactPhone: maskPhone(value.contactPhone),
          regionText: value.regionText,
          privacyConsentedAt: value.privacyConsentedAt,
          createdAt: value.createdAt,
          status: value.status,
          statusNote: value.statusNote ?? null,
          statusChangedAt: value.statusChangedAt ?? null,
        },
      };
    },
  );
}
