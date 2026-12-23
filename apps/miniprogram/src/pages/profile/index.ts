import { showAppModal } from "../../utils/app-modal";
import { api, AuthExpiredError, copyLatestRequestId, customerAuth, customerErrorMessage, getLatestRequestId } from "../../utils/api";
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
import { PageActionCoordinator } from "../../utils/page-action-coordinator";
import { compactPickupAddress } from "../../utils/pickup-label";
import { isAfterSaleOrder } from "../../utils/consumer-display";

interface OrderCounts {
  pending: number;
  active: number;
  ready: number;
  done: number;
  afterSale: number;
}
const loadCoordinator = new PageLoadCoordinator();
const areaCoordinator = new PageLoadCoordinator();
const actionCoordinator = new PageActionCoordinator();
const summaryEpoch = new WeakMap<object, number>();
const emptySummary = {
  userName: "微信用户",
  phoneNumber: "",
  orderTotal: 0,
  counts: { pending: 0, active: 0, ready: 0, done: 0, afterSale: 0 } as OrderCounts,
  hasSummary: false,
};
interface PickupPointCardView extends PickupPointSelection { displayAddress: string; }

Page({
  data: {
    hasSummary: false,
    error: "",
    userName: "微信用户",
    phoneNumber: "",
    loggedIn: false,
    wechatMode: false,
    area: null as ServiceAreaSelection | null,
    pickupPoint: null as PickupPointCardView | null,
    areaError: "",
    latestRequestId: "",
    orderTotal: 0,
    counts: { pending: 0, active: 0, ready: 0, done: 0, afterSale: 0 } as OrderCounts,
  },
  onShow() {
    loadCoordinator.show();
    areaCoordinator.show();
    actionCoordinator.activate();
    const latestRequestId = getLatestRequestId() ?? "";
    if (latestRequestId !== this.data.latestRequestId) this.setData({ latestRequestId });
    void this.loadSummary();
    void this.loadArea();
  },
  async loadArea() {
    const loadGuard = areaCoordinator.begin(customerAuth.captureSessionEpoch());
    const areaId = readServiceAreaSelection()?.id;
    const pointId = readPickupPointSelection()?.id;
    if (areaId !== this.data.area?.id || pointId !== this.data.pickupPoint?.id)
      this.setData({ area: null, pickupPoint: null, areaError: "" });
    try {
      const context = await loadServiceAreaContext();
      if (!areaCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()) || context.selectionChanged) return;
      const pointContext = context.selected
        ? await loadPickupPoints(context.selected.id)
        : { points: [], selected: null };
      if (!areaCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      const pickupPoint = pointContext.selected ? { ...pointContext.selected, displayAddress: compactPickupAddress(pointContext.selected.name, pointContext.selected.address) } : null;
      const patch = {
        ...(JSON.stringify(context.selected) !== JSON.stringify(this.data.area) ? { area: context.selected } : {}),
        ...(JSON.stringify(pickupPoint) !== JSON.stringify(this.data.pickupPoint) ? { pickupPoint } : {}),
        ...(this.data.areaError ? { areaError: "" } : {}),
      };
      if (Object.keys(patch).length) this.setData(patch);
    } catch (error) {
      if (areaCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()))
        this.setData({
          areaError: customerErrorMessage(error, "收货区域加载失败，请稍后重试"),
        });
    }
  },
  async loadSummary() {
    const loadGuard = loadCoordinator.begin(customerAuth.captureSessionEpoch());
    const loggedIn = customerAuth.isLoggedIn();
    const wechatMode = customerAuth.isWechatMode();
    if (!loggedIn || !this.data.loggedIn || summaryEpoch.get(this) !== loadGuard.epoch) {
      this.setData({ ...emptySummary, error: "", loggedIn, wechatMode });
      summaryEpoch.set(this, loadGuard.epoch);
    }
    if (!loggedIn) return;
    try {
      const [orders, profileResult] = await Promise.all([
        api.listOrders(),
        api.getMyProfile().then(
          (profile) => ({ profile, error: "" }),
          (error: unknown) => {
            if (error instanceof AuthExpiredError) throw error;
            return { profile: null, error: customerErrorMessage(error, "个人资料加载失败，请稍后重试") };
          },
        ),
      ]);
      const { profile } = profileResult;
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()) || !customerAuth.isLoggedIn()) return;
      const counts: OrderCounts = {
        pending: 0,
        active: 0,
        ready: 0,
        done: 0,
        afterSale: orders.filter(isAfterSaleOrder).length,
      };
      for (const order of orders) {
        if (order.status === "PENDING_PAYMENT") counts.pending += 1;
        else if (
          ["PAID_WAITING_CLOSE", "LOCKED", "ALLOCATING", "IN_TRANSIT"].includes(
            order.status,
          )
        )
          counts.active += 1;
        else if (order.status === "READY_FOR_PICKUP") counts.ready += 1;
        else if (["PICKED_UP", "COMPLETED"].includes(order.status)) counts.done += 1;
      }
      if (!loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch()) || !customerAuth.isLoggedIn()) return;
      const patch = {
        ...(!this.data.hasSummary ? { hasSummary: true } : {}),
        ...(orders.length !== this.data.orderTotal ? { orderTotal: orders.length } : {}),
        ...(JSON.stringify(counts) !== JSON.stringify(this.data.counts) ? { counts } : {}),
        ...(profile && (profile.displayName || "微信用户") !== this.data.userName ? { userName: profile.displayName || "微信用户" } : {}),
        ...(profile && (profile.phoneNumber ?? "") !== this.data.phoneNumber ? { phoneNumber: profile.phoneNumber ?? "" } : {}),
        ...(profileResult.error !== this.data.error ? { error: profileResult.error } : {}),
      };
      if (Object.keys(patch).length) this.setData(patch);
    } catch (error) {
      const ownExpiry = error instanceof AuthExpiredError &&
        error.sessionWasCleared &&
        error.requestEpoch === loadGuard.epoch &&
        customerAuth.captureSessionEpoch() === loadGuard.epoch + 1;
      if (!ownExpiry && !loadCoordinator.isCurrent(loadGuard, customerAuth.captureSessionEpoch())) return;
      if (error instanceof AuthExpiredError) {
        if (!ownExpiry || !loadCoordinator.isLive(loadGuard)) return;
        this.setData({
          loggedIn: false,
          wechatMode: false,
          ...emptySummary,
          error: error.message,
        });
        navigateToCustomerLogin("profile", "/pages/profile/index");
        return;
      }
      this.setData({
        error: customerErrorMessage(error, "订单概览加载失败，请稍后重试"),
      });
    } finally {
      if (loadCoordinator.isLive(loadGuard) && summaryEpoch.get(this) === loadGuard.epoch &&
          loadGuard.epoch !== customerAuth.captureSessionEpoch() && this.data.loggedIn) {
        this.setData({ ...emptySummary, loggedIn: false, wechatMode: false });
      }
    }
  },
  onHide() { loadCoordinator.hide(); areaCoordinator.hide(); actionCoordinator.invalidate(); },
  onUnload() { loadCoordinator.unload(); areaCoordinator.unload(); actionCoordinator.invalidate(); },
  openLogin() {
    navigateToCustomerLogin("profile", "/pages/profile/index");
  },
  openProfileEdit() {
    if (!customerAuth.isLoggedIn()) { this.openLogin(); return; }
    void wx.navigateTo({ url: "/pages/profile-edit/index" });
  },
  openPickupCode() { this.openOrders({ currentTarget: { dataset: { filter: "READY" } } } as unknown as WechatMiniprogram.BaseEvent); },
  confirmLogout() {
    void showAppModal({ title: "退出当前账号？", content: "历史订单会保留，可随时重新登录。", confirmText: "退出登录", success: (result) => { if (result.confirm) void this.logout(); } });
  },
  async logout() {
    const epochBeforeLogout = customerAuth.captureSessionEpoch();
    const action = actionCoordinator.begin(epochBeforeLogout);
    const logoutPromise = customerAuth.logout();
    // customerAuth invalidates the identity synchronously; clear this page
    // immediately, while fencing the update so a later account cannot be
    // erased when the remote revoke response arrives.
    if (actionCoordinator.isActive(action) &&
        customerAuth.captureSessionEpoch() === epochBeforeLogout + 1) {
      this.setData({
        loggedIn: false,
        wechatMode: false,
        ...emptySummary,
        error: "",
      });
    }
    await logoutPromise;
  },
  openOrders(event: WechatMiniprogram.BaseEvent) {
    wx.setStorageSync(
      "orderFilter",
      (event.currentTarget.dataset.filter as string | undefined) ?? "ALL",
    );
    if (!customerAuth.isLoggedIn()) {
      navigateToCustomerLogin("orders", "/pages/orders/index");
      return;
    }
    void wx.navigateTo({ url: "/pages/orders/index" });
  },
  openPickup() {
    void wx.navigateTo({ url: "/pages/pickup-select/index" });
  },
  openPickupLocation() {
    const point = this.data.pickupPoint;
    if (point?.latitude == null || point.longitude == null) {
      void wx.showToast({ title: "该自提点暂无导航", icon: "none" });
      return;
    }
    void wx.openLocation({ latitude: point.latitude, longitude: point.longitude, name: point.name, address: point.address });
  },
  callPickupPoint() {
    const phone = this.data.pickupPoint?.contactPhone;
    if (!phone) {
      void wx.showToast({ title: "该自提点暂无电话", icon: "none" });
      return;
    }
    void wx.makePhoneCall({ phoneNumber: phone });
  },
  openMessages() {
    void wx.navigateTo({ url: "/pages/messages/index" });
  },
  copyLatestRequestId() {
    copyLatestRequestId();
  },
  openPrivacy() {
    void wx.navigateTo({ url: "/pages/legal/index?document=privacy" });
  },
});
