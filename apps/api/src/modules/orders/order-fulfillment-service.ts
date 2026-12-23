import { randomUUID } from "node:crypto";
import { BusinessError, transitionCampaign, transitionOrder } from "@hometown/domain";
import type { CommerceStore } from "../core/store.js";
import type { Order } from "../core/types.js";
import { completeCampaignIfSettled } from "../fulfillment/campaign-completion.js";

type Tracking = { carrier: string; trackingNumber: string };

async function loadHomeOrder(store: CommerceStore, id: string) {
  const initial = await store.getOrder(id);
  if (!initial?.homeDelivery)
    throw new BusinessError("RESOURCE_NOT_FOUND", "配送到家订单不存在", 404);
  const campaign = await store.getCampaignForUpdate(initial.campaignId);
  const order = await store.getOrderForUpdate(id);
  if (!campaign || !order?.homeDelivery)
    throw new BusinessError("RESOURCE_NOT_FOUND", "配送到家订单不存在", 404);
  return { order, home: order.homeDelivery, campaign };
}

function sameTracking(left: Tracking, right: Tracking) {
  return left.carrier === right.carrier && left.trackingNumber === right.trackingNumber;
}

async function auditShipment(
  store: CommerceStore, actorId: string, requestId: string, order: Order,
  action: string, at: string,
) {
  await store.saveAuditLog({
    id: randomUUID(), actorId, requestId, action, createdAt: at,
    resourceType: "ORDER", resourceId: order.id,
    beforeData: null, afterData: { status: order.status },
  });
}

export async function registerHomeShipment(
  store: CommerceStore, orderId: string, tracking: Tracking, actorId: string, requestId: string,
) {
  return store.transaction(async (transaction) => {
    const { order, home, campaign } = await loadHomeOrder(transaction, orderId);
    if (home.shipment) {
      if (sameTracking(home.shipment, tracking)) return home.shipment;
      throw new BusinessError("INVALID_STATE_TRANSITION", "订单已登记其他运单", 409);
    }
    if (!order.paidAt || !["LOCKED", "ALLOCATING", "IN_TRANSIT"].includes(order.status))
      throw new BusinessError("INVALID_STATE_TRANSITION", "订单配货后才可登记配送运单", 409);
    const now = await transaction.databaseNow();
    home.shipment = {
      ...tracking, submittedAt: now, deliveredAt: null, deliveryEvidence: null,
    };
    if (order.status === "LOCKED") order.status = transitionOrder(order.status, "ALLOCATING");
    if (order.status === "ALLOCATING") order.status = transitionOrder(order.status, "IN_TRANSIT");
    if (campaign.status === "LOCKED") {
      const hasOpenPickup = (await transaction.listOrdersByCampaign(campaign.id)).some((value) =>
        value.paidAt && !value.homeDelivery && !["CANCELLED", "REFUNDED"].includes(value.status));
      if (!hasOpenPickup) {
        const version = campaign.version;
        campaign.status = transitionCampaign(campaign.status, "FULFILLING");
        campaign.version += 1;
        if (!(await transaction.updateCampaign(campaign, version)))
          throw new BusinessError("CONCURRENT_MODIFICATION", "团期已变更，请刷新后重试", 409);
      }
    }
    await transaction.saveOrder(order);
    await auditShipment(transaction, actorId, requestId, order, "HOME_SHIPMENT_REGISTERED", now);
    return home.shipment;
  });
}

// Only the authenticated operator entry calls this until a carrier integration is approved.
export async function confirmHomeDelivery(
  store: CommerceStore, orderId: string, event: Tracking & { evidenceReference: string },
  actorId: string, requestId: string,
) {
  return store.transaction(async (transaction) => {
    const { order, home } = await loadHomeOrder(transaction, orderId);
    const shipment = home.shipment;
    if (!shipment || !sameTracking(shipment, event))
      throw new BusinessError("VALIDATION_ERROR", "送达记录的快递公司或单号与订单不一致", 409);
    if (shipment.deliveredAt) {
      if (shipment.deliveryEvidence === event.evidenceReference) return shipment;
      throw new BusinessError("INVALID_STATE_TRANSITION", "本单已确认送达", 409);
    }
    if (!order.paidAt || order.status !== "IN_TRANSIT")
      throw new BusinessError("INVALID_STATE_TRANSITION", "只有运输中的配送订单可确认送达", 409);
    const now = await transaction.databaseNow();
    shipment.deliveredAt = now;
    shipment.deliveryEvidence = event.evidenceReference;
    order.status = transitionOrder(order.status, "COMPLETED");
    await transaction.saveOrder(order);
    await auditShipment(transaction, actorId, requestId, order, "HOME_DELIVERY_CONFIRMED", now);
    await completeCampaignIfSettled(transaction, order.campaignId);
    return shipment;
  });
}

export async function pickupPointOrderCounts(store: CommerceStore, campaignId: string) {
  return store.readSnapshot(async (snapshot) => {
    if (!(await snapshot.getCampaign(campaignId)))
      throw new BusinessError("RESOURCE_NOT_FOUND", "团期不存在", 404);
    const orders = (await snapshot.listOrdersByCampaign(campaignId)).filter(
      (order) => !order.homeDelivery && order.paidAt &&
        !["CANCELLED", "REFUNDING", "REFUNDED", "CANCELLING"].includes(order.status),
    );
    const facts = await snapshot.listOrderDeliveryFacts(orders.map((order) => order.id));
    const receiptsByOrder = new Map<string, Set<string>>();
    for (const receipt of facts.pickupReceipts) {
      if (!receipt.items.some((item) => item.quantity > 0)) continue;
      const plans = receiptsByOrder.get(receipt.orderId) ?? new Set<string>();
      plans.add(receipt.deliveryPlanId);
      receiptsByOrder.set(receipt.orderId, plans);
    }
    const groups = new Map<string, { pickupPointId: string; deliveryPlanId: string; orders: Map<string, string[]> }>();
    for (const order of orders) {
      if (!receiptsByOrder.get(order.id)?.has(order.deliveryPlanId)) continue;
      const key = JSON.stringify([order.pickupPointId, order.deliveryPlanId]);
      const group = groups.get(key) ?? {
        pickupPointId: order.pickupPointId, deliveryPlanId: order.deliveryPlanId,
        orders: new Map<string, string[]>(),
      };
      const orderNumbers = group.orders.get(order.userId) ?? [];
      orderNumbers.push(order.orderNo);
      group.orders.set(order.userId, orderNumbers);
      groups.set(key, group);
    }
    return {
      basis: "实际核销（内部试算）",
      groups: [...groups.values()].map(({ pickupPointId, deliveryPlanId, orders }) => ({
        pickupPointId, deliveryPlanId, count: orders.size,
        customers: [...orders.values()].map((orderNumbers) => ({ orderNumbers })),
      })),
    };
  });
}
