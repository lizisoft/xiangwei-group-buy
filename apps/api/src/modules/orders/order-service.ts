import { createHash, randomUUID } from "node:crypto";
import type { MultiOrderCheckoutRequest, OrderRequest } from "@hometown/api-contracts";
import {
  allocateMoney,
  BusinessError,
  moneyCents,
  multiplyMoney,
  sumMoney,
  transitionOrder,
} from "@hometown/domain";
import type { CampaignService } from "../campaigns/campaign-service.js";
import { isDeliveryPlanReadyForSale } from "../campaigns/sellability.js";
import type { CommerceStore } from "../core/store.js";
import { getRegionDirectoryEntry } from "../service-areas/region-directory.js";
import type { CheckoutBatch, HomeDelivery, Order, OrderItem } from "../core/types.js";

function deliveryRegionLabel(path: string): string {
  return path.split(" / ").filter((part, index, parts) => !index || part !== parts[index - 1]).join(" / ");
}

/** Capture the campaign's product identity; never rebuild history from catalog. */
export function orderItemSnapshotName(title: string, skuName: string): string {
  const productTitle = title.trim();
  const specification = skuName.trim();
  if (!productTitle || productTitle === specification) return specification;
  return specification ? `${productTitle} · ${specification}` : productTitle;
}

type OrderPreview = Omit<Order, "id" | "orderNo" | "createdAt" | "expiresAt" | "paidAt" | "pickedUpAt">;

function checkQuote(expected: number, actual: number): void {
  if (expected !== actual)
    throw new BusinessError("VALIDATION_ERROR", "商品金额或运费已更新，请重新核对", 409);
}

function applyCombinedShipping(previews: OrderPreview[]): void {
  const shipments = new Map<string, Array<{ order: OrderPreview; delivery: HomeDelivery }>>();
  for (const order of previews) {
    if (!order.homeDelivery) continue;
    const { regionCode, recipient, phone, addressLine } = order.homeDelivery.address;
    const key = JSON.stringify([regionCode, recipient, phone, addressLine]);
    const members = shipments.get(key) ?? [];
    members.push({ order, delivery: order.homeDelivery });
    shipments.set(key, members);
  }
  for (const members of shipments.values()) {
    const fee = members[0]!.delivery.shippingFeeCents;
    // The array preserves checkout order, which breaks equal-remainder ties.
    const weights = members.map(({ order }) => sumMoney(order.items.map((item) => item.amountCents)));
    const portions = allocateMoney(fee, weights);
    members.forEach(({ order, delivery }, index) => {
      const portion = portions[index]!;
      delivery.shippingFeeCents = portion;
      order.totalCents = sumMoney([weights[index]!, portion]);
    });
  }
}

export class OrderService {
  public constructor(
    private readonly store: CommerceStore,
    private readonly campaigns: CampaignService,
    private readonly pickupAutoConfirm48h = false,
    private readonly deliveryRates: Readonly<Record<string, number>> = {},
  ) {}
  public homeDeliveryOptions() {
    return Object.entries(this.deliveryRates).flatMap(([regionCode, fee]) => {
      const region = getRegionDirectoryEntry(regionCode);
      return region ? [{ regionCode, label: deliveryRegionLabel(region.path), shippingFeeCents: fee }] : [];
    });
  }

  private quoteHomeDelivery(input: NonNullable<OrderRequest["fulfillment"]>): HomeDelivery {
    const { regionCode, recipient, phone, addressLine } = input.address;
    const region = getRegionDirectoryEntry(regionCode);
    const fee = this.deliveryRates[regionCode];
    if (!region || !fee)
      throw new BusinessError("VALIDATION_ERROR", "该地区暂无配送到家报价", 409);
    const cleanText = (value: string) => value.normalize("NFKC").trim().replace(/\s+/gu, " ");
    const street = cleanText(addressLine);
    const name = cleanText(recipient);
    if (!name || name.length > 40 || street.length < 4 || street.length > 200)
      throw new BusinessError("VALIDATION_ERROR", "请核对收件人和详细地址", 400);
    return {
      method: "HOME",
      shippingFeeCents: moneyCents(fee),
      address: { regionCode, regionName: deliveryRegionLabel(region.path), recipient: name,
        phone: cleanText(phone).replace(/ /g, ""), addressLine: street },
    };
  }

  private fingerprint(input: unknown): string {
    return createHash("sha256").update(JSON.stringify(input)).digest("hex");
  }
  public async preview(userId: string, input: OrderRequest, store: CommerceStore = this.store): Promise<OrderPreview> {
    const preview = await this.previewGroup(userId, input, store);
    if (input.fulfillment) checkQuote(input.fulfillment.expectedTotalCents, preview.totalCents);
    return preview;
  }

  private async previewGroup(userId: string, input: OrderRequest, store: CommerceStore): Promise<OrderPreview> {
    const campaign = await store.getCampaignForUpdate(input.campaignId);
    if (!campaign)
      throw new BusinessError("RESOURCE_NOT_FOUND", "团期不存在", 404);
    if (campaign.status !== "OPEN")
      throw new BusinessError("CAMPAIGN_NOT_OPEN", "团期当前不可下单", 409);
    if (Date.parse(campaign.cutoffAt) <= Date.now())
      throw new BusinessError("CAMPAIGN_CLOSED", "团期已截单", 409);
    if (
      Boolean(campaign.estimatedArrivalStartAt) !== Boolean(campaign.estimatedArrivalEndAt) ||
      (campaign.estimatedArrivalStartAt && Date.parse(campaign.estimatedArrivalStartAt) < Date.parse(campaign.dispatchAt)) ||
      (campaign.estimatedArrivalStartAt && campaign.estimatedArrivalEndAt && Date.parse(campaign.estimatedArrivalEndAt) < Date.parse(campaign.estimatedArrivalStartAt))
    )
      throw new BusinessError(
        "CAMPAIGN_NOT_OPEN",
        "团期预计到货时间窗口无效",
        409,
      );
    if (campaign.serviceAreaId !== input.serviceAreaId)
      throw new BusinessError(
        "VALIDATION_ERROR",
        "所选区域不在本团服务范围内",
        400,
      );
    const area = (await store.listServiceAreas()).find(
      (item) =>
        item.id === campaign.serviceAreaId &&
        item.status === "ENABLED" &&
        item.orderEnabled,
    );
    const point = (await store.listPickupPoints(campaign.serviceAreaId)).find(
      (item) => item.id === input.pickupPointId && item.status === "ACTIVE",
    );
    const plan = await store.getDeliveryPlanByCampaign(campaign.id);
    if (
      !area ||
      !point ||
      !plan ||
      plan.pickupPointId !== point.id ||
      !isDeliveryPlanReadyForSale(plan)
    )
      throw new BusinessError(
        "VALIDATION_ERROR",
        "本团固定自提点当前不可用",
        409,
      );
    const merged = new Map<string, number>();
    for (const line of input.items)
      merged.set(line.skuId, (merged.get(line.skuId) ?? 0) + line.quantity);
    const items: OrderItem[] = [];
    for (const [skuId, quantity] of merged) {
      const item = await store.getCampaignItem(campaign.id, skuId);
      if (!item)
        throw new BusinessError(
          "RESOURCE_NOT_FOUND",
          `商品 ${skuId} 不属于当前团期`,
          404,
        );
      const available = item.sellableQuantity - item.reservedQuantity;
      if (available < quantity)
        throw new BusinessError(
          "SKU_STOCK_INSUFFICIENT",
          `${item.skuName} 可售数量不足`,
          409,
          { skuId, available },
        );
      const amountCents = multiplyMoney(item.retailPriceCents, quantity);
      items.push({
        orderLineId: null,
        skuId,
        productId: item.productId,
        name: orderItemSnapshotName(item.title, item.skuName),
        imageUrl: item.imageUrl,
        quantity,
        unitPriceCents: item.retailPriceCents,
        amountCents,
        fulfilledQuantity: 0,
        pickedUpQuantity: 0,
        exceptionQuantity: 0,
        refundedQuantity: 0,
        refundedAmountCents: moneyCents(0),
      });
    }
    const homeDelivery = input.fulfillment && this.quoteHomeDelivery(input.fulfillment);
    const totalCents = sumMoney([
      ...items.map((item) => item.amountCents),
      ...(homeDelivery ? [homeDelivery.shippingFeeCents] : []),
    ]);
    return {
      userId,
      campaignId: campaign.id,
      serviceAreaId: campaign.serviceAreaId,
      pickupPointId: point.id,
      deliveryPlanId: plan.id,
      status: "PENDING_PAYMENT",
      ...(homeDelivery ? { homeDelivery } : this.pickupAutoConfirm48h ? { pickupAutoConfirm48h: true } : {}),
      totalCents,
      items,
    };
  }
  public async create(
    userId: string,
    input: OrderRequest,
    idempotencyKey: string,
  ): Promise<Order> {
    return this.store.transaction(async (store) => {
      const fingerprint = this.fingerprint(input);
      const existing = await store.getIdempotencyForUpdate(
        userId,
        idempotencyKey,
      );
      if (existing) {
        if (existing.fingerprint !== fingerprint)
          throw new BusinessError(
            "IDEMPOTENCY_CONFLICT",
            "同一幂等键不能用于不同订单内容",
            409,
          );
        return this.getForUser(existing.orderId, userId, store);
      }
      const preview = await this.preview(userId, input, store);
      for (const item of preview.items)
        if (
          !(await store.reserveCampaignInventory(
            input.campaignId,
            item.skuId,
            item.quantity,
          ))
        )
          throw new BusinessError(
            "SKU_STOCK_INSUFFICIENT",
            `${item.name} 库存不足`,
            409,
          );
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const campaign = await this.campaigns.get(input.campaignId, store);
      const order: Order = {
        id,
        orderNo: `HT${Date.now()}${id.replaceAll("-", "").slice(0, 8).toUpperCase()}`,
        ...preview,
        createdAt,
        expiresAt: new Date(
          Math.min(Date.now() + 15 * 60_000, Date.parse(campaign.cutoffAt)),
        ).toISOString(),
        paidAt: null,
        pickedUpAt: null,
      };
      await store.saveOrder(order);
      await store.saveOrderLines(
        order.id,
        order.items.map((item) => ({
          id: randomUUID(),
          catalogSkuId: item.skuId,
          productId: item.productId,
          title: item.name,
          skuName: item.name,
          quantity: item.quantity,
          unitPriceCents: Number(item.unitPriceCents),
          amountCents: Number(item.amountCents),
        })),
      );
      await store.saveIdempotency(userId, idempotencyKey, {
        fingerprint,
        orderId: id,
      });
      return (await store.getOrder(id))!;
    });
  }
  public async createBatch(
    userId: string,
    input: MultiOrderCheckoutRequest,
    idempotencyKey: string,
  ): Promise<{ checkoutBatch: CheckoutBatch; orders: Order[] }> {
    return this.store.transaction(async (store) => {
      const fingerprint = this.fingerprint(input.expectedTotalCents === undefined ? input.groups : input);
      const existing = await store.getIdempotencyForUpdate(userId, idempotencyKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint || !existing.checkoutBatchId)
          throw new BusinessError("IDEMPOTENCY_CONFLICT", "同一幂等键不能用于不同订单内容", 409);
        const checkoutBatch = await store.getCheckoutBatchForUpdate(existing.checkoutBatchId);
        if (!checkoutBatch) throw new BusinessError("FINANCIAL_INCONSISTENT", "结算批次映射缺失", 500);
        const orders = await Promise.all(checkoutBatch.orderIds.map((id) => store.getOrder(id)));
        if (orders.some((order) => !order)) throw new BusinessError("FINANCIAL_INCONSISTENT", "结算批次子订单缺失", 500);
        return { checkoutBatch, orders: orders as Order[] };
      }

      const previews = await Promise.all(input.groups.map((group) => this.previewGroup(userId, group, store)));
      const expectedTotal = input.expectedTotalCents;
      if (expectedTotal !== undefined)
        input.groups.forEach((group, index) => {
          if (group.fulfillment) checkQuote(group.fulfillment.expectedTotalCents, previews[index]!.totalCents);
        });
      applyCombinedShipping(previews);
      const totalCents = sumMoney(previews.map((order) => order.totalCents));
      if (expectedTotal === undefined) {
        input.groups.forEach((group, index) => {
          if (group.fulfillment) checkQuote(group.fulfillment.expectedTotalCents, previews[index]!.totalCents);
        });
      } else checkQuote(expectedTotal, totalCents);
      for (const preview of previews)
        for (const item of preview.items)
          if (!(await store.reserveCampaignInventory(preview.campaignId, item.skuId, item.quantity)))
            throw new BusinessError("SKU_STOCK_INSUFFICIENT", `${item.name} 库存不足`, 409);

      const now = Date.now();
      const campaigns = await Promise.all(previews.map((preview) => this.campaigns.get(preview.campaignId, store)));
      const expiresAt = new Date(Math.min(now + 15 * 60_000, ...campaigns.map((campaign) => Date.parse(campaign.cutoffAt)))).toISOString();
      const checkoutId = randomUUID();
      const outTradeNo = `HB${now}${checkoutId.replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const orders: Order[] = [];
      for (const preview of previews) {
        const id = randomUUID();
        const order: Order = {
          id,
          orderNo: `HT${now}${id.replaceAll("-", "").slice(0, 8).toUpperCase()}`,
          ...preview,
          createdAt: new Date(now).toISOString(),
          expiresAt,
          paidAt: null,
          pickedUpAt: null,
        };
        await store.saveOrder(order);
        await store.saveOrderLines(order.id, order.items.map((item) => ({
          id: randomUUID(), catalogSkuId: item.skuId, productId: item.productId,
          title: item.name, skuName: item.name, quantity: item.quantity,
          unitPriceCents: Number(item.unitPriceCents), amountCents: Number(item.amountCents),
          imageUrl: item.imageUrl ?? null,
        })));
        orders.push((await store.getOrder(id))!);
      }
      const checkoutBatch: CheckoutBatch = {
        id: checkoutId,
        outTradeNo,
        userId,
        orderIds: orders.map((order) => order.id),
        totalCents,
        status: "PENDING_PAYMENT",
        expiresAt,
        createdAt: new Date(now).toISOString(),
      };
      await store.saveCheckoutBatch(checkoutBatch);
      await store.saveIdempotency(userId, idempotencyKey, {
        fingerprint,
        orderId: orders[0]!.id,
        checkoutBatchId: checkoutBatch.id,
      });
      return { checkoutBatch, orders };
    });
  }
  public async expirePendingOrders(limit = 100): Promise<number> {
    let expired = 0;
    for (const candidate of await this.store.listExpiredPendingOrders(
      new Date().toISOString(),
      limit,
    ))
      await this.store.transaction(async (store) => {
        const order = await store.getOrderForUpdate(candidate.id);
        if (
          !order ||
          order.status !== "PENDING_PAYMENT" ||
          Date.parse(order.expiresAt) > Date.now()
        )
          return;
        const checkoutBatch = await store.getCheckoutBatchByOrder(order.id);
        if (checkoutBatch && checkoutBatch.status !== "PAID") {
          const cancelled = await this.cancelBatchPendingOrders(store, checkoutBatch);
          expired += cancelled;
          return;
        }
        if (await this.cancelPendingOrder(store, order)) expired += 1;
      });
    return expired;
  }
  public async cancelPending(id: string, userId: string): Promise<Order> {
    return this.store.transaction(async (store) => {
      const order = await this.getForUser(id, userId, store);
      if (order.status === "CANCELLED") return order;
      if (order.status !== "PENDING_PAYMENT")
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "仅待支付订单可以直接取消",
          409,
        );
      const checkoutBatch = await store.getCheckoutBatchByOrder(order.id);
      if (checkoutBatch?.status === "PENDING_PAYMENT") {
        if (!(await this.cancelBatchPendingOrders(store, checkoutBatch)))
          throw new BusinessError("CONCURRENT_MODIFICATION", "订单状态已变化", 409);
        return (await store.getOrder(id))!;
      }
      if (!(await this.cancelPendingOrder(store, order)))
        throw new BusinessError(
          "CONCURRENT_MODIFICATION",
          "订单状态已变化，请刷新后重试",
          409,
        );
      order.status = transitionOrder(order.status, "CANCELLED");
      return order;
    });
  }
  public async getForUser(
    id: string,
    userId: string,
    store: CommerceStore = this.store,
  ): Promise<Order> {
    const order = await store.getOrder(id);
    if (!order)
      throw new BusinessError("RESOURCE_NOT_FOUND", "订单不存在", 404);
    if (order.userId !== userId)
      throw new BusinessError("FORBIDDEN", "无权查看该订单", 403);
    return order;
  }
  public async mockPay(id: string, userId: string): Promise<Order> {
    return this.store.transaction(async (store) => {
      const order = await this.getForUser(id, userId, store);
      if (order.status === "PAID_WAITING_CLOSE") return order;
      if (order.status !== "PENDING_PAYMENT")
        throw new BusinessError(
          "INVALID_STATE_TRANSITION",
          "订单当前不可支付",
          409,
        );
      const paidAt = new Date().toISOString();
      if (!(await store.markPendingOrderPaid(order.id, paidAt)))
        throw new BusinessError(
          "CONCURRENT_MODIFICATION",
          "订单状态已变化",
          409,
        );
      order.status = transitionOrder(order.status, "PAID_WAITING_CLOSE");
      order.paidAt = paidAt;
      return order;
    });
  }
  private async cancelPendingOrder(
    store: CommerceStore,
    order: Order,
  ): Promise<boolean> {
    const payment = await store.getPaymentByOrderForUpdate(order.id);
    const databaseNow = Date.parse(await store.databaseNow());
    if (order.paidAt || (payment && !["CREATED", "FAILED"].includes(payment.status)))
      throw new BusinessError("INVALID_STATE_TRANSITION", "已付款订单不能自助取消，请刷新订单", 409);
    if (payment?.initiationClaimToken && !payment.clientPayload && payment.initiationLeaseUntil && Date.parse(payment.initiationLeaseUntil) > databaseNow)
      throw new BusinessError("CONCURRENT_MODIFICATION", "支付凭据仍在创建，暂不能释放订单库存", 409);
    if (!(await store.cancelPendingOrder(order.id))) return false;
    for (const item of order.items)
      if (
        !(await store.releaseCampaignInventory(
          order.campaignId,
          item.skuId,
          item.quantity,
        ))
      )
        throw new BusinessError(
          "INVENTORY_INCONSISTENT",
          "取消订单释放库存失败",
          500,
        );
    if (payment?.status === "CREATED") {
      payment.status = "FAILED";
      payment.initiationLeaseUntil = null;
      payment.initiationClaimToken = null;
      await store.savePayment(payment);
    }
    return true;
  }
  private async cancelBatchPendingOrders(store: CommerceStore, batch: CheckoutBatch): Promise<number> {
    if (batch.status === "PAID") return 0;
    const lockedBatch = await store.getCheckoutBatchForUpdate(batch.id);
    if (!lockedBatch || lockedBatch.status === "PAID") return 0;
    const batchPayment = await store.getPaymentBatchForUpdate(lockedBatch.id);
    const databaseNow = Date.parse(await store.databaseNow());
    if (batchPayment && !["CREATED", "FAILED"].includes(batchPayment.status))
      throw new BusinessError("INVALID_STATE_TRANSITION", "已付款批次不能自助取消，请刷新订单", 409);
    if (batchPayment?.initiationClaimToken && !batchPayment.clientPayload && batchPayment.initiationLeaseUntil && Date.parse(batchPayment.initiationLeaseUntil) > databaseNow)
      throw new BusinessError("CONCURRENT_MODIFICATION", "合并支付凭据仍在创建，暂不能释放订单库存", 409);
    const orders = await Promise.all(lockedBatch.orderIds.map((id) => store.getOrderForUpdate(id)));
    if (orders.some((order) => !order || !["PENDING_PAYMENT", "CANCELLED"].includes(order.status))) return 0;
    let cancelled = 0;
    for (const order of orders as Order[]) {
      if (order.status === "CANCELLED") continue;
      if (!(await this.cancelPendingOrder(store, order)))
        throw new BusinessError("CONCURRENT_MODIFICATION", "结算批次中的订单状态已变化", 409);
      order.status = "CANCELLED";
      await store.saveOrderStatus(order);
      cancelled += 1;
    }
    lockedBatch.status = "CANCELLED";
    await store.saveCheckoutBatch(lockedBatch);
    if (batchPayment?.status === "CREATED") {
      batchPayment.status = "FAILED";
      batchPayment.initiationLeaseUntil = null;
      batchPayment.initiationClaimToken = null;
      await store.savePaymentBatch(batchPayment);
    }
    return cancelled;
  }
}
