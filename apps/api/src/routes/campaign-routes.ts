import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { campaignCancelSchema, campaignCloseSchema, communityCampaignSchema, communityCampaignGroupSchema, communityCampaignGroupPostponeSchema, identifierSchema, postponeCampaignSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import { requireActor } from "../modules/auth/auth.js";
import type { CampaignService } from "../modules/campaigns/campaign-service.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { CommunityFulfillmentService } from "../modules/fulfillment/community-fulfillment-service.js";
import { calculateNetSalesSnapshot } from "../modules/catalog/catalog-sales.js";

import type { Campaign } from "../modules/core/types.js";
import type { NetSalesSnapshot } from "../modules/catalog/catalog-sales.js";
import type { AuditFn } from "./route-helpers.js";

export interface CampaignRouteDependencies {
  store: CommerceStore;
  campaigns: CampaignService;
  communityFulfillment: CommunityFulfillmentService;
  campaignView: (campaign: Campaign, sales: NetSalesSnapshot) => Promise<unknown>;
  audit: AuditFn;
}

export function registerCampaignRoutes(
  app: FastifyInstance,
  dependencies: CampaignRouteDependencies,
): void {
  const { store, campaigns, communityFulfillment, campaignView, audit } = dependencies;
  app.get("/api/v1/admin/campaigns", async (request) => {
    requireActor(request, ["OPERATOR", "FINANCE", "SUPER_ADMIN"]);
    const sales = await calculateNetSalesSnapshot(store);
    return {
      data: await Promise.all((await campaigns.list()).map((campaign) => campaignView(campaign, sales))),
    };
  });
  app.post("/api/v1/admin/campaigns", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const value = await communityFulfillment.createCampaign(
      communityCampaignSchema.parse(request.body),
      actor.userId,
      request.id,
    );
    return reply.status(201).send({ data: await campaignView(value, await calculateNetSalesSnapshot(store)) });
  });
  app.post("/api/v1/admin/campaign-groups", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const value = await communityFulfillment.createCampaignGroup(
      communityCampaignGroupSchema.parse(request.body),
      actor.userId,
      request.id,
    );
    const sales = await calculateNetSalesSnapshot(store);
    return reply.status(201).send({ data: {
      group: await store.getCampaignGroup(value.group.id),
      campaigns: await Promise.all(value.campaigns.map((campaign) => campaignView(campaign, sales))),
    } });
  });
  app.patch("/api/v1/admin/campaign-groups/:id", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const { version, ...input } = z.intersection(
      communityCampaignGroupSchema,
      z.object({ version: z.int().min(1) }),
    ).parse(request.body);
    const value = await communityFulfillment.updateCampaignGroup(id, version, input, actor.userId, request.id);
    const sales = await calculateNetSalesSnapshot(store);
    return { data: {
      group: value.group,
      campaigns: await Promise.all(value.campaigns.map((campaign) => campaignView(campaign, sales))),
    } };
  });
  app.patch("/api/v1/admin/campaigns/:id", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const version = z.object({ version: z.int().min(1) }).parse(request.body).version;
    const value = await communityFulfillment.createCampaign(communityCampaignSchema.parse(request.body), actor.userId, request.id, { id, version });
    return { data: await campaignView(value, await calculateNetSalesSnapshot(store)) };
  });
  app.delete("/api/v1/admin/campaigns/:id", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const version = z.object({ version: z.int().min(1) }).parse(request.body).version;
    return { data: await communityFulfillment.deleteCampaign(id, version, actor.userId, request.id) };
  });
  for (const [suffix] of [
    ["open", "open"],
    ["close", "close"],
    ["cancel", "cancel"],
  ] as const)
    app.post(`/api/v1/admin/campaigns/:id/${suffix}`, async (request) => {
      const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
      const id = identifierSchema.parse((request.params as { id: string }).id);
      const reason =
        suffix === "cancel"
          ? campaignCancelSchema.parse(request.body).reason
          : (campaignCloseSchema.parse(request.body ?? {}).reason ?? null);
      const context = {
        actorId: actor.userId,
        requestId: request.id,
        reason,
      };
      const beforeForOpen = suffix === "open" ? await campaigns.get(id) : null;
      const after =
        suffix === "cancel"
          ? await campaigns.cancel(id, context)
          : suffix === "close"
            ? await campaigns.close(id, false, undefined, context)
            : await campaigns.open(id);
      if (suffix === "open") {
        await audit(
          request,
          actor.userId,
          "CAMPAIGN_OPEN",
          "CAMPAIGN",
          id,
          beforeForOpen,
          after,
        );
      }
      return { data: after };
    });
  app.get("/api/v1/admin/campaigns/:id/cancel-impact", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    return { data: await campaigns.cancelImpact(id) };
  });
  app.post("/api/v1/admin/campaigns/:id/postpone", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const after = await campaigns.postpone(
      id,
      postponeCampaignSchema.parse(request.body),
      { actorId: actor.userId, requestId: request.id },
    );
    return { data: after };
  });
  app.post("/api/v1/admin/campaign-groups/:id/postpone", async (request) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const after = await campaigns.postponeCampaignGroup(
      id,
      communityCampaignGroupPostponeSchema.parse(request.body),
      { actorId: actor.userId, requestId: request.id },
    );
    const sales = await calculateNetSalesSnapshot(store);
    return { data: await Promise.all(after.map((campaign) => campaignView(campaign, sales))) };
  });
  app.get("/api/v1/admin/campaigns/:id/packing-labels", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const id = identifierSchema.parse((request.params as { id: string }).id);
    const campaign = await campaigns.get(id);
    if (!['LOCKED', 'FULFILLING', 'COMPLETED'].includes(campaign.status))
      throw new BusinessError(
        "INVALID_STATE_TRANSITION",
        "团期截单后才可以生成装袋标签",
        409,
      );
    const plan = await store.getDeliveryPlanByCampaign(campaign.id);
    const pickupPoint = plan
      ? (await store.listPickupPoints(campaign.serviceAreaId)).find(
          (point) => point.id === plan.pickupPointId,
        )
      : null;
    const values = (await store.listOrdersByCampaign(id))
      .filter(
        (v) =>
          v.paidAt &&
          [
            "LOCKED",
            "ALLOCATING",
            "IN_TRANSIT",
            "READY_FOR_PICKUP",
            "PICKED_UP",
            "COMPLETED",
          ].includes(v.status),
      )
      .sort(
        (a, b) =>
          (a.paidAt ?? "").localeCompare(b.paidAt ?? "") ||
          a.orderNo.localeCompare(b.orderNo),
      );
    return {
      data: values.map((v) => ({
        orderId: v.id,
        orderNo: v.orderNo,
        pickupPointId: v.homeDelivery ? null : v.pickupPointId,
        paidAt: v.paidAt,
        fulfillmentMethod: v.homeDelivery ? "HOME" : "PICKUP",
        pickupPointName: v.homeDelivery ? "配送到家" : pickupPoint?.name ?? null,
        items: [...v.items]
          .sort(
            (left, right) =>
              left.name.localeCompare(right.name, "zh-CN") ||
              left.skuId.localeCompare(right.skuId),
          )
          .map((item) => ({
            catalogSkuId: item.skuId,
            name: item.name,
            quantity: item.quantity,
          })),
      })),
    };
  });
}
