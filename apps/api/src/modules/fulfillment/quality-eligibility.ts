import type { CommunityQualityCase, CommunityPickupReceipt, Order } from "../core/types.js";

const windowMs = 24 * 60 * 60 * 1000;

export function verifiedDeliveryAt(order: Order, now: number) {
  const shipment = order.homeDelivery?.shipment;
  if (order.status !== "COMPLETED" || !order.paidAt ||
      !shipment?.deliveredAt || !shipment.deliveryEvidence?.trim() ||
      !shipment.carrier?.trim() || !shipment.trackingNumber?.trim()) return null;
  const delivered = Date.parse(shipment.deliveredAt);
  return Date.parse(order.paidAt) <= Date.parse(shipment.submittedAt) &&
    Date.parse(shipment.submittedAt) <= delivered && delivered <= now
    ? shipment.deliveredAt : null;
}

/** A shipment and a pickup are distinct sources. Only actual pickups have receipt IDs. */
export function qualityEligibility(
  order: Order, receipts: CommunityPickupReceipt[], existing: CommunityQualityCase[], now: number,
) {
  const deliveredAt = verifiedDeliveryAt(order, now);
  const sources: Array<{ pickupReceiptId: string | null; at: string; items: Array<{catalogSkuId: string; quantity: number}> }> =
    order.homeDelivery
      ? deliveredAt ? [{ pickupReceiptId: null, at: deliveredAt,
          items: order.items.map(line => ({
            catalogSkuId: line.skuId,
            quantity: Math.max(0, line.quantity - line.exceptionQuantity),
          })) }] : []
      : receipts.map(receipt => ({pickupReceiptId: receipt.id, at: receipt.createdAt, items: receipt.items}));
  const available = new Map<string, Array<{pickupReceiptId: string | null; quantity: number}>>();
  let deadline = 0;
  for (const source of sources) {
    const end = Date.parse(source.at) + windowMs;
    if (!(now < end)) continue;
    deadline = Math.max(deadline, end);
    for (const item of source.items) {
      const rows = available.get(item.catalogSkuId) ?? [];
      rows.push({ pickupReceiptId: source.pickupReceiptId, quantity: item.quantity });
      available.set(item.catalogSkuId, rows);
    }
  }
  for (const value of existing) {
    for (const item of value.items) {
      const row = available.get(item.catalogSkuId)?.find(row => row.pickupReceiptId === item.pickupReceiptId);
      if (row) row.quantity = Math.max(0, row.quantity - item.disputedQuantity);
    }
  }
  if (order.homeDelivery) {
    for (const line of order.items) {
      const row = available.get(line.skuId)?.[0];
      if (row) row.quantity = Math.max(0, Math.min(row.quantity, line.quantity - line.refundedQuantity));
    }
  }
  return { available, deliveredAt, deadlineAt: deadline ? new Date(deadline).toISOString() : null };
}
