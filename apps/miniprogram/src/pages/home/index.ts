import { api, customerErrorMessage } from '../../utils/api';
import { formatMoney } from '../../utils/format';
import { campaignProgressPercent, cutoffCountdown, estimatedArrivalText, formatChinaDateTime, isCampaignPurchasable, shouldShowFloatingCart } from '../../utils/consumer-display';
import { cartCount as readCartCount } from '../../utils/cart';
import { addCartLine, type CartSnapshot } from '../../utils/cart';
import { resolveProductImageUrl } from '../../utils/product-image';
import { loadServiceAreaContext, readServiceAreaSelection, type ServiceAreaSelection } from '../../utils/service-area';
import { loadPickupPoints, readPickupPointSelection, type PickupPointSelection } from '../../utils/pickup-point';
import { compactPickupAddress } from '../../utils/pickup-label';

interface CampaignView extends CampaignDto {
  renderKey: string;
  cutoffText: string;
  dispatchText: string;
  skuId: string;
  productTitle: string;
  skuName: string;
  origin: string;
  priceText: string;
  soldQuantity: number;
  salesQuantity: number;
  category: string;
  description: string;
  imageUrl: string | null;
  imageUrls: string[];
  arrivalText: string | null;
  unitPriceCents: number;
  stock: number;
}
interface CampaignGroupView {
  id: string;
  title: string;
  statusText: string;
  groupingModeText: string;
  cutoffText: string;
  arrivalText: string | null;
  paidQuantity: number;
  minimumQuantity: number;
  progressPercent: number;
  products: CampaignView[];
}

interface CategoryItem { value: string; label: string; icon: string; }
interface BannerView extends HomepageBannerDto { imageUrl: string; }
interface HeroCampaign { id: string; title: string; cutoffAt: string; cutoffText: string; countdownText: string; arrivalText: string | null; }
interface PickupPointCardView extends PickupPointSelection { displayAddress: string; }

const categoryIconPaths: Record<ProductCategoryDto["iconKey"], string> = {
  basket: "/assets/category-icon-basket.png",
  leaf: "/assets/category-icon-leaf.png",
  grain: "/assets/category-icon-grain.png",
  beans: "/assets/category-icon-beans.png",
  "ready-food": "/assets/category-icon-ready-food.png",
  seasoning: "/assets/category-icon-seasoning.png",
  fruit: "/assets/category-icon-fruit.png",
  tools: "/assets/category-icon-tools.png",
};
const categoryIcon = (key?: ProductCategoryDto["iconKey"] | null) =>
  key && categoryIconPaths[key] ? categoryIconPaths[key] : categoryIconPaths.basket;
const loadVersions = new WeakMap<object, number>();
const homeRefreshes = new WeakMap<object, { key: string; promise: Promise<void> }>();
const countdownTimers = new WeakMap<object, ReturnType<typeof setInterval>>();
function stopHomeCountdown(page: object): void {
  const timer = countdownTimers.get(page);
  if (timer) clearInterval(timer);
  countdownTimers.delete(page);
}

Page({
  onShareAppMessage() {
    return { title: "乡味集｜好味道，一起分享", path: "/pages/home/index" };
  },
  onShareTimeline() {
    return { title: "乡味集｜好味道，一起分享", query: "" };
  },
  data: {
    loading: true, hasLoaded: false, error: '', campaigns: [] as CampaignView[], campaignGroups: [] as CampaignGroupView[], allProducts: [] as CampaignView[], categories: [] as string[], categoryItems: [] as CategoryItem[],
    activeCategory: '全部', area: null as ServiceAreaSelection | null,pickupPoint:null as PickupPointCardView|null,
    searchQuery: '',
    deliveryText: '下单前确认固定自提点，到货时间会持续更新',
    cartCount: 0,
    banners: [] as BannerView[],
    heroCampaign: null as HeroCampaign | null,
    countdownText: '',
    statusBarHeight: 20,
    menuReserveWidth: 104,
    imageRefreshKey: 0,
    availableAreaCount: 0,
    pickupContextUnavailable: false,
  },

  onLoad() {
    if (typeof wx.showShareMenu === "function") wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });
    try {
      const info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const capsule = typeof wx.getMenuButtonBoundingClientRect === 'function' ? wx.getMenuButtonBoundingClientRect() : null;
      const reserve = capsule ? Math.max(90, info.windowWidth - capsule.left + 12) : 104;
      this.setData({ statusBarHeight: info.statusBarHeight || 20, menuReserveWidth: reserve });
    } catch { /* Keep conservative safe-area and capsule spacing on older clients. */ }
  },
  onShow() {
    stopHomeCountdown(this);
    void this.loadCampaigns();
    countdownTimers.set(this, setInterval(() => this.refreshCountdown(), 1000));
  },
  onHide() {
    loadVersions.set(this, (loadVersions.get(this) ?? 0) + 1);
    homeRefreshes.delete(this);
    stopHomeCountdown(this);
  },
  onUnload() { this.onHide(); },
  onPullDownRefresh() { void this.loadCampaigns().finally(() => wx.stopPullDownRefresh()); },
  refreshCountdown() {
    const heroCampaign = this.data.heroCampaign;
    const countdownText = heroCampaign ? cutoffCountdown(heroCampaign.cutoffAt, Date.now(), "home") : '';
    if (countdownText !== this.data.countdownText) this.setData({ countdownText });
  },

  loadCampaigns() {
    const areaId = readServiceAreaSelection()?.id ?? null;
    const pointId = readPickupPointSelection()?.id ?? null;
    const key = JSON.stringify([areaId, pointId]);
    const homeRefresh = homeRefreshes.get(this);
    if (homeRefresh?.key === key) return homeRefresh.promise;
    const sameContext = (this.data.area?.id ?? null) === areaId && (this.data.pickupPoint?.id ?? null) === pointId;
    const load = (loadVersions.get(this) ?? 0) + 1;
    loadVersions.set(this, load);
    const promise = this.fetchCampaigns(load, sameContext).finally(() => {
      if (homeRefreshes.get(this)?.promise === promise) homeRefreshes.delete(this);
    });
    homeRefreshes.set(this, { key, promise });
    return promise;
  },
  async fetchCampaigns(load: number, sameContext: boolean) {
    if (!sameContext) this.setData({ loading: true, hasLoaded: false, error: '', pickupContextUnavailable: true, campaigns: [], allProducts: [], campaignGroups: [], banners: [], heroCampaign: null, area: null, pickupPoint: null });
    else if (!this.data.hasLoaded) this.setData({ loading: true, error: '' });
    try {
      const [allCampaigns, areaContext] = await Promise.all([
        api.listCampaigns(),
        loadServiceAreaContext().catch(() => null),
      ]);
      if (load !== loadVersions.get(this) || areaContext?.selectionChanged) return;
      const selectedArea = areaContext?.selected ?? null;
      const pointContext = selectedArea ? await loadPickupPoints(selectedArea.id).catch(() => null) : null;
      if (load !== loadVersions.get(this)) return;
      const savedPoint = readPickupPointSelection();
      const selectedPoint = pointContext?.selected ?? null;
      if (savedPoint && selectedPoint?.id !== savedPoint.id && pointContext) return;
      const pickupContextUnavailable = !areaContext || Boolean(selectedArea && !pointContext);
      if (sameContext && pickupContextUnavailable && this.data.pickupPoint) {
        this.setData({ pickupContextUnavailable: true });
        return;
      }
      const eligibleCampaigns = allCampaigns.filter((campaign) =>
        isCampaignPurchasable(campaign) &&
        (!selectedArea || campaign.serviceAreaId === selectedArea.id) &&
        (!selectedPoint || campaign.deliveryPlan?.pickupPointId === selectedPoint.id));
      const bannersRequest = api.listHomepageBanners?.(selectedArea?.id).catch(() => null);
      const categoriesRequest = api.listProductCategories().catch(() => null);
      const campaigns = eligibleCampaigns
        .flatMap((campaign) => campaign.items.map((product) => ({
          ...campaign, renderKey: `${campaign.id}:${product.skuId}`, skuId: product.skuId, productTitle: product.title, description: product.description?.trim() ?? '', skuName: product.skuName, category: product.category, unitPriceCents: product.unitPriceCents, stock: product.stock,
          imageUrl: product.imageUrl, imageUrls: (product.imageUrls?.length ? product.imageUrls : product.imageUrl ? [product.imageUrl] : []).map(url => resolveProductImageUrl(url, getApp<IAppOption>().globalData.apiBaseUrl)).filter((url, index, list) => Boolean(url) && list.indexOf(url) === index).slice(0, 5), origin: product.origin, priceText: formatMoney(product.unitPriceCents), soldQuantity: product.soldQuantity, salesQuantity: product.salesQuantity ?? 0,
          cutoffText: formatChinaDateTime(campaign.cutoffAt, true), dispatchText: formatChinaDateTime(campaign.dispatchAt),
          arrivalText: estimatedArrivalText(campaign),
        })));
      const activeCampaign = eligibleCampaigns[0];
      const heroCampaign: HeroCampaign | null = activeCampaign ? {
        id: activeCampaign.id,
        title: activeCampaign.title,
        cutoffAt: activeCampaign.cutoffAt,
        cutoffText: formatChinaDateTime(activeCampaign.cutoffAt),
        countdownText: cutoffCountdown(activeCampaign.cutoffAt, Date.now(), "home"),
        arrivalText: estimatedArrivalText(activeCampaign),
      } : null;
      const first = campaigns[0];
      const deliveryText = selectedPoint && first?.deliveryPlan?.pickupPointId
        ? `截单 ${first.cutoffText} · ${first.arrivalText ?? '到货时间待定'}`
        : selectedPoint ? '本期好物正在筹备，开团后即可选购' : '请选择方便领取的固定自提点';
      const currentCartCount = readCartCount();
      const shownCategories = () => [...new Set(campaigns.map((item) => item.category))];
      const applyCategories = (configuredCategories: ProductCategoryDto[] | null) => {
        if (load !== loadVersions.get(this)) return;
        const labels = shownCategories();
        const additional = labels.filter((label) => !configuredCategories?.some((item) => item.name === label));
        const categoryItems: CategoryItem[] = [
          { value: '全部', label: '全部', icon: '/assets/category-icon-all.png' },
          ...(configuredCategories ?? []).map((item) => ({ value: item.name, label: item.name, icon: categoryIcon(item.iconKey) })),
          ...additional.map((value) => ({ value, label: value, icon: categoryIcon('basket') })),
        ];
        if (JSON.stringify(categoryItems) !== JSON.stringify(this.data.categoryItems)) this.setData({ categories: categoryItems.slice(1).map((item) => item.value), categoryItems });
      };
      const activeCategory = shownCategories().includes(this.data.activeCategory) ? this.data.activeCategory : '全部';
      const visibleProducts = this.filterProducts(campaigns, activeCategory, this.data.searchQuery);
      const productPatch = JSON.stringify(campaigns) === JSON.stringify(this.data.allProducts)
        && activeCategory === this.data.activeCategory
        ? {} : { campaigns: visibleProducts, campaignGroups: this.groupCampaigns(visibleProducts), allProducts: campaigns };
      this.setData({ hasLoaded: true, availableAreaCount: areaContext?.areas.length ?? 0, ...productPatch, activeCategory, heroCampaign, countdownText: heroCampaign?.countdownText ?? '', error: '', imageRefreshKey: this.data.imageRefreshKey + 1, area: selectedArea, pickupContextUnavailable, pickupPoint: selectedPoint ? { ...selectedPoint, displayAddress: compactPickupAddress(selectedPoint.name, selectedPoint.address) } : null, deliveryText, cartCount: shouldShowFloatingCart(currentCartCount) ? currentCartCount : 0 });
      if (!this.data.categoryItems.length) applyCategories(null);
      void categoriesRequest.then((categories) => { if (categories || !this.data.categoryItems.length) applyCategories(categories); });
      void bannersRequest?.then((banners) => {
        if (load !== loadVersions.get(this) || !banners) return;
        const next = banners.map((item) => ({ ...item, imageUrl: resolveProductImageUrl(item.imageUrl, getApp<IAppOption>().globalData.apiBaseUrl) })).filter((item) => item.imageUrl);
        if (JSON.stringify(next) !== JSON.stringify(this.data.banners)) this.setData({ banners: next });
      });
    } catch (error) {
      if (load === loadVersions.get(this)) this.setData({ error: customerErrorMessage(error, '商品加载失败，请稍后重试'), pickupContextUnavailable: true });
    } finally { if (load === loadVersions.get(this)) this.setData({ loading: false }); }
  },

  openCampaign(event: WechatMiniprogram.BaseEvent) {
    void wx.navigateTo({ url: `/pages/campaign/detail?id=${encodeURIComponent(event.currentTarget.dataset.id as string)}&skuId=${encodeURIComponent(event.currentTarget.dataset.sku as string)}` });
  },
  openInterest() { void wx.navigateTo({ url: '/pages/interest/index' }); },
  openMessages() { void wx.navigateTo({ url: '/pages/messages/index' }); },
  openOrders() { void wx.navigateTo({ url: '/pages/orders/index' }); },
  openPickup() { void wx.navigateTo({ url: '/pages/pickup-select/index' }); },
  openPickupLocation() {
    const point = this.data.pickupPoint;
    if (point?.latitude == null || point.longitude == null) {
      void wx.showToast({ title: '该自提点暂无导航', icon: 'none' });
      return;
    }
    void wx.openLocation({ latitude: point.latitude, longitude: point.longitude, name: point.name, address: point.address });
  },
  callPickupPoint() {
    const phone = this.data.pickupPoint?.contactPhone;
    if (!phone) {
      void wx.showToast({ title: '该自提点暂无电话', icon: 'none' });
      return;
    }
    void wx.makePhoneCall({ phoneNumber: phone });
  },
  openCart() { void wx.switchTab({ url: '/pages/cart/index' }); },
  openCategory() {
    wx.setStorageSync('categoryFilter', this.data.activeCategory || '全部');
    void wx.navigateTo({ url: '/pages/category/index' });
  },
  openBanner(event: WechatMiniprogram.BaseEvent) {
    const banner = this.data.banners[Number(event.currentTarget.dataset.index)] ?? this.data.banners[0];
    if (!banner) return;
    if (banner.targetType === 'CAMPAIGN' && banner.targetValue) {
      void wx.navigateTo({ url: `/pages/campaign/detail?id=${encodeURIComponent(banner.targetValue)}` });
    } else if (banner.targetType === 'CATEGORY') {
      wx.setStorageSync('categoryFilter', banner.targetValue ?? '全部');
      void wx.navigateTo({ url: '/pages/category/index' });
    }
  },
  addToCart(event: WechatMiniprogram.BaseEvent) {
    const item = this.data.allProducts.find((candidate) => candidate.renderKey === event.currentTarget.dataset.key);
    if (!item || this.data.pickupContextUnavailable || !this.data.area || !this.data.pickupPoint ||
      readServiceAreaSelection()?.id !== this.data.area.id ||
      readPickupPointSelection()?.id !== this.data.pickupPoint.id ||
      item.deliveryPlan?.pickupPointId !== this.data.pickupPoint.id || !isCampaignPurchasable(item)) return;
    const base: Omit<CartSnapshot, 'items' | 'updatedAt'> = {
      campaignId: item.id,
      campaignTitle: item.title,
      serviceAreaId: item.serviceAreaId,
      serviceAreaName: this.data.area.name,
      pickupPointId: this.data.pickupPoint.id,
      pickupPointName: this.data.pickupPoint.name,
      pickupPointAddress: this.data.pickupPoint.address,
      cutoffAt: item.cutoffAt,
      arrivalText: item.arrivalText ?? '到货时间待确认',
    };
    addCartLine(base, { skuId: item.skuId, title: item.productTitle, skuName: item.skuName, imageUrl: item.imageUrl, unitPriceCents: item.unitPriceCents, quantity: 1, maxQuantity: Math.max(1, item.stock - item.soldQuantity) });
    this.setData({ cartCount: readCartCount() });
    void wx.showToast({ title: '已加入购物车', icon: 'success' });
  },
  changeCategory(event: WechatMiniprogram.BaseEvent) {
    const activeCategory = event.currentTarget.dataset.category as string;
    const campaigns = this.filterProducts(this.data.allProducts, activeCategory, this.data.searchQuery);
    this.setData({ activeCategory, campaigns, campaignGroups: this.groupCampaigns(campaigns) });
  },
  filterProducts(products: CampaignView[], category: string, query: string): CampaignView[] {
    const normalized = query.trim().toLowerCase();
    return products.filter((item) => (category === '全部' || item.category === category) && (!normalized || `${item.title} ${item.productTitle} ${item.description} ${item.skuName} ${item.category}`.toLowerCase().includes(normalized)));
  },
  groupCampaigns(products: CampaignView[]): CampaignGroupView[] {
    const grouped = new Map<string, CampaignView[]>();
    for (const product of products) {
      const existing = grouped.get(product.id);
      if (existing) existing.push(product);
      else grouped.set(product.id, [product]);
    }
    return [...grouped.values()].flatMap((items) => {
      const campaign = items[0];
      if (!campaign) return [];
      const paidQuantity = Math.max(0, campaign.groupingMode === 'ALL_POINTS'
        ? campaign.groupPaidQuantity ?? campaign.paidQuantity ?? 0
        : campaign.paidQuantity ?? 0);
      const minimumQuantity = campaign.minTotalQuantity;
      const reachedMinimum = minimumQuantity > 0 && paidQuantity >= minimumQuantity;
      return [{
        id: campaign.id,
        title: campaign.title,
        statusText: reachedMinimum ? '已达最低件数' : '收单中',
        groupingModeText: campaign.groupingMode === 'ALL_POINTS' ? '参与点位合计成团' : '本点独立成团',
        cutoffText: campaign.cutoffText,
        arrivalText: campaign.arrivalText,
        paidQuantity,
        minimumQuantity,
        progressPercent: campaignProgressPercent(paidQuantity, minimumQuantity),
        products: items,
      }];
    });
  },
  onSearchInput(event: WechatMiniprogram.Input) {
    const searchQuery = event.detail.value;
    const campaigns = this.filterProducts(this.data.allProducts, this.data.activeCategory, searchQuery);
    this.setData({ searchQuery, campaigns, campaignGroups: this.groupCampaigns(campaigns) });
  },
  clearSearch() { const campaigns = this.filterProducts(this.data.allProducts, this.data.activeCategory, ''); this.setData({ searchQuery: '', campaigns, campaignGroups: this.groupCampaigns(campaigns) }); },
});
