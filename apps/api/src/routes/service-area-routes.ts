import type { ProductImages } from "../modules/media/product-images.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { batchCreatePickupPointsSchema, createPickupPointSchema, identifierSchema, openServiceAreaSchema, geoReverseQuerySchema, geoSearchQuerySchema, regionDirectoryQuerySchema, updatePickupPointSchema, updateServiceAreaOrderStatusSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import type { AppConfig } from "../config.js";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { PickupPoint } from "../modules/core/types.js";
import type { createGeoSearch } from "../modules/service-areas/geo-search.js";
import { getRegionDirectoryEntry, listRegionDirectory } from "../modules/service-areas/region-directory.js";
import { hasPickupLocationVerificationTrigger, normalizePickupAddress, type ReverseLocationAdapter, validatePickupPointLocation } from "../modules/service-areas/pickup-location-validation.js";
import type { AuditInTransactionFn } from "./route-helpers.js";

export interface ServiceAreaRouteDependencies {
  store: CommerceStore;
  config: AppConfig;
  geoSearch: ReturnType<typeof createGeoSearch>;
  reverseLocationAdapter: ReverseLocationAdapter;
  hasCustomReverseLocationAdapter: boolean;
  detailImages: ProductImages;
  listPickupPointManagerDirectory: (serviceAreaId?: string) => Promise<unknown[]>;
  auditInTransaction: AuditInTransactionFn;
}

export function registerServiceAreaRoutes(
  app: FastifyInstance,
  dependencies: ServiceAreaRouteDependencies,
): void {
  const {
    store,
    config,
    geoSearch,
    reverseLocationAdapter,
    hasCustomReverseLocationAdapter,
    detailImages,
    listPickupPointManagerDirectory,
    auditInTransaction,
  } = dependencies;
  app.get("/api/v1/admin/region-directory", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    return {
      data: listRegionDirectory(
        regionDirectoryQuerySchema.parse(request.query).query,
      ),
    };
  });
  app.get("/api/v1/admin/geo/search", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    return {
      data: await geoSearch.search(
        geoSearchQuerySchema.parse(request.query).query,
      ),
    };
  });
  app.get("/api/v1/admin/geo/reverse", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const input = geoReverseQuerySchema.parse(request.query);
    return {
      data: await geoSearch.reverse(input.latitude, input.longitude),
    };
  });
  app.get("/api/v1/admin/service-areas", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    return { data: await store.listServiceAreas() };
  });
  app.post("/api/v1/admin/service-areas", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const input = openServiceAreaSchema.parse(request.body);
    const entry = getRegionDirectoryEntry(input.regionCode);
    if (!entry)
      throw new BusinessError(
        "RESOURCE_NOT_FOUND",
        "行政区划目录中未找到该区域",
        404,
      );
    const { value, created } = await store.transaction(
      async (transactionStore) => {
        const existing = (await transactionStore.listServiceAreas()).find(
          (v) => v.regionCode === entry.regionCode,
        );
        if (existing) {
          const value = { ...existing, orderEnabled: true };
          if (!existing.orderEnabled) {
            await transactionStore.updateServiceAreaOrderEnabled(existing.id, true);
            await auditInTransaction(
              transactionStore,
              request,
              actor.userId,
              "SERVICE_AREA_STATUS_UPDATED",
              "SERVICE_AREA",
              existing.id,
              existing,
              value,
            );
          }
          return { value, created: false };
        }
        const value = {
          id: randomUUID(),
          regionCode: entry.regionCode,
          name: entry.name,
          status: "ENABLED" as const,
          orderEnabled: true,
          createdAt: new Date().toISOString(),
        };
        await transactionStore.saveServiceArea(value);
        await auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "SERVICE_AREA_CREATED",
          "SERVICE_AREA",
          value.id,
          null,
          value,
        );
        return { value, created: true };
      },
    );
    return reply.status(created ? 201 : 200).send({ data: value });
  });
  app.post("/api/v1/admin/service-areas/:id/order-status", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const input = updateServiceAreaOrderStatusSchema.parse(request.body);
    const after = await store.transaction(async (transactionStore) => {
      const before = (await transactionStore.listServiceAreas()).find(
        (v) => v.id === id,
      );
      if (!before)
        throw new BusinessError("RESOURCE_NOT_FOUND", "服务区域不存在", 404);
      const after = { ...before, orderEnabled: input.orderEnabled };
      if (before.orderEnabled && !after.orderEnabled) {
        const [activeCampaignCount, unfinishedOrders] = await Promise.all([
          transactionStore.countCampaignsByServiceAreaStatuses(id, ["OPEN", "CLOSING", "LOCKED", "FULFILLING", "POSTPONED"]),
          transactionStore.searchOrders({serviceAreaId: id, excludeStatuses: ["CANCELLED", "REFUNDED", "COMPLETED"], page: 1, pageSize: 1}),
        ]);
        if (activeCampaignCount || unfinishedOrders.total)
          throw new BusinessError(
            "RESOURCE_IN_USE",
            "区域仍有进行中团期或未完成订单，不能暂停下单",
            409,
            {
              campaignCount: activeCampaignCount,
              unfinishedOrderCount: unfinishedOrders.total,
            },
          );
      }
      if (before.orderEnabled !== after.orderEnabled)
        await transactionStore.updateServiceAreaOrderEnabled(
          id,
          input.orderEnabled,
        );
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "SERVICE_AREA_STATUS_UPDATED",
        "SERVICE_AREA",
        id,
        before,
        after,
      );
      return after;
    });
    return { data: after };
  });
  app.get("/api/v1/admin/pickup-points", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    return { data: await listPickupPointManagerDirectory() };
  });
  const buildPickupPoint = async (pointStore: CommerceStore, input: {
    serviceAreaId: string;
    name: string;
    address: string;
    businessHours: string;
    pickupInstructions: string;
    latitude: number;
    longitude: number;
    contactName: string;
    contactPhone: string;
    capacityPerDay: number | null;
    photoUrl: string;
  }) => {
    const serviceArea = (await pointStore.listServiceAreas()).find(
      (value) => value.id === input.serviceAreaId,
    );
    if (!serviceArea)
      throw new BusinessError("RESOURCE_NOT_FOUND", "服务区域不存在", 404);
    return {
      id: randomUUID(),
      ...input,
      status: "ACTIVE" as const,
      createdAt: new Date().toISOString(),
    };
  };

  const locationCheck = async (
    pointStore: CommerceStore,
    candidate: PickupPoint,
    excludePickupPointId?: string,
  ) => {
    const serviceArea = (await pointStore.listServiceAreas()).find(
      (value) => value.id === candidate.serviceAreaId,
    );
    if (!serviceArea)
      throw new BusinessError("RESOURCE_NOT_FOUND", "服务区域不存在", 404);
    const existingPoints = (await pointStore.listPickupPoints()).filter((point) => !point.archivedAt);
    const location = await validatePickupPointLocation({
      adapter: reverseLocationAdapter,
      serviceArea,
      candidate,
      existingPoints,
      ...(excludePickupPointId ? { excludePickupPointId } : {}),
      allowTestDirectoryFixture:
        config.NODE_ENV === "test" && !hasCustomReverseLocationAdapter,
      skipTestDuplicateReview:
        config.NODE_ENV === "test" && !hasCustomReverseLocationAdapter,
    });
    return { ...location, existingPoints };
  };

  // A byte-for-byte create replay is not an operator's request to establish a
  // second site. Treat it as idempotent so a client retry cannot create a
  // duplicate or block unrelated campaign setup. Any meaningful difference
  // still follows the explicit duplicate-review flow below.
  const exactCreateReplay = (
    candidate: PickupPoint,
    existingPoints: PickupPoint[],
  ) =>
    existingPoints.find(
      (point) =>
        point.serviceAreaId === candidate.serviceAreaId &&
        point.name === candidate.name &&
        normalizePickupAddress(point.address) ===
          normalizePickupAddress(candidate.address) &&
        point.latitude === candidate.latitude &&
        point.longitude === candidate.longitude &&
        point.businessHours === candidate.businessHours &&
        point.pickupInstructions === candidate.pickupInstructions &&
        point.contactName === candidate.contactName &&
        point.contactPhone === candidate.contactPhone &&
        point.capacityPerDay === candidate.capacityPerDay &&
        point.photoUrl === candidate.photoUrl &&
        point.status === candidate.status,
    );

  const duplicateError = (candidates: unknown) =>
    new BusinessError(
      "POSSIBLE_DUPLICATE_PICKUP_LOCATION",
      "所选服务区域内存在疑似重复自提点，请确认不是同一领取地点后再保存",
      409,
      { candidates },
    );

  app.post("/api/v1/admin/pickup-points", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const { confirmDuplicate, ...input } = createPickupPointSchema.parse(
      request.body,
    );
    await detailImages.validateReference(input.photoUrl);
    const result = await store.transaction(async (transactionStore) => {
      const created = await buildPickupPoint(transactionStore, input);
      const location = await locationCheck(transactionStore, created);
      const replay = exactCreateReplay(created, location.existingPoints);
      if (replay) return { candidates: [], created: replay };
      if (location.duplicates.length && !confirmDuplicate)
        return { candidates: location.duplicates, created: null };
      await transactionStore.savePickupPoint(created);
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "PICKUP_POINT_CREATED",
        "PICKUP_POINT",
        created.id,
        null,
        created,
      );
      if (location.duplicates.length)
        await auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "PICKUP_POINT_DUPLICATE_OVERRIDDEN",
          "PICKUP_POINT",
          created.id,
          { candidates: location.duplicates },
          { confirmDuplicate: true, point: created },
        );
      return { candidates: [], created };
    });
    if (!result.created) {
      await store.transaction((transactionStore) =>
        auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "PICKUP_POINT_DUPLICATE_DETECTED",
          "PICKUP_POINT",
          "create",
          null,
          { candidates: result.candidates, confirmDuplicate: false },
        ),
      );
      throw duplicateError(result.candidates);
    }
    return reply.status(201).send({ data: result.created });
  });
  app.patch("/api/v1/admin/pickup-points/:id", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const { confirmDuplicate, ...input } = updatePickupPointSchema.parse(
      request.body,
    );
    if (input.photoUrl !== undefined) await detailImages.validateReference(input.photoUrl);
    const result = await store.transaction(async (transactionStore) => {
      const before = (await transactionStore.listPickupPoints()).find(
        (point) => point.id === id,
      );
      if (!before)
        throw new BusinessError("RESOURCE_NOT_FOUND", "自提点不存在", 404);
      if (before.archivedAt && input.status === "ACTIVE")
        throw new BusinessError("INVALID_STATE_TRANSITION", "已删除自提点不可重新启用，请新建自提点", 409);
      const requested = { ...before, ...input } as PickupPoint;
      const locationChanged = hasPickupLocationVerificationTrigger(
        before,
        requested,
      );
      // Non-trigger PATCH requests cannot smuggle through formatting-equivalent
      // coordinates or an address rewrite without a new verification.
      const after = locationChanged
        ? requested
        : {
            ...requested,
            address: before.address,
            latitude: before.latitude,
            longitude: before.longitude,
      };
      if (after.status === "ACTIVE") {
        const legacyCompatiblePoint = { ...after };
        delete legacyCompatiblePoint.photoUrl;
        createPickupPointSchema.omit({ photoUrl: true }).parse(legacyCompatiblePoint);
      }
      if (before.status === "ACTIVE" && after.status === "INACTIVE") {
        const [inProgressDeliveryCount, staff, assignments, unfinishedOrders] = await Promise.all([
          transactionStore.countInProgressDeliveryForPickupPoint(id, ["SITE_CONFIRMED", "VEHICLE_BOOKED", "IN_TRANSIT"], ["OPEN", "LOCKED", "POSTPONED", "FULFILLING"]),
          transactionStore.listInternalStaff(),
          transactionStore.listStaffPickupPointAssignments(),
          transactionStore.searchOrders({pickupPointId: id, excludeStatuses: ["CANCELLED", "REFUNDED", "PICKED_UP", "COMPLETED"], page: 1, pageSize: 1}),
        ]);
        const activeStaffIds = new Set(
          staff
            .filter(
              (member) =>
                member.role === "PICKUP_MANAGER" && member.status === "ACTIVE",
            )
            .map((member) => member.userId),
        );
        const hasActiveManager = assignments.some(
          (assignment) =>
            assignment.pickupPointId === id &&
            activeStaffIds.has(assignment.staffUserId),
        );
        if (inProgressDeliveryCount || hasActiveManager || unfinishedOrders.total)
          throw new BusinessError(
            "INVALID_STATE_TRANSITION",
            "存在未完成订单、进行中履约或有效点位负责人授权，不能停用自提点",
            409,
            {
              deliveryPlanCount: inProgressDeliveryCount,
              activeManagerCount: hasActiveManager ? 1 : 0,
              unfinishedOrderCount: unfinishedOrders.total,
            },
          );
      }
      const location = locationChanged
        ? await locationCheck(transactionStore, after, id)
        : null;
      if (location?.duplicates.length && !confirmDuplicate)
        return { before, after: null, candidates: location.duplicates };
      await transactionStore.savePickupPoint(after);
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "PICKUP_POINT_UPDATED",
        "PICKUP_POINT",
        id,
        before,
        after,
      );
      if (location?.duplicates.length)
        await auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "PICKUP_POINT_DUPLICATE_OVERRIDDEN",
          "PICKUP_POINT",
          id,
          { candidates: location.duplicates },
          { confirmDuplicate: true, point: after },
        );
      return { before, after, candidates: [] };
    });
    if (!result.after) {
      await store.transaction((transactionStore) =>
        auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "PICKUP_POINT_DUPLICATE_DETECTED",
          "PICKUP_POINT",
          id,
          result.before,
          { candidates: result.candidates, confirmDuplicate: false },
        ),
      );
      throw duplicateError(result.candidates);
    }
    return { data: result.after };
  });
  app.delete("/api/v1/admin/pickup-points/:id", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const result = await store.transaction(async (transactionStore) => {
      const before = (await transactionStore.listPickupPoints()).find((point) => point.id === id);
      if (!before) throw new BusinessError("RESOURCE_NOT_FOUND", "自提点不存在", 404);
      if (before.archivedAt) throw new BusinessError("INVALID_STATE_TRANSITION", "自提点已删除，请勿重复操作", 409);
      const [inProgressDeliveryCount, unfinishedOrders, assignments, staff] = await Promise.all([
        transactionStore.countInProgressDeliveryForPickupPoint(id, ["SITE_CONFIRMED", "VEHICLE_BOOKED", "IN_TRANSIT"], ["OPEN", "CLOSING", "LOCKED", "FULFILLING", "POSTPONED"]),
        transactionStore.searchOrders({pickupPointId: id, excludeStatuses: ["CANCELLED", "REFUNDED", "PICKED_UP", "COMPLETED"], page: 1, pageSize: 1}),
        transactionStore.listStaffPickupPointAssignments(),
        transactionStore.listInternalStaff(),
      ]);
      if (inProgressDeliveryCount || unfinishedOrders.total) {
        throw new BusinessError(
          "RESOURCE_IN_USE",
          "自提点仍被进行中团期、待履约流程或未完成订单引用，不能删除",
          409,
          {deliveryPlanCount: inProgressDeliveryCount, unfinishedOrderCount: unfinishedOrders.total},
        );
      }
      const affectedAssignments = assignments.filter((assignment) => assignment.pickupPointId === id);
      const assignmentsByStaff = new Map<string, typeof assignments>();
      for (const assignment of assignments) {
        const values = assignmentsByStaff.get(assignment.staffUserId) ?? [];
        values.push(assignment);
        assignmentsByStaff.set(assignment.staffUserId, values);
      }
      const staffById = new Map(staff.map((member) => [member.userId, member]));
      const now = new Date().toISOString();
      for (const staffUserId of new Set(affectedAssignments.map((assignment) => assignment.staffUserId))) {
        const member = staffById.get(staffUserId);
        const remaining = (assignmentsByStaff.get(staffUserId) ?? []).filter((assignment) => assignment.pickupPointId !== id);
        await transactionStore.replaceStaffPickupPointAssignments(staffUserId, remaining);
        if (!member) continue;
        const credential = await transactionStore.findAdminCredentialByUserId(staffUserId);
        const nextVersion = Math.max(member.authorizationVersion, credential?.authorizationVersion ?? 0) + 1;
        await transactionStore.saveInternalStaff({...member, authorizationVersion: nextVersion, updatedAt: now});
        await transactionStore.replaceUserRoles(staffUserId, [member.role], nextVersion);
        await transactionStore.deleteAuthSessionsByUser(staffUserId);
      }
      const deleted = await transactionStore.deletePickupPoint(id);
      if (!deleted) throw new BusinessError("RESOURCE_NOT_FOUND", "自提点不存在", 404);
      await auditInTransaction(transactionStore, request, actor.userId, "PICKUP_POINT_DELETED", "PICKUP_POINT", id, before, {
        releasedStaffUserIds: [...new Set(affectedAssignments.map((assignment) => assignment.staffUserId))],
      });
      return {deleted, affectedStaffCount: new Set(affectedAssignments.map((assignment) => assignment.staffUserId)).size};
    });
    return {data: result};
  });
  app.post("/api/v1/admin/pickup-points/batch", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const input = batchCreatePickupPointsSchema.parse(request.body);
    const created = await store.transaction(async (transactionStore) => {
      const areas = await transactionStore.listServiceAreas();
      const values = [];
      for (const point of input.points) {
        const area = areas.find(
          (v) => v.name === point.city || v.regionCode === point.city,
        );
        if (!area)
          throw new BusinessError(
            "RESOURCE_NOT_FOUND",
            `服务区域 ${point.city} 尚未开通`,
            404,
          );
        const value = await buildPickupPoint(transactionStore, {
          serviceAreaId: area.id,
          name: point.name,
          address: point.address,
          businessHours: point.businessHours,
          pickupInstructions: point.pickupInstructions,
          latitude: point.latitude,
          longitude: point.longitude,
          contactName: point.contactName,
          contactPhone: point.contactPhone,
          capacityPerDay: point.capacityPerDay,
          photoUrl: point.photoUrl,
        });
        await detailImages.validateReference(value.photoUrl);
        const location = await locationCheck(transactionStore, value);
        if (location.duplicates.length) throw duplicateError(location.duplicates);
        await transactionStore.savePickupPoint(value);
        values.push(value);
      }
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "PICKUP_POINTS_CREATED",
        "PICKUP_POINT",
        "batch",
        null,
        values,
      );
      return values;
    });
    return reply
      .status(201)
      .send({ data: { created: created.length, points: created } });
  });
}
