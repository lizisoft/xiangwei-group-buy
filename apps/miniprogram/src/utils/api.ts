import { PRIVACY_NOTICE_VERSION } from "../config/legal";
import { isDemoDeployment, isLocalDemoDeployment } from "../config/deployment";
import { clearAuthIntent, clearCancelReturnSuppression } from "./auth-intent";

const app = getApp<IAppOption>();

interface Envelope<T> {
  data: T;
}
interface ErrorEnvelope {
  message?: string;
  code?: string;
  requestId?: string;
}
interface AuthenticatedLoginResult {
  phoneRequired: false;
  accessToken: string;
  expiresAt: string;
  userId: string;
}
type LoginResult = AuthenticatedLoginResult | { phoneRequired: true };
export type WechatLoginOutcome = "AUTHENTICATED" | "PHONE_REQUIRED";
interface PaymentResult {
  provider: "mock" | "wechat";
  status: string;
  clientPayload: Record<string, string>;
}
type AuthRequirement = "required" | "none";
type ClientRequestOptions = WechatMiniprogram.RequestOption & {
  auth?: AuthRequirement;
  expectNoContent?: boolean;
};

let loginFlight: { epoch: number; phone: boolean; promise: Promise<WechatLoginOutcome> } | null = null;
let sessionEpoch = 0;
const DEMO_CUSTOMER_SESSION_KEY = "hometown-demo-customer-session";
const PRIVACY_CONSENT_VERSION_KEY = "hometown-privacy-notice-version";
const hasDemoCustomerSession = (): boolean =>
  wx.getStorageSync<boolean>(DEMO_CUSTOMER_SESSION_KEY) === true;
const isDemoLoginAvailable = (): boolean =>
  isDemoDeployment(app.globalData);

/**
 * A 401 is a navigation event, not a reason to silently repeat a request.
 * In particular, create-order, payment and after-sale writes must never be
 * replayed after the session expires. The page that owns the action routes the
 * customer through the login intent flow instead.
 */
export class AuthExpiredError extends Error {
  readonly code = "AUTH_EXPIRED";

  constructor(
    readonly requestEpoch = sessionEpoch,
    readonly sessionWasCleared = false,
    readonly requestId?: string,
  ) {
    super("登录已失效，请重新登录");
    this.name = "AuthExpiredError";
  }
}

const TECHNICAL_ERROR_PATTERN =
  /(request:fail|errMsg|statuscode|status\s*code|fetch failed|econn|etimedout|socket|http:\/\/|https:\/\/|\b[45]\d{2}\b|(?:\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS)\s+)?\/api\/[^\s]+|(?:\b(?:GET|POST|PUT|PATCH|DELETE|OPTIONS)\s+)?\/v\d+\/[^\s]+)/i;
const INTERNAL_CODE_PATTERN = /^(?:[A-Z][A-Z0-9_-]{1,31}|P\d{1,3})$/;
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function safeRequestId(value: unknown): string | undefined {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value) ? value : undefined;
}
function rememberRequestId(value: unknown): string | undefined {
  const requestId = safeRequestId(value);
  if (requestId) app.globalData.latestRequestId = requestId;
  return requestId;
}
export function getLatestRequestId(): string | undefined {
  return safeRequestId(app.globalData.latestRequestId);
}
export function copyLatestRequestId(): void {
  const requestId = getLatestRequestId();
  if (!requestId) {
    void wx.showToast({ title: "暂无可复制的排查编号", icon: "none" });
    return;
  }
  wx.setClipboardData({
    data: requestId,
    success: () => void wx.showToast({ title: "排查编号已复制", icon: "success" }),
  });
}
function withRequestId(message: string, requestId: unknown): string {
  const safe = safeRequestId(requestId);
  return safe ? `${message}（请求编号：${safe}）` : message;
}
export class ConsumerApiError extends Error {
  readonly requestId: string | undefined;
  readonly code: string | undefined;
  constructor(message: string, options: { requestId?: unknown; code?: unknown } = {}) {
    super(message);
    this.name = "ConsumerApiError";
    this.requestId = safeRequestId(options.requestId);
    this.code = typeof options.code === "string" ? options.code : undefined;
  }
}

/**
 * Convert SDK/network/server failures into safe consumer-facing copy.  API
 * route paths, HTTP status codes and WeChat's raw request:fail text are
 * implementation details and must never reach a customer page.
 */
export function customerErrorMessage(
  error: unknown,
  fallback = "暂时无法完成请求，请稍后重试",
): string {
  const requestId = rememberRequestId(
    error instanceof AuthExpiredError || error instanceof ConsumerApiError ? error.requestId : undefined,
  );
  if (error instanceof AuthExpiredError) return withRequestId(error.message, requestId);
  if (error instanceof ConsumerApiError && error.code === "BUYER_NOT_ENABLED")
    return withRequestId("商城暂未开放下单，请留意后续开售通知。", requestId);
  const message = error instanceof Error ? error.message.trim() : "";
  let safeMessage: string;
  if (
    !message ||
    TECHNICAL_ERROR_PATTERN.test(message) ||
    INTERNAL_CODE_PATTERN.test(message)
  ) {
    if (isLocalDemoDeployment(app.globalData)) {
      safeMessage = "本地服务未启动，请在项目根目录运行 pnpm dev 后重试";
    } else if (isDemoDeployment(app.globalData)) {
      safeMessage = "服务暂时不可用，请稍后重试";
    } else {
      safeMessage = fallback;
    }
  } else {
    safeMessage = message;
  }
  return withRequestId(safeMessage, requestId);
}

function wxLogin(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (result) =>
        result.code ? resolve(result.code) : reject(new Error("登录失败")),
      fail: (error) => reject(new Error(customerErrorMessage(error, "登录失败"))),
    });
  });
}

function loginRequest(
  code: string,
  privacyVersion: string,
  phoneCode?: string,
): Promise<LoginResult> {
  return new Promise((resolve, reject) => {
    wx.request<Envelope<LoginResult>>({
      url: `${app.globalData.apiBaseUrl}/api/v1/auth/wechat/login`,
      method: "POST",
      header: { "content-type": "application/json" },
      data: { code, privacyAccepted: true, privacyVersion, ...(phoneCode ? { phoneCode } : {}) },
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          const result = response.data?.data;
          if (result?.phoneRequired === true) return resolve({ phoneRequired: true });
          if (result?.phoneRequired === false && typeof result.accessToken === "string" && result.accessToken
            && typeof result.userId === "string" && result.userId
            && typeof result.expiresAt === "string" && Number.isFinite(Date.parse(result.expiresAt)))
            return resolve(result);
          return reject(new Error("登录响应未完成，请重新登录"));
        }
        const body = response.data as unknown as ErrorEnvelope;
        reject(
          new ConsumerApiError(
            customerErrorMessage(new Error(body.message ?? "登录失败"), "登录失败"),
            { requestId: body.requestId, code: body.code },
          ),
        );
      },
      fail: (error) => reject(new Error(customerErrorMessage(error, "网络连接失败"))),
    });
  });
}

function cachedAccessToken(): string | null {
  if (wx.getStorageSync<string>(PRIVACY_CONSENT_VERSION_KEY) !== PRIVACY_NOTICE_VERSION) return null;
  return app.globalData.accessToken ?? wx.getStorageSync<string>("accessToken") ?? null;
}

function requireAccessToken(): string {
  const cached = cachedAccessToken();
  if (cached) { app.globalData.accessToken = cached; return cached; }
  // Protected reads and writes cannot silently enter phone authorization or
  // replay a business action. The owning page routes back through login.
  const requestEpoch = sessionEpoch;
  customerAuth.clearSession();
  throw new AuthExpiredError(requestEpoch, true);
}

function performWechatLogin(privacyVersion: string, phoneCode?: string): Promise<WechatLoginOutcome> {
  const epoch = sessionEpoch;
  if (!phoneCode && cachedAccessToken()) return Promise.resolve("AUTHENTICATED");
  if (loginFlight?.epoch === epoch) {
    if (loginFlight.phone === Boolean(phoneCode)) return loginFlight.promise;
    return Promise.reject(new Error("登录正在处理中，请稍候重试"));
  }
  const flight = { epoch, phone: Boolean(phoneCode), promise: undefined as unknown as Promise<WechatLoginOutcome> };
  flight.promise = wxLogin()
    .then((code) => {
      if (sessionEpoch !== epoch) throw new Error("登录状态已变化，请重新登录");
      return loginRequest(code, privacyVersion, phoneCode);
    })
    .then((result): WechatLoginOutcome => {
      if (sessionEpoch !== epoch) throw new Error("登录状态已变化，请重新登录");
      if (result.phoneRequired) return "PHONE_REQUIRED";
      app.globalData.accessToken = result.accessToken;
      wx.setStorageSync("accessToken", result.accessToken);
      wx.setStorageSync(PRIVACY_CONSENT_VERSION_KEY, privacyVersion);
      sessionEpoch += 1;
      return "AUTHENTICATED";
    })
    .finally(() => { if (loginFlight === flight) loginFlight = null; });
  loginFlight = flight;
  return flight.promise;
}

function createUnauthorizedError(requestEpoch: number, requestId?: unknown): AuthExpiredError {
  const sessionWasCleared = sessionEpoch === requestEpoch;
  if (sessionWasCleared) customerAuth.clearSession();
  return new AuthExpiredError(requestEpoch, sessionWasCleared, safeRequestId(requestId));
}

function consumerAuthHeaders(
  demoRequiredMessage = "请先登录后再查看个人资料",
): Record<string, string> {
  if (app.globalData.authMode === "wechat")
    return { authorization: `Bearer ${requireAccessToken()}` };
  if (!isDemoLoginAvailable())
    throw new Error("当前环境未启用开发登录");
  if (!hasDemoCustomerSession())
    throw new Error(demoRequiredMessage);
  return { "x-demo-user-id": "demo-user", "x-demo-role": "USER" };
}

async function request<T>(
  { expectNoContent = false, ...options }: ClientRequestOptions,
): Promise<T> {
  const requestEpoch = sessionEpoch;
  const method = (options.method ?? "GET").toUpperCase();
  // The API's JSON parser expects an object for every JSON POST, including
  // command endpoints whose contract has no request fields. Sending an empty
  // body makes those otherwise valid commands fail before routing.
  const data = method === "POST" && options.data === undefined ? {} : options.data;
  const header: Record<string, string> = {
    "content-type": "application/json",
    ...(options.header as Record<string, string> | undefined),
  };
  if (options.auth !== "none") {
    Object.assign(header, consumerAuthHeaders("请先登录后再查看或提交订单"));
  }

  return new Promise<T>((resolve, reject) => {
    wx.request<Envelope<T>>({
      ...options,
      ...(data === undefined ? {} : { data }),
      header,
      url: `${app.globalData.apiBaseUrl}${options.url}`,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          if (expectNoContent && response.statusCode === 204) return resolve(undefined as T);
          if (expectNoContent || response.statusCode === 204 || !response.data ||
              typeof response.data !== "object" || !("data" in response.data))
            return reject(new ConsumerApiError("服务响应异常，请稍后重试。"));
          return resolve(response.data.data);
        }
        if (response.statusCode === 401) {
          const body = response.data as unknown as ErrorEnvelope;
          reject(createUnauthorizedError(requestEpoch, body?.requestId));
          return;
        }
        const body = response.data as unknown as ErrorEnvelope;
        const serverMessage = body?.message;
        reject(
          new ConsumerApiError(
            response.statusCode >= 500
              ? customerErrorMessage(new Error(`HTTP ${response.statusCode}`))
              : customerErrorMessage(
                  new Error(serverMessage ?? "请求未完成，请稍后重试"),
                  response.statusCode === 409
                    ? "当前操作暂不可用，请刷新后重试"
                    : "请求未完成，请稍后重试",
                ),
            { requestId: body?.requestId, code: body?.code },
          ),
        );
      },
      fail: (error) => reject(new Error(customerErrorMessage(error, "网络连接失败"))),
    });
  });
}

function profileImageMime(filePath: string): "image/jpeg" | "image/png" | "image/webp" {
  const normalized = filePath.split("?", 1)[0]?.toLowerCase() ?? "";
  if (normalized.endsWith(".png")) return "image/png";
  if (normalized.endsWith(".webp")) return "image/webp";
  if (normalized.endsWith(".jpg") || normalized.endsWith(".jpeg")) return "image/jpeg";
  throw new Error("请选择 JPG、PNG 或 WebP 图片");
}

function readLocalImage(filePath: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      success(result) {
        if (result.data instanceof ArrayBuffer) resolve(result.data);
        else reject(new Error("图片读取失败，请重新选择"));
      },
      fail: () => reject(new Error("图片读取失败，请重新选择")),
    });
  });
}

export const api = {
  listProductCategories: () =>
    request<ProductCategoryDto[]>({
      url: "/api/v1/catalog/categories",
      method: "GET",
      auth: "none",
    }),
  listCampaigns: () =>
    request<CampaignDto[]>({
      url: "/api/v1/campaigns",
      method: "GET",
      auth: "none",
    }),
  listHomepageBanners: (serviceAreaId?: string) =>
    request<HomepageBannerDto[]>({
      url: `/api/v1/homepage-banners${serviceAreaId ? `?serviceAreaId=${encodeURIComponent(serviceAreaId)}` : ""}`,
      method: "GET",
      auth: "none",
    }),
  listServiceAreas: () =>
    request<ServiceAreaDto[]>({
      url: "/api/v1/service-areas",
      method: "GET",
      auth: "none",
    }),
  listPickupPoints: (serviceAreaId: string) =>
    request<PickupPointDto[]>({
      url: `/api/v1/pickup-points?serviceAreaId=${encodeURIComponent(serviceAreaId)}`,
      method: "GET",
      auth: "none",
    }),
  getDeliveryPlan: (campaignId: string) =>
    request<DeliveryPlanDto | null>({
      url: `/api/v1/delivery-plans/${encodeURIComponent(campaignId)}`,
      method: "GET",
      auth: "none",
    }),
  getCampaign: (id: string) =>
    request<CampaignDto>({
      url: `/api/v1/campaigns/${id}`,
      method: "GET",
      auth: "none",
    }),
  listOrders: () =>
    request<OrderDto[]>({ url: "/api/v1/orders", method: "GET" }),
  listOrdersPage: (pageSize = 20, cursor?: { createdAt: string; id: string }, filter = "ALL") =>
    request<{ items: OrderDto[]; hasMore: boolean; nextCursor: { createdAt: string; id: string } | null }>({
      url: `/api/v1/orders?pageSize=${encodeURIComponent(String(pageSize))}&filter=${encodeURIComponent(filter)}${cursor ? `&cursorAt=${encodeURIComponent(cursor.createdAt)}&cursorId=${encodeURIComponent(cursor.id)}` : ""}`,
      method: "GET",
    }),
  getMyProfile: () =>
    request<ConsumerProfileDto>({ url: "/api/v1/me/profile", method: "GET" }),
  updateMyProfile: (payload: { displayName: string; avatarUrl: string | null; expectedVersion: number }) =>
    request<ConsumerProfileDto>({ url: "/api/v1/me/profile", method: "POST", data: payload }),
  rebindMyPhone: (phoneCode: string, expectedVersion: number) =>
    request<ConsumerProfileDto>({ url: "/api/v1/me/phone/rebind", method: "POST", data: { phoneCode, expectedVersion } }),
  uploadProfileImage: async (filePath: string) => {
      const requestEpoch = sessionEpoch;
      const authHeaders = consumerAuthHeaders("请先登录后再编辑资料");
      const contentType = profileImageMime(filePath);
      const body = await readLocalImage(filePath);
      const header: Record<string, string> = { "content-type": contentType, ...authHeaders };
      return new Promise<{ imageUrl: string }>((resolve, reject) => {
        wx.request<Envelope<{ imageUrl: string }>>({
          url: `${app.globalData.apiBaseUrl}/api/v1/me/profile-image`,
          method: "POST",
          data: body,
          header,
          success(response) {
            if (response.statusCode >= 200 && response.statusCode < 300 && typeof response.data?.data?.imageUrl === "string") {
              resolve(response.data.data);
              return;
            }
            if (response.statusCode === 401) {
              const body = response.data as unknown as ErrorEnvelope;
              reject(createUnauthorizedError(requestEpoch, body?.requestId));
              return;
            }
            const body = response.data as unknown as ErrorEnvelope;
            reject(new ConsumerApiError(
              customerErrorMessage(new Error(body.message ?? `HTTP ${response.statusCode}`), "头像上传失败，请稍后重试"),
              { requestId: body.requestId, code: body.code },
            ));
          },
          fail: (error) => reject(new Error(customerErrorMessage(error, "头像上传失败，请稍后重试"))),
        });
      });
    },
  downloadMyProfileImage: async (imageUrl: string) => {
    if (!imageUrl.startsWith("/api/v1/profile-images/"))
      throw new Error("头像地址无效");
    const requestEpoch = sessionEpoch;
    const header = consumerAuthHeaders();
    return new Promise<string>((resolve, reject) => {
      wx.downloadFile({
        url: `${app.globalData.apiBaseUrl}${imageUrl}`,
        header,
        success(response) {
          if (response.statusCode >= 200 && response.statusCode < 300 && response.tempFilePath) {
            resolve(response.tempFilePath);
            return;
          }
          if (response.statusCode === 401) {
            reject(createUnauthorizedError(requestEpoch));
            return;
          }
          reject(new Error("头像加载失败，请稍后重试"));
        },
        fail: () => reject(new Error("头像加载失败，请稍后重试")),
      });
    });
  },
  resolvePaymentOrder: (tradeNo: string) =>
    request<{ resource: "order" | "checkout"; id: string }>({
      url: `/api/v1/orders/by-trade-no?tradeNo=${encodeURIComponent(tradeNo)}`, method: "GET",
    }),
  getOrder: (id: string) =>
    request<OrderDto>({ url: `/api/v1/orders/${id}`, method: "GET" }),
  cancelOrder: (id: string) =>
    request<OrderDto>({
      url: `/api/v1/orders/${encodeURIComponent(id)}/cancel`,
      method: "POST",
    }),
  getHomeDeliveryOptions: () => request<HomeDeliveryOptionDto[]>({ url: "/api/v1/fulfillment/home-options", method: "GET" }),
  getPickupCode: (orderId: string) =>
    request<{ code: string; expiresAt: string | null }>({
      url: `/api/v1/pickup-code?orderId=${orderId}`,
      method: "GET",
    }),
  initiatePayment: (orderId: string) =>
    request<PaymentResult>({
      url: `/api/v1/orders/${orderId}/pay`,
      method: "POST",
    }),
  createOrder: (
    payload: CheckoutOrderInput,
    key: string,
  ) =>
    request<OrderDto>({
      url: "/api/v1/orders",
      method: "POST",
      header: { "Idempotency-Key": key },
      data: payload,
    }),
  mockPay: (orderId: string) =>
    request<OrderDto>({
      url: `/api/v1/orders/${orderId}/pay/mock-confirm`,
      method: "POST",
    }),
  createOrderCheckout: (
    groups: CheckoutOrderInput[],
    key: string,
    expectedTotalCents?: number,
  ) => request<{ checkoutBatch: { id: string; outTradeNo: string; orderIds: string[]; totalCents: number; expiresAt: string; status: string }; orders: OrderDto[] }>({
    url: "/api/v1/order-checkouts",
    method: "POST",
    header: { "Idempotency-Key": key },
    data: { groups, ...(expectedTotalCents === undefined ? {} : { expectedTotalCents }) },
  }),
  initiateCheckoutPayment: (checkoutBatchId: string) =>
    request<PaymentResult>({ url: `/api/v1/order-checkouts/${encodeURIComponent(checkoutBatchId)}/pay`, method: "POST" }),
  getCheckoutBatchPaymentStatus: (checkoutBatchId: string) =>
    request<CheckoutBatchPaymentStatusDto>({ url: `/api/v1/order-checkouts/${encodeURIComponent(checkoutBatchId)}`, method: "GET" }),
  mockPayCheckout: (checkoutBatchId: string) =>
    request<{ status: string }>({ url: `/api/v1/order-checkouts/${encodeURIComponent(checkoutBatchId)}/pay/mock-confirm`, method: "POST" }),
  createServiceAreaInterest: (payload: {
    regionText: string;
    contactName: string;
    contactPhone: string;
    privacyAccepted: true;
    privacyVersion: string;
  }) =>
    request<{ id: string; status: string }>({
      url: "/api/v1/service-area-interests",
      method: "POST",
      data: payload,
    }),
  listOwnServiceAreaInterests: () =>
    request<
      Array<{
        id: string;
        regionText: string;
        contactName: string;
        maskedContactPhone: string;
        status: "NEW" | "CONTACTED" | "CLOSED";
        statusNote: string | null;
        statusChangedAt: string | null;
        createdAt: string;
      }>
    >({ url: "/api/v1/service-area-interests", method: "GET" }),
  updateOwnServiceAreaInterest: (
    id: string,
    payload: {
      regionText: string;
      contactName: string;
      contactPhone: string;
      privacyAccepted: true;
      privacyVersion: string;
    },
  ) =>
    request<{ id: string; status: string }>({
      url: `/api/v1/service-area-interests/${encodeURIComponent(id)}/correct`,
      method: "POST",
      data: payload,
    }),
  withdrawOwnServiceAreaInterest: (id: string) =>
    request<{ id: string; status: "CLOSED" }>({
      url: `/api/v1/service-area-interests/${encodeURIComponent(id)}/withdraw`,
      method: "POST",
    }),
  createCommunityQualityCase: (
    orderId: string,
    payload: {
      clientRequestId: string;
      items: Array<{
        catalogSkuId: string;
        quantity: number;
        reason: "PICKUP_SHORTAGE" | "PICKUP_DAMAGE" | "QUALITY_CLAIM";
        description: string;
      }>;
    },
  ) =>
    request<{ id: string; status: string }>({
      url: `/api/v1/orders/${encodeURIComponent(orderId)}/quality-cases`,
      method: "POST",
      data: payload,
    }),
  listNotifications: () =>
    request<
      Array<{
        id: string;
        orderId: string;
        type: string;
        title: string;
        content: string;
        status: string;
        readAt: string | null;
        createdAt: string;
      }>
    >({ url: "/api/v1/notifications", method: "GET" }),
  markNotificationRead: (id: string) =>
    request<void>({
      url: `/api/v1/notifications/${encodeURIComponent(id)}/read`,
      method: "POST",
      expectNoContent: true,
    }),
  saveNotificationPreferences: (
    types: Array<
      | "SITE_CONFIRMED"
      | "VEHICLE_DISPATCHED"
      | "ARRIVED"
      | "PARTIAL_REFUND"
      | "PICKUP_DEADLINE"
      | "PICKUP_EXPIRED"
      | "CAMPAIGN_POSTPONED"
    >,
    templateIds?: Record<string, string>,
  ) =>
    request<unknown>({
      url: "/api/v1/notifications/preferences",
      method: "POST",
      data: { types, templateIds },
    }),
  getNotificationPreferences: () =>
    request<{
      templateIds?: Record<string, string>;
      types: Array<
        | "SITE_CONFIRMED"
        | "VEHICLE_DISPATCHED"
        | "ARRIVED"
        | "PARTIAL_REFUND"
        | "PICKUP_DEADLINE"
        | "PICKUP_EXPIRED"
        | "CAMPAIGN_POSTPONED"
      >;
    }>({
      url: "/api/v1/notifications/preferences",
      method: "GET",
    }),
};

export const customerAuth = {
  getSessionEpoch: (): number => sessionEpoch,
  captureSessionEpoch: (): number => sessionEpoch,
  isWechatMode: () => app.globalData.authMode === "wechat",
  isDemoLoginAvailable,
  isLoggedIn: () =>
    app.globalData.authMode === "wechat"
      ? Boolean(
          app.globalData.accessToken ??
            wx.getStorageSync<string>("accessToken"),
        ) &&
        wx.getStorageSync<string>(PRIVACY_CONSENT_VERSION_KEY) ===
          PRIVACY_NOTICE_VERSION
      : isDemoLoginAvailable() && hasDemoCustomerSession(),
  async login(privacyVersion: string): Promise<WechatLoginOutcome | void> {
    if (app.globalData.authMode === "wechat")
      return this.loginWechat(privacyVersion);
    return this.loginDemo(privacyVersion);
  },
  async loginWechat(privacyVersion: string, phoneCode?: string): Promise<WechatLoginOutcome> {
    if (privacyVersion !== PRIVACY_NOTICE_VERSION)
      throw new Error("请先阅读并同意最新隐私说明");
    if (app.globalData.authMode !== "wechat")
      throw new Error("当前未配置手机号快捷登录，请使用开发体验登录");
    return performWechatLogin(privacyVersion, phoneCode);
  },
  async loginDemo(privacyVersion: string): Promise<void> {
    if (privacyVersion !== PRIVACY_NOTICE_VERSION)
      throw new Error("请先阅读并同意最新隐私说明");
    if (!isDemoLoginAvailable())
      throw new Error("开发登录仅可用于本地开发环境");
    const loginEpoch = sessionEpoch;
    wx.setStorageSync(DEMO_CUSTOMER_SESSION_KEY, true);
    wx.setStorageSync(PRIVACY_CONSENT_VERSION_KEY, privacyVersion);
    if (sessionEpoch !== loginEpoch) {
      this.clearSession();
      throw new Error("登录状态已变化，请重新登录");
    }
    sessionEpoch += 1;
  },
  clearSession(): void {
    sessionEpoch += 1;
    loginFlight = null;
    app.globalData.accessToken = null;
    wx.removeStorageSync("accessToken");
    wx.removeStorageSync(DEMO_CUSTOMER_SESSION_KEY);
    // A session boundary must not leave a stale protected-entry destination
    // that could be replayed after an explicit logout or a 401 response.
    clearAuthIntent();
    clearCancelReturnSuppression();
  },
  async logout(): Promise<void> {
    // Invalidate the local session before waiting on the remote revoke.  A
    // logout is a hard identity boundary: any in-flight write must stop
    // immediately, even when the network request takes a long time.
    const token =
      app.globalData.accessToken ?? wx.getStorageSync<string>("accessToken");
    const authMode = app.globalData.authMode;
    this.clearSession();
    wx.removeStorageSync(PRIVACY_CONSENT_VERSION_KEY);
    if (authMode === "demo") return;
    if (token)
      await new Promise<void>((resolve) => {
        wx.request({
          url: `${app.globalData.apiBaseUrl}/api/v1/auth/logout`,
          method: "POST",
          header: { authorization: `Bearer ${token}` },
          data: {},
          complete: () => resolve(),
        });
      });
  },
};
