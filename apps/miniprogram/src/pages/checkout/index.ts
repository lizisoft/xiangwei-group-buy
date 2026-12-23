import { showAppModal } from "../../utils/app-modal";
import { api, AuthExpiredError, ConsumerApiError, customerAuth, customerErrorMessage } from "../../utils/api";
import {
  ensureCheckoutIdempotencyKey,
  ensureMultiCheckoutIdempotencyKey,
  cartGroupKey,
  captureCartGroupVersions,
  readMultiCheckoutDraft,
  readCheckoutDraft,
  saveCheckoutDraft,
  saveMultiCheckoutDraft,
  type CartLine,
  type CartSnapshot,
} from "../../utils/cart";
import { formatMoney } from "../../utils/format";
import { estimatedArrivalText, formatChinaDateTime, isCampaignPurchasable, unformedRuleText } from "../../utils/consumer-display";
import { payOrder, payOrderCheckout } from "../../utils/payment";
import { openPaymentResult, savePaymentResultContext } from "../../utils/payment-result-context";
import {
  loadServiceAreaContext,
  readServiceAreaSelection,
  type ServiceAreaSelection,
} from "../../utils/service-area";
import {
  loadPickupPoints,
  readPickupPointSelection,
  type PickupPointSelection,
} from "../../utils/pickup-point";
import { navigateToCustomerLogin } from "../../utils/auth-navigation";
import { PageLoadCoordinator } from "../../utils/page-load-guard";
import { PageActionCoordinator, isOwnedAuthExpiry } from "../../utils/page-action-coordinator";

function omitProperties<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy as Omit<T, K>;
}

const loadCoordinator = new PageLoadCoordinator();
const actionCoordinator = new PageActionCoordinator();
type CheckoutMode = "single" | "multi";
const verified = new WeakMap<object, string>();
const homeAddressSession = new WeakMap<object, number>();
const blankAddress: HomeDeliveryAddressDto = { regionCode: "", recipient: "", phone: "", addressLine: "" };
const lineSubtotal = (items: readonly CartLine[]) => items.reduce((total, item) => total + item.unitPriceCents * item.quantity, 0);

// A repeat attempt with the same chosen method, address and quote keeps the
// cart's original idempotency scope without storing the recipient details.
function checkoutRequestKey(key: string, requests: readonly CheckoutOrderInput[]) {
  if (!requests.some((request) => request.fulfillment)) return key;
  let hash = 2166136261;
  for (const byte of JSON.stringify([key, requests])) hash = Math.imul(hash ^ byte.charCodeAt(0), 16777619);
  return `${key}-home-${(hash >>> 0).toString(36)}`;
}

function checkoutScope(mode: CheckoutMode): string {
  const draft = mode === "multi" ? readMultiCheckoutDraft() : readCheckoutDraft();
  return JSON.stringify([customerAuth.captureSessionEpoch(), customerAuth.isLoggedIn(), mode, draft,
    ...(mode === "single" ? [readServiceAreaSelection()?.id, readPickupPointSelection()?.id] : []),
  ]);
}


interface CheckoutLine extends CartLine {
  priceText: string;
  amountText: string;
}

function buildValidatedCheckoutLines(
  campaign: CampaignDto,
  draftItems: readonly CartLine[],
): CheckoutLine[] {
  return draftItems.map((line) => {
    const current = campaign.items.find((item) => item.skuId === line.skuId);
    if (!current) throw new Error(`${line.title} 已不在本团销售`);
    const available = current.stock - current.soldQuantity;
    if (available < line.quantity)
      throw new Error(
        `${current.title} 仅剩 ${available} 件，请返回购物车调整数量`,
      );
    return {
      ...line,
      title: current.title,
      skuName: current.skuName,
      imageUrl: current.imageUrl,
      unitPriceCents: current.unitPriceCents,
      maxQuantity: available,
      priceText: formatMoney(current.unitPriceCents),
      amountText: formatMoney(current.unitPriceCents * line.quantity),
    };
  });
}
interface CheckoutGroupView extends CartSnapshot {
  groupKey: string;
  items: CheckoutLine[];
  total: string;
  itemCount: number;
  arrivalText: string;
  cutoffText: string;
  priceChanged: boolean;
  minimumQuantity: number;
  failureRuleText: string;
}
function checkoutArrivalCopy(plan: DeliveryPlanDto | null, arrivalText: string): string {
  if (!plan) return "本团暂不可下单，请刷新或选择其他团期";
  return arrivalText ? `预计到货：${arrivalText}` : "到货时间待定";
}

Page({
  data: {
    mode: "single" as "single" | "multi",
    groups: [] as CheckoutGroupView[],
    draft: null as CartSnapshot | null,
    items: [] as CheckoutLine[],
    total: "0.00",
    submitting: false,
    loading: true,
    hasSummary: false,
    error: "",
    area: null as ServiceAreaSelection | null,
    pickupPoint: null as PickupPointSelection | null,
    pickupPointConfirmed: false,
    deliveryNote: "",
    fulfillmentMethod: "PICKUP" as "PICKUP" | "HOME",
    homeOptions: [] as HomeDeliveryOptionDto[],
    homeOptionsLoading: false,
    homeOptionsError: "",
    homeAddress: { ...blankAddress },
    homeOption: null as HomeDeliveryOptionDto | null,
    unformedRuleText: "",
  },
  onLoad(options: Record<string, string | undefined>) {
    this.setData({ mode: options.source === "multi" ? "multi" : "single" });
  },
  onShow() {
    loadCoordinator.show();
    actionCoordinator.activate();
    this.setData({ submitting: false });
    this.syncAddressSession();
    void this.loadCheckout();
  },
  async loadCheckout() {
    const loadGuard = loadCoordinator.begin(customerAuth.captureSessionEpoch());
    const scope = checkoutScope(this.data.mode);
    const keepSummary = this.data.hasSummary && verified.get(this) === scope;
    this.setData({ loading: true, error: "", hasSummary: keepSummary });
    if (!keepSummary) {
      verified.delete(this);
      this.setData({ groups: [], draft: null, items: [], area: null, pickupPoint: null, total: "0.00" });
    }
    if (this.data.mode === "multi") return this.loadMultiCheckout(loadGuard, scope);

    const draft = readCheckoutDraft();
    if (!draft) {
      this.setData({
        loading: false,
        error: "结算商品已失效，请返回购物车重新选择",
      });
      return;
    }
    try {
      const campaign = await api.getCampaign(draft.campaignId);
      if (!isCampaignPurchasable(campaign))
        throw new Error("本团已截单或预计到货时间尚未配置，暂时不能结算");
      const context = await loadServiceAreaContext(campaign.serviceAreaId);
      const points = await loadPickupPoints(campaign.serviceAreaId);
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      const pickupPoint = points.points.find((point) =>
        point.id === campaign.deliveryPlan?.pickupPointId && point.status === "ACTIVE",
      );
      const area = context.areas.find((value) => value.id === campaign.serviceAreaId);
      if (!area || !pickupPoint) throw new Error("这个团期暂不可结算");
      const items = buildValidatedCheckoutLines(campaign, draft.items);
      if (
        draft.serviceAreaId !== area.id ||
        draft.pickupPointId !== pickupPoint.id
      ) {
        throw new Error("购物车的收货区域或自提点已变更，请返回购物车重新选择");
      }
      const refreshed = {
        ...draft,
        items: items.map((item) => ({
          skuId: item.skuId,
          title: item.title,
          skuName: item.skuName,
          imageUrl: item.imageUrl,
          unitPriceCents: item.unitPriceCents,
          quantity: item.quantity,
          maxQuantity: item.maxQuantity,
        })),
        updatedAt: Date.now(),
      };
      // The checkout draft is local user-selected state.  Campaign, area and
      // fixed pickup-point facts are public, so a valid guest checkout must
      // render them too.  The load guard still prevents a late response from
      // overwriting a newer identity or load generation.
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      if (!this.checkScope(scope)) return;
      saveCheckoutDraft(refreshed);
      verified.set(this, checkoutScope(this.data.mode));
      const arrivalText = estimatedArrivalText(campaign) ?? "";
      const deliveryNote = checkoutArrivalCopy(campaign.deliveryPlan, arrivalText);
      this.setData({
        hasSummary: true,
        draft: refreshed,
        items,
        area,
        pickupPoint,
        pickupPointConfirmed: readPickupPointSelection()?.id === pickupPoint.id,
        deliveryNote,
        unformedRuleText: unformedRuleText(campaign),
        total: formatMoney(
          items.reduce(
            (sum, item) => sum + item.unitPriceCents * item.quantity,
            0,
          ),
        ),
      });
    } catch (error) {
      const ownExpiry = loadCoordinator.isLive(loadGuard) && error instanceof AuthExpiredError &&
        error.sessionWasCleared &&
        error.requestEpoch === loadGuard.epoch &&
        customerAuth.captureSessionEpoch() === loadGuard.epoch + 1;
      if (!ownExpiry && !loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      this.verificationFailed(scope, error);
    } finally {
      if (loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) this.setData({ loading: false });
      else if (loadCoordinator.isLive(loadGuard)) this.checkScope(scope);
    }
  },
  async loadMultiCheckout(loadGuard: ReturnType<typeof loadCoordinator.begin>, scope: string) {
    const draft = readMultiCheckoutDraft();
    if (!draft) {
      this.setData({ loading: false, error: "结算商品已失效，请返回购物车重新选择" });
      return;
    }
    try {
      const groups = await Promise.all(draft.groups.map(async (group): Promise<CheckoutGroupView> => {
        const [campaign, areas, points] = await Promise.all([
          api.getCampaign(group.campaignId),
          api.listServiceAreas(),
          api.listPickupPoints(group.serviceAreaId),
        ]);
        if (!isCampaignPurchasable(campaign)) throw new Error(`“${group.campaignTitle}”已截单或暂不可下单`);
        const area = areas.find((value) => value.id === group.serviceAreaId && value.orderEnabled);
        const point = points.find((value) => value.id === group.pickupPointId && value.status === "ACTIVE");
        if (!area || campaign.serviceAreaId !== group.serviceAreaId) throw new Error(`“${group.campaignTitle}”的收货区域已不可用`);
        if (!point || campaign.deliveryPlan?.pickupPointId !== point.id) throw new Error(`“${group.campaignTitle}”的固定自提点已不可用`);
        const items = buildValidatedCheckoutLines(campaign, group.items);
        const priceChanged = items.some((item) => group.items.find((line) => line.skuId === item.skuId)?.unitPriceCents !== item.unitPriceCents);
        const updated: CartSnapshot = {
          ...group,
          campaignTitle: campaign.title,
          serviceAreaName: area.name,
          pickupPointName: point.name,
          pickupPointAddress: point.address,
          cutoffAt: campaign.cutoffAt,
          arrivalText: estimatedArrivalText(campaign) ?? "到货时间待确认",
          items: items.map((item) => omitProperties(item, "priceText", "amountText")),
          updatedAt: Date.now(),
        };
        return {
          ...updated,
          groupKey: cartGroupKey(updated),
          items,
          total: formatMoney(items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0)),
          itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
          arrivalText: updated.arrivalText ?? "到货时间待确认",
          cutoffText: formatChinaDateTime(campaign.cutoffAt, true),
          priceChanged,
          minimumQuantity: campaign.minTotalQuantity,
          failureRuleText: unformedRuleText(campaign),
        };
      }));
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      if (!this.checkScope(scope)) return;
      saveMultiCheckoutDraft(
        groups.map((group) => omitProperties(group, "groupKey", "total", "itemCount", "cutoffText", "priceChanged", "minimumQuantity", "failureRuleText")),
        draft.idempotencyKey,
        draft.sourceCartGroups ?? [],
      );
      verified.set(this, checkoutScope(this.data.mode));
      this.setData({
        hasSummary: true,
        groups,
        total: formatMoney(groups.reduce((sum, group) => sum + group.items.reduce((itemSum, item) => itemSum + item.unitPriceCents * item.quantity, 0), 0)),
        loading: false,
        error: "",
      });
    } catch (error) {
      const ownExpiry = loadCoordinator.isLive(loadGuard) && error instanceof AuthExpiredError && error.sessionWasCleared && error.requestEpoch === loadGuard.epoch && customerAuth.captureSessionEpoch() === loadGuard.epoch + 1;
      if (!ownExpiry && !loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      this.verificationFailed(scope, error);
    } finally {
      if (loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) this.setData({ loading: false });
      else if (loadCoordinator.isLive(loadGuard)) this.checkScope(scope);
    }
  },
  checkScope(scope: string) {
    if (checkoutScope(this.data.mode) === scope) return true;
    verified.delete(this);
    this.setData({ hasSummary: false, groups: [], draft: null, items: [], area: null, pickupPoint: null, total: "0.00", loading: false, error: "结算内容已变更，请重新核对" });
    return false;
  },
  verificationFailed(scope: string, error: unknown) {
    if (!this.checkScope(scope)) return;
    this.setData({ error: customerErrorMessage(error, "结算信息加载失败，请稍后重试") });
  },
  canSubmitVerified() {
    const scope = verified.get(this);
    return !this.data.loading && !this.data.error && this.data.hasSummary &&
      Boolean(scope && this.checkScope(scope));
  },
  onHide() { loadCoordinator.hide(); actionCoordinator.invalidate(); },
  onUnload() {
    loadCoordinator.unload();
    actionCoordinator.invalidate();
    homeAddressSession.delete(this);
    this.resetHomeAddress();
  },
  resetHomeAddress() {
    this.setData({ fulfillmentMethod: "PICKUP", homeAddress: { ...blankAddress },
      homeOptions: [], homeOptionsLoading: false, homeOptionsError: "", homeOption: null });
  },
  syncAddressSession() {
    const epoch = customerAuth.captureSessionEpoch();
    if (homeAddressSession.get(this) === epoch) return;
    homeAddressSession.set(this, epoch);
    this.resetHomeAddress();
  },
  openPickup() {
    if (this.data.draft)
    void wx.navigateTo({
        url: `/pages/pickup-select/index?campaignId=${encodeURIComponent(this.data.draft.campaignId)}&serviceAreaId=${encodeURIComponent(this.data.draft.serviceAreaId)}`,
    });
  },
  backToCart() {
    if (this.data.submitting) return;
    void wx.switchTab({ url: "/pages/cart/index" });
  },
  async chooseFulfillment(event: WechatMiniprogram.TouchEvent) {
    this.syncAddressSession();
    const method = event.currentTarget.dataset.method;
    if (this.data.submitting || (method !== "PICKUP" && method !== "HOME")) return;
    this.setData({ fulfillmentMethod: method });
    if (method !== "HOME" || this.data.homeOptionsLoading) return;
    if (!customerAuth.isLoggedIn()) {
      navigateToCustomerLogin("checkout", this.data.mode === "multi" ? "/pages/checkout/index?source=multi" :
        `/pages/checkout/index?campaignId=${encodeURIComponent(this.data.draft?.campaignId ?? "")}`, "submit-order");
      return;
    }
    const session = customerAuth.captureSessionEpoch();
    this.setData({ homeOptionsLoading: true, homeOptionsError: "", homeOption: null });
    try {
      const options = await api.getHomeDeliveryOptions();
      if (homeAddressSession.get(this) !== session || session !== customerAuth.captureSessionEpoch()) return;
      this.setData({
        homeOptions: options,
        homeOption: options.find((option) => option.regionCode === this.data.homeAddress.regionCode) ?? null,
        homeOptionsError: options.length ? "" : "当前暂无配送到家的地区",
      });
    } catch (error) {
      if (homeAddressSession.get(this) === session && session === customerAuth.captureSessionEpoch())
        this.setData({ homeOptionsError: customerErrorMessage(error, "无法读取运费，请重试") });
    } finally {
      if (homeAddressSession.get(this) === session && session === customerAuth.captureSessionEpoch())
        this.setData({ homeOptionsLoading: false });
      else if (homeAddressSession.has(this)) this.syncAddressSession();
    }
  },
  chooseHomeRegion(event: WechatMiniprogram.PickerChange) {
    const option = this.data.homeOptions[Number(event.detail.value)];
    if (!option || this.data.submitting) return;
    this.setData({ homeOption: option, "homeAddress.regionCode": option.regionCode });
  },
  editHomeAddress(event: WechatMiniprogram.Input) {
    const field = event.currentTarget.dataset.field;
    if (this.data.submitting || !["recipient", "phone", "addressLine"].includes(field)) return;
    this.setData({ [`homeAddress.${field}`]: event.detail.value });
  },
  checkoutFulfillment(items: readonly CartLine[]): CheckoutOrderInput["fulfillment"] {
    if (this.data.fulfillmentMethod === "HOME" && homeAddressSession.get(this) !== customerAuth.captureSessionEpoch()) {
      this.syncAddressSession();
      throw new Error("登录状态已更新，请重新核对收货信息");
    }
    if (this.data.fulfillmentMethod !== "HOME") return undefined;
    const { homeOption, homeAddress } = this.data;
    const address = {
      ...homeAddress,
      recipient: homeAddress.recipient.trim(),
      phone: homeAddress.phone.trim(),
      addressLine: homeAddress.addressLine.trim(),
    };
    if (!homeOption || homeOption.regionCode !== address.regionCode) throw new Error("请选择配送地区");
    if (!address.recipient) throw new Error("请填写收件人");
    if (!/^1[3-9][0-9]{9}$/.test(address.phone)) throw new Error("请填写有效的 11 位手机号码");
    if (address.addressLine.length < 4) throw new Error("请填写街道、楼栋及门牌号");
    return { method: "HOME", address, expectedTotalCents: lineSubtotal(items) + homeOption.shippingFeeCents };
  },
  async submitMultiOrder() {
    const draft = readMultiCheckoutDraft();
    const groups = this.data.groups;
    if (this.data.submitting || !this.canSubmitVerified() || !draft || !groups.length) return;
    if (!customerAuth.isLoggedIn()) {
      navigateToCustomerLogin("checkout", "/pages/checkout/index?source=multi", "submit-order");
      return;
    }
    const action = actionCoordinator.begin(customerAuth.captureSessionEpoch());
    const currentAction = () => actionCoordinator.isCurrent(action, customerAuth.captureSessionEpoch()) && customerAuth.isLoggedIn();
    if (!currentAction()) return;
    this.setData({ submitting: true });
    let created: Awaited<ReturnType<typeof api.createOrderCheckout>> | null = null;
    const cartGroups = groups.map((group) => omitProperties(group, "groupKey", "total", "itemCount", "cutoffText", "priceChanged", "minimumQuantity", "failureRuleText"));
    const expectedCartGroups = draft.sourceCartGroups ?? [];
    try {
      const keyedDraft = ensureMultiCheckoutIdempotencyKey({ ...draft, groups: cartGroups });
      verified.set(this, checkoutScope(this.data.mode));
      const requests = groups.map((group) => {
        const fulfillment = this.checkoutFulfillment(group.items);
        return {
          campaignId: group.campaignId,
          serviceAreaId: group.serviceAreaId,
          pickupPointId: group.pickupPointId,
          items: group.items.map((item) => ({ skuId: item.skuId, quantity: item.quantity })),
          ...(fulfillment ? { fulfillment } : {}),
        };
      });
      const merchandiseTotal = groups.reduce((sum, group) => sum + lineSubtotal(group.items), 0);
      const shipsHome = this.data.fulfillmentMethod === "HOME";
      const shippingFee = shipsHome ? this.data.homeOption!.shippingFeeCents : 0;
      const expectedTotal = merchandiseTotal + shippingFee;
      if (!Number.isSafeInteger(expectedTotal)) throw new Error("本次结算金额超出范围，请拆分下单");
      const requestKey = checkoutRequestKey(keyedDraft.idempotencyKey!, requests);
      const result = await api.createOrderCheckout(requests, requestKey, shipsHome ? expectedTotal : undefined);
      created = result;
      if (!currentAction()) return;
      if (result.checkoutBatch.status === "PAID") {
        savePaymentResultContext("checkout", result.checkoutBatch.id, {
          idempotencyKey: keyedDraft.idempotencyKey!,
          cartGroups: expectedCartGroups,
        });
        openPaymentResult("checkout", result.checkoutBatch.id, "returned");
        return;
      }
      if (result.checkoutBatch.status !== "PENDING_PAYMENT" || Date.parse(result.checkoutBatch.expiresAt) <= Date.now()) {
        saveMultiCheckoutDraft(cartGroups, undefined, expectedCartGroups);
        await showAppModal({ title: "本次结算已失效", content: "订单已关闭，库存已释放。请核对购物车后重新结算。", showCancel: false });
        if (currentAction()) await this.loadCheckout();
        return;
      }
      let assignedShipping = 0;
      const matches = result.orders.length === groups.length && groups.every((group, index) => {
        const order = result.orders.find((value) => value.campaignId === group.campaignId && value.pickupPointId === group.pickupPointId);
        if (!order || order.serviceAreaId !== group.serviceAreaId || order.status !== "PENDING_PAYMENT") return false;
        const expected = new Map(group.items.map((item) => [item.skuId, item]));
        if (order.items.length !== expected.size) return false;
        const linesMatch = order.items.every((line) => {
          const current = expected.get(line.skuId);
          return Boolean(current && line.quantity === current.quantity && Number(line.unitPriceCents) === current.unitPriceCents && Number(line.amountCents) === current.unitPriceCents * current.quantity);
        });
        const requested = requests[index]?.fulfillment;
        const portion = order.homeDelivery?.shippingFeeCents ?? 0;
        if (!Number.isSafeInteger(portion) || portion < 0 || portion > shippingFee)
          return false;
        assignedShipping += portion;
        return linesMatch && Boolean(order.homeDelivery) === Boolean(requested) &&
          Number(order.totalCents) === lineSubtotal(group.items) + portion;
      });
      if (!matches || assignedShipping !== shippingFee || Number(result.checkoutBatch.totalCents) !== expectedTotal) {
        const firstOrder = result.orders[0];
        if (firstOrder) await api.cancelOrder(firstOrder.id);
        saveMultiCheckoutDraft(cartGroups, undefined, expectedCartGroups);
        await showAppModal({ title: "价格或库存刚刚变化", content: "本批订单已取消，未扣款。请核对各组金额后再付款。", showCancel: false });
        if (currentAction()) await this.loadCheckout();
        return;
      }
      savePaymentResultContext("checkout", result.checkoutBatch.id, {
        idempotencyKey: keyedDraft.idempotencyKey!,
        cartGroups: expectedCartGroups,
      });
      const outcome = await payOrderCheckout(result.checkoutBatch.id, currentAction);
      if (!currentAction()) return;
      openPaymentResult("checkout", result.checkoutBatch.id, outcome);
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        if (!isOwnedAuthExpiry(error, action, customerAuth.captureSessionEpoch()) || !actionCoordinator.isActive(action)) return;
        navigateToCustomerLogin("checkout", "/pages/checkout/index?source=multi", "submit-order");
        return;
      }
      if (!currentAction()) return;
      const message = created
        ? "订单已创建但支付未完成，购物车商品仍保留。可稍后在订单列表继续支付，或返回购物车取消整组订单。"
        : customerErrorMessage(error, "核对或创建订单失败，请刷新后重试");
      const result = await showAppModal({ title: created ? "订单已保留，暂未支付" : "暂时无法结算", content: message, showCancel: Boolean(created), cancelText: "留在此页", confirmText: created ? "查看订单" : "知道了" });
      if (created && result.confirm && currentAction()) void wx.redirectTo({ url: "/pages/orders/index" });
    } finally {
      if (actionCoordinator.isActive(action)) this.setData({ submitting: false });
    }
  },
  async submitOrder() {
    if (this.data.mode === "multi") return this.submitMultiOrder();
    const { draft, area, pickupPoint, items } = this.data;
    if (
      this.data.submitting ||
      !this.canSubmitVerified() ||
      !draft ||
      !area ||
      !pickupPoint ||
      (this.data.fulfillmentMethod === "PICKUP" && !this.data.pickupPointConfirmed) ||
      !items.length
    )
      return;
    if (!customerAuth.isLoggedIn()) {
      navigateToCustomerLogin(
        "checkout",
        `/pages/checkout/index?campaignId=${encodeURIComponent(this.data.draft?.campaignId ?? "")}`,
        "submit-order",
      );
      return;
    }
    const action = actionCoordinator.begin(customerAuth.captureSessionEpoch());
    const currentAction = () => actionCoordinator.isCurrent(action, customerAuth.captureSessionEpoch()) && customerAuth.isLoggedIn();
    if (!currentAction()) return;
    this.setData({ submitting: true });
    let createdOrderId: string | null = null;
    try {
      // Save the key before the request. If the network loses the response, the next tap
      // returns this same order instead of creating and reserving stock for a second one.
      if (!currentAction()) return;
      const submissionDraft = ensureCheckoutIdempotencyKey(draft);
      if (!currentAction()) return;
      verified.set(this, checkoutScope(this.data.mode));
      this.setData({ draft: submissionDraft });
      const expectedCartGroups = submissionDraft.source === "cart"
        ? captureCartGroupVersions([submissionDraft])
        : [];
      const fulfillment = this.checkoutFulfillment(items);
      const request = {
        campaignId: submissionDraft.campaignId,
        serviceAreaId: area.id,
        pickupPointId: pickupPoint.id,
        items: items.map((item) => ({ skuId: item.skuId, quantity: item.quantity })),
        ...(fulfillment ? { fulfillment } : {}),
      };
      const requestKey = checkoutRequestKey(submissionDraft.orderIdempotencyKey!, [request]);
      const order = await api.createOrder(request, requestKey);
      createdOrderId = order.id;
      if (!currentAction()) return;
      if (fulfillment && (Number(order.totalCents) !== fulfillment.expectedTotalCents || !order.homeDelivery))
        throw new Error("结算金额或配送方式已变化，请从订单详情核对后再付款");
      savePaymentResultContext("order", order.id, {
        idempotencyKey: submissionDraft.orderIdempotencyKey!,
        cartGroups: expectedCartGroups,
      });
      const outcome = await payOrder(order.id, currentAction);
      if (!currentAction()) return;
      openPaymentResult("order", order.id, outcome);
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        if (!isOwnedAuthExpiry(error, action, customerAuth.captureSessionEpoch()) || !actionCoordinator.isActive(action)) return;
        navigateToCustomerLogin(
          "checkout",
          `/pages/checkout/index?campaignId=${encodeURIComponent(this.data.draft?.campaignId ?? "")}`,
          "submit-order",
        );
        return;
      }
      if (!currentAction()) return;
      if (createdOrderId) {
        const result = await showAppModal({
          title: "订单已创建，支付暂未完成",
          content: "订单已保留，支付可以稍后在订单详情继续完成。",
          showCancel: true,
          cancelText: "稍后处理",
          confirmText: "查看订单",
        });
        if (!currentAction()) return;
        if (result.confirm)
          void wx.redirectTo({
            url: `/pages/order-detail/index?id=${encodeURIComponent(createdOrderId)}`,
          });
        return;
      }
      void showAppModal({
        title: "订单提交失败",
        content: error instanceof ConsumerApiError && error.code === "BUYER_NOT_ENABLED"
          ? customerErrorMessage(error)
          : this.data.fulfillmentMethod === "HOME" ? customerErrorMessage(error, "请核对配送信息后重试") : "订单提交失败，请稍后重试。",
        showCancel: false,
      });
    } finally {
      if (currentAction()) this.setData({ submitting: false });
    }
  },
});
