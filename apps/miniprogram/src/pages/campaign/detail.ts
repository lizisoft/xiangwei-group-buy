import { api, customerAuth, customerErrorMessage } from "../../utils/api";
import { resolveProductImageUrl } from "../../utils/product-image";
import { formatMoney } from "../../utils/format";
import {
  campaignPaidQuantity,
  campaignProgressPercent,
  cutoffCountdown,
  estimatedArrivalText,
  formatChinaDateTime,
  isCampaignPurchasable,
  unformedRuleText,
} from "../../utils/consumer-display";
import {
  loadServiceAreaContext,
  type ServiceAreaSelection,
} from "../../utils/service-area";
import {
  addCartLine,
  saveCheckoutDraft,
  type CartSnapshot,
} from "../../utils/cart";
import {
  loadPickupPoints,
  readPickupPointSelection,
  type PickupPointSelection,
} from "../../utils/pickup-point";
import { PageLoadCoordinator } from "../../utils/page-load-guard";

const countdownTimers = new WeakMap<object, ReturnType<typeof setInterval>>();
const loadCoordinator = new PageLoadCoordinator();
const initialShows = new WeakSet<object>();

function deliveryCopy(plan: DeliveryPlanDto | null): {
  title: string;
  note: string;
} {
  if (!plan)
    return {
      title: "固定自提点暂未配置",
      note: "本团暂不可下单，请选择其他团期或稍后刷新",
    };
  if (plan.status === "SITE_CONFIRMED" || plan.status === "VEHICLE_BOOKED")
    return {
      title: plan.siteName ?? "固定自提点",
      note: plan.address ?? "到货时间会在订单中更新",
    };
  if (plan.status === "IN_TRANSIT")
    return {
      title: plan.siteName ?? "货物运输中",
      note: plan.address ?? "车辆已发出，到货后通知领取",
    };
  return {
    title: plan.siteName ?? "货物已到达固定自提点",
    note: plan.address ?? "请在订单中查看取货码",
  };
}

Page({
  data: {
    campaignId: "",
    skuId: "",
    campaign: null as CampaignDto | null,
    product: null as CampaignDto["items"][number] | null,
    cutoffText: "",
    quantity: 1,
    loading: true,
    error: "",
    area: null as ServiceAreaSelection | null,
    deliveryTitle: "",
    deliveryNote: "",
    total: "0.00",
    priceText: "0.00",
    soldOut: false,
    campaignSoldQuantity: 0,
    progressPercent: 0,
    countdownText: "",
    estimatedArrivalText: "",
    unformedRuleText: "",
    pickupPoint: null as PickupPointSelection | null,
    canBuy: false,
    gallery: [] as string[],
    detailImages: [] as Array<{ url: string; failed: boolean }>,
    galleryIndex: 0,
  },

  onLoad(options: Record<string, string | undefined>) {
    if (!options.id) {
      this.setData({ loading: false, error: "团期参数缺失" });
      return;
    }
    this.setData({ campaignId: options.id, skuId: options.skuId ?? "" });
    void this.loadCampaign(options.id, options.skuId);
  },

  async loadCampaign(id: string, skuId?: string) {
    const epoch = customerAuth.captureSessionEpoch();
    const loadGuard = loadCoordinator.begin(epoch);
    this.setData({ loading: true, error: "" });
    try {
      const campaign = await api.getCampaign(id);
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      const product =
        campaign.items.find((item) => item.skuId === skuId) ??
        campaign.items[0];
      if (!product) throw new Error("本团暂时没有可售商品");
      const [context, points] = await Promise.all([
        loadServiceAreaContext(campaign.serviceAreaId),
        loadPickupPoints(campaign.serviceAreaId),
      ]);
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      const delivery = deliveryCopy(campaign.deliveryPlan);
      const campaignSoldQuantity = campaignPaidQuantity(campaign);
      const pickupPoint = campaign.pickupPoint ?? points.points.find(
        (point) => point.id === campaign.deliveryPlan?.pickupPointId,
      ) ?? null;
      const arrivalText = estimatedArrivalText(campaign);
      const canBuy = isCampaignPurchasable(campaign);
      this.setData({
        campaign,
        product,
        gallery: (product.imageUrls?.length ? product.imageUrls : product.imageUrl ? [product.imageUrl] : []).map(url => resolveProductImageUrl(url, getApp<IAppOption>().globalData.apiBaseUrl)).filter(Boolean).slice(0, 5),
        galleryIndex: 0,
        detailImages: (product.detailImageUrls ?? []).slice(0, 10).map(url => ({ url: resolveProductImageUrl(url, getApp<IAppOption>().globalData.apiBaseUrl), failed: false })).filter(item => item.url),
        area: context.selected,
        deliveryTitle: delivery.title,
        deliveryNote: delivery.note,
        pickupPoint,
        soldOut: product.stock - product.soldQuantity <= 0,
        campaignSoldQuantity,
        progressPercent: Math.min(
          100,
          campaignProgressPercent(campaignSoldQuantity, campaign.minTotalQuantity),
        ),
        priceText: formatMoney(product.unitPriceCents),
        total: formatMoney(product.unitPriceCents * this.data.quantity),
        cutoffText: formatChinaDateTime(campaign.cutoffAt, true),
        countdownText: cutoffCountdown(campaign.cutoffAt),
        estimatedArrivalText: arrivalText ? `预计到货时段：${arrivalText}` : "到货时间待确认，到货后通知",
        unformedRuleText: unformedRuleText(campaign),
        canBuy,
      });
      this.startCountdown();
    } catch (error) {
      if (loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()))
        this.setData({ error: customerErrorMessage(error, "团期加载失败，请稍后重试") });
    } finally {
      if (loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()))
        this.setData({ loading: false });
    }
  },

  changeGallery(event: WechatMiniprogram.SwiperChange) { this.setData({ galleryIndex: event.detail.current }); },
  previewGallery() {
    if (this.data.gallery.length) void wx.previewImage({ current: this.data.gallery[this.data.galleryIndex] ?? this.data.gallery[0]!, urls: this.data.gallery });
  },
  detailImageFailed(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index);
    if (this.data.detailImages[index]) this.setData({ [`detailImages[${index}].failed`]: true });
  },
  retryDetailImage(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index);
    if (this.data.detailImages[index]) this.setData({ [`detailImages[${index}].failed`]: false });
  },
  retryLoad() {
    if (this.data.campaignId)
      void this.loadCampaign(this.data.campaignId, this.data.skuId || undefined);
  },

  async onShow() {
    loadCoordinator.show();
    if (!initialShows.has(this)) {
      initialShows.add(this);
      if (!this.data.campaign && !this.data.loading && this.data.campaignId)
        void this.loadCampaign(this.data.campaignId, this.data.skuId || undefined);
      if (!this.data.campaign) return;
    }
    if (!this.data.campaign) {
      if (this.data.campaignId)
        void this.loadCampaign(this.data.campaignId, this.data.skuId || undefined);
      return;
    }
    try {
      this.setData({
        area: (await loadServiceAreaContext(this.data.campaign.serviceAreaId))
          .selected,
      });
    } catch {
      this.setData({ area: null });
    }
  },

  onUnload() {
    loadCoordinator.unload();
    this.stopCountdown();
  },

  onHide() {
    loadCoordinator.hide();
    if (this.data.loading && !this.data.campaign)
      this.setData({ loading: false, error: "团期加载已中断，返回后将重新核对" });
  },

  startCountdown() {
    this.stopCountdown();
    const campaign = this.data.campaign;
    if (!campaign) return;
    const tick = () => {
      const countdownText = cutoffCountdown(campaign.cutoffAt);
      const canBuy = isCampaignPurchasable(campaign);
      this.setData({ countdownText, canBuy });
      if (!canBuy || countdownText === "已截单") this.stopCountdown();
    };
    tick();
    if (this.data.canBuy)
      countdownTimers.set(this, setInterval(tick, 1000));
  },

  stopCountdown() {
    const timer = countdownTimers.get(this);
    if (!timer) return;
    clearInterval(timer);
    countdownTimers.delete(this);
  },

  changeQuantity(event: WechatMiniprogram.BaseEvent) {
    const available = this.data.product
      ? Math.max(1, this.data.product.stock - this.data.product.soldQuantity)
      : 99;
    const quantity = Math.max(
      1,
      Math.min(
        99,
        available,
        this.data.quantity + Number(event.currentTarget.dataset.step),
      ),
    );
    this.setData({
      quantity,
      total: this.data.product
        ? formatMoney(this.data.product.unitPriceCents * quantity)
        : "0.00",
    });
  },

  goCheckout() {
    if (!this.data.canBuy || this.data.soldOut) return;
    const point = readPickupPointSelection();
    if (
      !point ||
      point.id !== this.data.campaign?.deliveryPlan?.pickupPointId
    ) {
      this.openPickup();
      return;
    }
    if (!this.data.campaign || !this.data.product || !this.data.area) {
      void wx.showToast({ title: "请先选择本团收货区域", icon: "none" });
      return;
    }
    const draft = this.buildDraft();
    if (!draft) return;
    saveCheckoutDraft(draft);
    void wx.navigateTo({ url: "/pages/checkout/index" });
  },
  openPickup() {
    if (this.data.campaign)
      void wx.navigateTo({
        url: `/pages/pickup-select/index?campaignId=${encodeURIComponent(this.data.campaign.id)}&serviceAreaId=${encodeURIComponent(this.data.campaign.serviceAreaId)}`,
      });
  },

  openLocation() {
    const point = this.data.pickupPoint;
    if (point?.latitude == null || point.longitude == null) {
      void wx.showToast({ title: "该自提点暂未配置导航坐标", icon: "none" });
      return;
    }
    void wx.openLocation({
      latitude: point.latitude,
      longitude: point.longitude,
      name: point.name,
      address: point.address,
    });
  },

  callPickupPoint() {
    const phone = this.data.pickupPoint?.contactPhone;
    if (!phone) {
      void wx.showToast({ title: "该自提点暂未配置联系电话", icon: "none" });
      return;
    }
    void wx.makePhoneCall({ phoneNumber: phone });
  },

  buildDraft(): CartSnapshot | null {
    const { campaign, product, area, quantity } = this.data;
    const point = readPickupPointSelection();
    if (
      !campaign ||
      !product ||
      !area ||
      !point ||
      point.id !== campaign.deliveryPlan?.pickupPointId
    )
      return null;
    return {
      source: "buyNow",
      campaignId: campaign.id,
      campaignTitle: campaign.title,
      serviceAreaId: area.id,
      serviceAreaName: area.name,
      pickupPointId: point.id,
      pickupPointName: point.name,
      pickupPointAddress: point.address,
      cutoffAt: campaign.cutoffAt,
      arrivalText: estimatedArrivalText(campaign) ?? "到货时间待确认",
      updatedAt: Date.now(),
      items: [
        {
          skuId: product.skuId,
          title: product.title,
          skuName: product.skuName,
          imageUrl: product.imageUrl,
          unitPriceCents: product.unitPriceCents,
          quantity,
          maxQuantity: Math.max(0, product.stock - product.soldQuantity),
        },
      ],
    };
  },

  async addToCart() {
    const draft = this.buildDraft();
    if (!draft || this.data.soldOut || !this.data.canBuy) return;
    addCartLine(
      {
        source: "cart",
        campaignId: draft.campaignId,
        campaignTitle: draft.campaignTitle,
        serviceAreaId: draft.serviceAreaId,
        serviceAreaName: draft.serviceAreaName,
        pickupPointId: draft.pickupPointId,
        pickupPointName: draft.pickupPointName,
        pickupPointAddress: draft.pickupPointAddress,
        ...(draft.cutoffAt ? { cutoffAt: draft.cutoffAt } : {}),
        ...(draft.arrivalText ? { arrivalText: draft.arrivalText } : {}),
      },
      draft.items[0]!,
    );
    void wx.showToast({ title: "已加入购物车", icon: "success" });
  },
});
