import type { AccessRole, PermissionDefinition, ConsumerSummary, ConsumerDetail, AccessSnapshot, StaffRole, ServiceArea, PickupPoint, GeoPlace, RegionDirectoryEntry, CatalogSku, ProductCategory, HomepageBanner, CampaignInput, CampaignGroupInput, Campaign, DeliveryPlan, Order, InternalStaff, CommunityDelivery, CommunityArrivalRequest, DispatchBatch, QualityCase, CancellationRequest, PickupWindow, FulfillmentException, PackingLabel, FinancePage, RefundHistoryRow, LedgerTransaction, AuditLog, Notification, ServiceAreaInterest, PickupLookup, PickupRecord } from "./types.ts";
import { AdminApiError } from "./errors.ts";
import { auth, patch, post, proof, queuePage, request, requestBlob, requiresLogin, type BrowserIdentity, type QueuePage, type QueueQuery } from "./client.ts";

export const api = {
  restoreSession: async () => {
    auth.removeLegacy();
    if (!requiresLogin) return;
    const value = await request<BrowserIdentity | null>("/api/v1/auth/admin/session");
    if (!value) { auth.clear(); return; }
    auth.save(value.csrfToken, value.roles, value.userId, value.username);
  },
  reauthenticate: async (password: string) => {
    const value = await post<BrowserIdentity>("/api/v1/auth/admin/reauthenticate", { password, ...await proof("reauth") });
    auth.save(value.csrfToken, value.roles, value.userId, value.username);
  },
  qualityPage: (query: QueueQuery) => queuePage<QualityCase>("/api/v1/admin/quality-cases", query),
  cancellationsPage: (query: QueueQuery) => queuePage<CancellationRequest>("/api/v1/admin/community/cancellation-requests", query),
  pickupWindowsPage: (query: QueueQuery) => queuePage<PickupWindow>("/api/v1/admin/community/pickup-windows", query),
  exceptionsPage: (query: QueueQuery) => queuePage<FulfillmentException>("/api/v1/admin/fulfillment-exceptions", query),
  manualNotificationsPage: (query: QueueQuery) => queuePage<Notification>("/api/v1/admin/notifications/manual", query),
  serviceAreaInterestsPage: (query: QueueQuery) => queuePage<ServiceAreaInterest>("/api/v1/admin/service-area-interests", query),
  login: async (username: string, password: string) => {
    const v = await post<
      | { nextAction: "LOGIN"; csrfToken: string; roles: string[]; userId: string }
      | { nextAction: "CHANGE_PASSWORD"; passwordChangeToken: string; roles: string[]; userId: string }
    >(
      "/api/v1/auth/admin/login",
      { username, password, ...await proof("login", username) },
    );
    if (v.nextAction === "LOGIN") auth.save(v.csrfToken, v.roles, v.userId, username.trim().toLowerCase());
    return v;
  },
  completePasswordChange: async (
    passwordChangeToken: string,
    newPassword: string,
    username?: string,
  ) => {
    const v = await post<{ nextAction: "LOGIN"; csrfToken: string; roles: string[]; userId: string }>(
      "/api/v1/auth/admin/complete-password-change",
      { passwordChangeToken, newPassword, ...await proof("password") },
    );
    auth.save(v.csrfToken, v.roles, v.userId, username?.trim().toLowerCase());
    return v;
  },
  changeOwnPassword: async (currentPassword: string, newPassword: string) =>
    post<{ nextAction: "LOGIN"; csrfToken: string; roles: string[]; userId: string }>(
      "/api/v1/admin/me/change-password",
      { currentPassword, newPassword, ...await proof("password") },
    ).then((v) => {
      auth.save(v.csrfToken, v.roles, v.userId);
      return v;
    }),
  logout: async () => { await post<void>(import.meta.env.BASE_URL === "/admin/" ? "/api/v1/auth/admin/logout" : "/api/v1/auth/logout"); auth.clear(); },
  areas: () => request<ServiceArea[]>("/api/v1/admin/service-areas"),
  regions: (query = "") =>
    request<RegionDirectoryEntry[]>(
      `/api/v1/admin/region-directory?query=${encodeURIComponent(query)}`,
    ),
  searchPlaces: (query: string) =>
    request<GeoPlace[]>(
      `/api/v1/admin/geo/search?query=${encodeURIComponent(query)}`,
    ),
  reversePlace: (latitude: number, longitude: number) =>
    request<GeoPlace | null>(
      `/api/v1/admin/geo/reverse?latitude=${encodeURIComponent(String(latitude))}&longitude=${encodeURIComponent(String(longitude))}`,
    ),
  openArea: (regionCode: string) =>
    post<ServiceArea>("/api/v1/admin/service-areas", { regionCode }),
  setArea: (id: string, orderEnabled: boolean) =>
    post<ServiceArea>(`/api/v1/admin/service-areas/${id}/order-status`, {
      orderEnabled,
    }),
  points: () => request<PickupPoint[]>("/api/v1/admin/pickup-points"),
  categories: (includeInactive = false) =>
    request<ProductCategory[]>(
      `/api/v1/admin/catalog/categories?includeInactive=${includeInactive ? "true" : "false"}`,
    ),
  saveCategory: (body: {
    id?: string;
    name: string;
    iconKey: ProductCategory["iconKey"];
    sortOrder?: number;
    status?: "ACTIVE" | "INACTIVE";
  }) => post<ProductCategory>("/api/v1/admin/catalog/categories", body),
  homepageBanners: () =>
    request<HomepageBanner[]>("/api/v1/admin/homepage-banners"),
  createHomepageBanner: (body: {
    title: string;
    subtitle: string;
    imageUrl: string;
    targetType: HomepageBanner["targetType"];
    targetValue: string | null;
    scope: HomepageBanner["scope"];
    serviceAreaId: string | null;
    startsAt: string | null;
    endsAt: string | null;
    sortOrder: number;
    status: HomepageBanner["status"];
  }) => post<HomepageBanner>("/api/v1/admin/homepage-banners", body),
  updateHomepageBanner: (
    id: string,
    body: {
      version: number;
      title: string;
      subtitle: string;
      imageUrl: string;
      targetType: HomepageBanner["targetType"];
      targetValue: string | null;
      scope: HomepageBanner["scope"];
      serviceAreaId: string | null;
      startsAt: string | null;
      endsAt: string | null;
      sortOrder: number;
      status: HomepageBanner["status"];
    },
  ) => post<HomepageBanner>("/api/v1/admin/homepage-banners", { id, ...body }),
  deleteHomepageBanner: (id: string, version: number) =>
    request<{ id: string; deleted: boolean }>(
      `/api/v1/admin/homepage-banners/${id}`,
      { method: "DELETE", body: JSON.stringify({ version }) },
    ),
  deleteCategory: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/admin/catalog/categories/${id}`, {
      method: "DELETE",
    }),
  createPoint: (body: {
    photoUrl: string;
    serviceAreaId: string;
    name: string;
    address: string;
    businessHours: string;
    pickupInstructions: string;
    latitude: number;
    longitude: number;
    contactName?: string;
    contactPhone?: string;
    capacityPerDay: number | null;
  }) => post<PickupPoint>("/api/v1/admin/pickup-points", body),
  updatePoint: (
    id: string,
    body: {
      photoUrl?: string | null;
      name: string;
      address: string;
      businessHours: string;
      pickupInstructions: string;
      latitude: number;
      longitude: number;
      contactName?: string;
      contactPhone?: string;
      capacityPerDay: number | null;
      status?: "ACTIVE" | "INACTIVE";
    },
  ) => patch<PickupPoint>(`/api/v1/admin/pickup-points/${id}`, body),
  deletePoint: (id: string) =>
    request<{deleted: boolean; affectedStaffCount: number}>(`/api/v1/admin/pickup-points/${id}`, {
      method: "DELETE",
    }),
  uploadProductImage: (file: File, signal?: AbortSignal) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
      return Promise.reject(new AdminApiError("请选择 JPG、PNG 或 WebP 图片"));
    if (file.size === 0 || file.size > 5 * 1024 * 1024)
      return Promise.reject(new AdminApiError("图片不能为空，且不能超过 5 MB"));
    return request<{ imageUrl: string }>("/api/v1/admin/product-images", {
      method: "POST", body: file, headers: { "content-type": file.type }, ...(signal ? { signal } : {}),
    });
  },
  uploadProductDetailImage: (file: File, signal?: AbortSignal) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024)
      return Promise.reject(new AdminApiError("请选择不超过 10 MB 的 JPG、PNG 或 WebP 图片"));
    return request<{ imageUrl: string }>("/api/v1/admin/product-detail-images", {
      method: "POST", body: file, headers: { "content-type": file.type }, ...(signal ? { signal } : {}),
    });
  },
  skus: () => request<CatalogSku[]>("/api/v1/admin/catalog/skus"),
  saveSku: (body: {
    id?: string;
    productId?: string;
    categoryId?: string | null;
    title: string;
    category: string;
    origin: string;
    imageUrl: string | null;
    imageUrls?: string[];
    description?: string;
    detailImageUrls?: string[];
    skuName: string;
    retailPriceCents: number;
    defaultSellableQuantity: number;
    status: "ACTIVE" | "INACTIVE";
  }) => post<CatalogSku>("/api/v1/admin/catalog/skus", body),
  consumers: (query: {query:string;page:number;pageSize:number}) => request<{items:ConsumerSummary[];total:number;page:number;pageSize:number}>(`/api/v1/admin/consumers?${new URLSearchParams({query:query.query,page:String(query.page),pageSize:String(query.pageSize)})}`),
  consumerDetail: (id:number) => request<ConsumerDetail>(`/api/v1/admin/consumers/${encodeURIComponent(String(id))}`),
  consumerPhone: (id:number) => request<{phoneNumber:string}>(`/api/v1/admin/consumers/${encodeURIComponent(String(id))}/phone`),
  campaigns: () => request<Campaign[]>("/api/v1/admin/campaigns"),
  createCampaign: (body: CampaignInput) => post<Campaign>("/api/v1/admin/campaigns", body),
  createCampaignGroup: (body: CampaignGroupInput) => post<{ group: unknown; campaigns: Campaign[] }>("/api/v1/admin/campaign-groups", body),
  updateCampaignGroup: (id: string, version: number, body: CampaignGroupInput) => patch<{ group: unknown; campaigns: Campaign[] }>(`/api/v1/admin/campaign-groups/${encodeURIComponent(id)}`, { ...body, version }),
  postponeCampaignGroup: (id: string, body: { cutoffAt: string; points: Array<{ campaignId: string; dispatchAt: string; estimatedArrivalStartAt: string | null; estimatedArrivalEndAt: string | null }> }) =>
    post<Campaign[]>(`/api/v1/admin/campaign-groups/${encodeURIComponent(id)}/postpone`, body),
  updateCampaign: (id: string, body: CampaignInput & {version: number}) => patch<Campaign>(`/api/v1/admin/campaigns/${id}`, body),
  deleteCampaign: (id: string, version: number) => request<{id:string;deleted:boolean}>(`/api/v1/admin/campaigns/${id}`, {method:"DELETE",body:JSON.stringify({version})}),
  campaignAction: (
    id: string,
    action: "open" | "close" | "cancel",
    body?: { reason?: string },
  ) => post<Campaign>(`/api/v1/admin/campaigns/${id}/${action}`, body),
  campaignCancelImpact: (id: string) =>
    request<{
      pendingPaymentOrderCount: number;
      paidOrderCount: number;
      estimatedRefundCents: number;
    }>(`/api/v1/admin/campaigns/${id}/cancel-impact`),
  postponeCampaign: (
    id: string,
    body: {
      cutoffAt: string;
      dispatchAt: string;
      estimatedArrivalStartAt: string | null;
      estimatedArrivalEndAt: string | null;
    },
  ) => post<Campaign>(`/api/v1/admin/campaigns/${id}/postpone`, body),
  packingLabels: (id: string) =>
    request<PackingLabel[]>(`/api/v1/admin/campaigns/${id}/packing-labels`),
  orders: (orderNo = "") =>
    request<Order[]>(
      `/api/v1/admin/orders${orderNo ? `?orderNo=${encodeURIComponent(orderNo)}` : ""}`,
    ),
  adminOrder: (id: string) => request<Order>(`/api/v1/admin/orders/${encodeURIComponent(id)}`),
  registerHomeShipment: (id: string, body: { carrier: string; trackingNumber: string }) =>
    post(`/api/v1/admin/orders/${encodeURIComponent(id)}/home-shipment`, body),
  confirmHomeDelivery: (id: string, body: { carrier: string; trackingNumber: string; evidenceReference: string }) =>
    post(`/api/v1/admin/orders/${encodeURIComponent(id)}/home-delivery-confirmation`, body),
  pickupOrderCounts: (campaignId: string) => request<{
    basis: string;
    groups: Array<{ pickupPointId: string; deliveryPlanId: string; count: number; customers: Array<{ orderNumbers: string[] }> }>;
  }>(`/api/v1/admin/pickup-order-counts?campaignId=${encodeURIComponent(campaignId)}`),
  ordersSearch: (query: {
    keyword: string;
    status?: string;
    campaignId?: string;
    pickupPointId?: string;
    dateType: "CREATED_AT" | "PAID_AT";
    from?: string;
    to?: string;
    page: number;
    pageSize: number;
  }) => request<{items: Order[]; total: number; page: number; pageSize: number}>(
    `/api/v1/admin/orders/search?${new URLSearchParams({
      keyword: query.keyword,
      dateType: query.dateType,
      page: String(query.page),
      pageSize: String(query.pageSize),
      ...(query.status ? {status: query.status} : {}),
      ...(query.campaignId ? {campaignId: query.campaignId} : {}),
      ...(query.pickupPointId ? {pickupPointId: query.pickupPointId} : {}),
      ...(query.from ? {from: query.from} : {}),
      ...(query.to ? {to: query.to} : {}),
    })}`,
  ),
  exportOrders: (query: {
    keyword: string;
    status?: string;
    campaignId?: string;
    pickupPointId?: string;
    dateType: "CREATED_AT" | "PAID_AT";
    from?: string;
    to?: string;
  }) => requestBlob(
    `/api/v1/admin/orders/export?${new URLSearchParams({
      keyword: query.keyword,
      dateType: query.dateType,
      ...(query.status ? {status: query.status} : {}),
      ...(query.campaignId ? {campaignId: query.campaignId} : {}),
      ...(query.pickupPointId ? {pickupPointId: query.pickupPointId} : {}),
      ...(query.from ? {from: query.from} : {}),
      ...(query.to ? {to: query.to} : {}),
    })}`,
  ),
  plans: () => request<DeliveryPlan[]>("/api/v1/admin/delivery-plans"),
  bookVehicle: (
    id: string,
    body: {
      logisticsPlatform: string;
      vehicleOrderNo: string | null;
      driverName: string | null;
      driverPhone: string | null;
      vehiclePlate: string | null;
      estimatedArrivalAt: string | null;
    },
  ) =>
    post<DeliveryPlan>(`/api/v1/admin/delivery-plans/${id}/book-vehicle`, body),
  correctVehicle: (
    id: string,
    body: {
      logisticsPlatform: string;
      vehicleOrderNo: string | null;
      driverName: string | null;
      driverPhone: string | null;
      vehiclePlate: string | null;
      estimatedArrivalAt: string | null;
      reason: string;
    },
  ) =>
    post<DeliveryPlan>(
      `/api/v1/admin/delivery-plans/${id}/emergency-correction`,
      body,
    ),
  batches: () => request<DispatchBatch[]>("/api/v1/admin/dispatch-batches"),
  createBatch: (campaignId: string) =>
    post<DispatchBatch>("/api/v1/admin/dispatch-batches", { campaignId }),
  dispatch: (id: string) =>
    post<DispatchBatch>(`/api/v1/admin/dispatch-batches/${id}/dispatch`),
  deliveries: () =>
    request<CommunityDelivery[]>("/api/v1/admin/community/deliveries"),
  confirmArrival: (id: string, body: CommunityArrivalRequest) =>
    post(`/api/v1/admin/community/dispatch-batches/${id}/arrival`, body),
  confirmAllocation: (id: string) =>
    post(`/api/v1/admin/community/deliveries/${id}/allocation-draft/confirm`),
  pickupPlans: () => request<DeliveryPlan[]>("/api/v1/pickup/delivery-plans"),
  lookupPickup: (deliveryPlanId: string, orderNo: string) =>
    request<PickupLookup>(
      `/api/v1/pickup/orders/lookup?deliveryPlanId=${encodeURIComponent(deliveryPlanId)}&orderNo=${encodeURIComponent(orderNo)}`,
    ),
  lookupPickupCode: (pickupPointId: string, code: string, orderNo?: string) =>
    post<PickupLookup>("/api/v1/pickup/orders/lookup", {
      pickupPointId,
      code,
      ...(orderNo ? { orderNo } : {}),
    }),
  verifyPickup: (body: {
    orderId: string;
    deliveryPlanId: string;
    code: string;
    pickupRequestId: string;
    items: Array<{ catalogSkuId: string; quantity: number }>;
  }) => post("/api/v1/pickup/verify", body),
  pickupRecords: (query: { page: number; pageSize: number; orderNo?: string }) =>
    request<QueuePage<PickupRecord>>(
      `/api/v1/pickup/records?${new URLSearchParams({
        page: String(query.page),
        pageSize: String(query.pageSize),
        ...(query.orderNo ? { orderNo: query.orderNo } : {}),
      })}`,
      {},
      true,
    ),
  dashboard: () => request<{activeAreas:number;activePoints:number;activeCampaigns:number;pendingOrders:number;campaigns:Array<{id:string;title:string;cutoffAt:string;status:string}>;stages:Array<{label:string;count:number}>}>("/api/v1/admin/dashboard"),
  access: () => request<AccessSnapshot>("/api/v1/admin/me/access"),
  accessRoles: () => request<Array<AccessRole & {staffCount: number}>>("/api/v1/admin/access/roles"),
  permissionCatalog: () => request<PermissionDefinition[]>("/api/v1/admin/access/permissions"),
  saveAccessRole: (id: string | null, body: {name: string; description: string; scope: string; permissions: string[]; status: string; version?: number}) => request<AccessRole>(`/api/v1/admin/access/roles${id ? `/${id}` : ""}`, {method: id ? "PATCH" : "POST", body: JSON.stringify(body)}),
  deleteAccessRole: (id: string) => request<{deleted: boolean}>(`/api/v1/admin/access/roles/${id}`, {method: "DELETE"}),
  staff: () => request<InternalStaff[]>("/api/v1/admin/staff"),
  createStaff: (body: {
    displayName: string;
    username: string;
    phone: string;
    role: StaffRole;
  accessRoleId?: string;
    pickupPointIds: string[];
  }) =>
    post<{ staff: InternalStaff; temporaryPassword: string }>(
      "/api/v1/admin/staff",
      body,
    ),
  updateStaff: (
    id: string,
    body: Partial<
      Pick<
        InternalStaff,
        "displayName" | "phone" | "role" | "accessRoleId" | "status" | "pickupPointIds"
      >
    > & { reason?: string },
  ) =>
    request<InternalStaff>(`/api/v1/admin/staff/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  resetStaffCredential: (id: string, reason: string) =>
    post<{ staff: InternalStaff; temporaryPassword: string }>(
      `/api/v1/admin/staff/${id}/reset-password`,
      { reason },
    ),
  archiveStaff: (id: string, reason: string) =>
    request<{ archived: boolean }>(`/api/v1/admin/staff/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason }),
    }),
  quality: () => request<QualityCase[]>("/api/v1/admin/quality-cases"),
  acceptQuality: (id: string, note: string) =>
    post(`/api/v1/admin/quality-cases/${id}/accept`, { note }),
  decideQuality: (id: string, approved: boolean, note: string) =>
    post(`/api/v1/admin/quality-cases/${id}/decision`, { approved, note }),
  refundQuality: (id: string) =>
    post<QualityCase>(`/api/v1/admin/quality-cases/${id}/refund`),
  cancellations: () =>
    request<CancellationRequest[]>(
      "/api/v1/admin/community/cancellation-requests",
    ),
  registerCancellation: (orderId: string, reason: string) =>
    post(`/api/v1/admin/community/orders/${orderId}/cancellation/register`, { reason }),
  reviewCancellation: (orderId: string, approved: boolean, note: string) =>
    post(`/api/v1/admin/community/orders/${orderId}/cancellation/review`, {
      approved,
      note,
    }),
  refundCancellation: (orderId: string) =>
    post<CancellationRequest>(
      `/api/v1/admin/community/orders/${orderId}/cancellation/refund`,
    ),
  pickupWindows: () =>
    request<PickupWindow[]>("/api/v1/admin/community/pickup-windows"),
  extendPickup: (orderId: string, body: { deadlineAt: string; note: string }) =>
    post<PickupWindow>(
      `/api/v1/admin/community/orders/${orderId}/pickup-extension`,
      body,
    ),
  disposePickup: (
    orderId: string,
    body: { action: "REFUND" | "LOSS"; note: string },
  ) =>
    post<PickupWindow>(
      `/api/v1/admin/community/orders/${orderId}/pickup-disposition`,
      body,
    ),
  executePickupRefund: (orderId: string) =>
    post<PickupWindow>(
      `/api/v1/admin/community/orders/${orderId}/pickup-refund`,
    ),
  exceptions: () =>
    request<FulfillmentException[]>("/api/v1/admin/fulfillment-exceptions"),
  refundException: (id: string, note: string) =>
    post(`/api/v1/admin/fulfillment-exceptions/${id}/refund`, {
      confirmationNote: note,
    }),
  finance: (query: { cursor?: string; pageSize?: number; status?: string; orderId?: string; reference?: string } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
    return request<FinancePage<RefundHistoryRow>>(`/api/v1/admin/finance/refunds?${params}`);
  },
  checkManualRefund: (type: "FULL" | "PARTIAL", id: string) => post<{status: string}>(`/api/v1/admin/finance/refunds/${type}/${id}/check`),
  retryManualRefund: (type: "FULL" | "PARTIAL", id: string) => post<{status: string}>(`/api/v1/admin/finance/refunds/${type}/${id}/retry`),
  ledger: (query: { cursor?: string; pageSize?: number; referenceId?: string } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== "") params.set(key, String(value));
    return request<FinancePage<LedgerTransaction>>(`/api/v1/admin/finance/ledger?${params}`);
  },
  manualNotifications: () =>
    request<Notification[]>("/api/v1/admin/notifications/manual"),
  retryNotification: (id: string) =>
    post<Notification>(`/api/v1/admin/notifications/${id}/retry`),
  completeNotification: (
    id: string,
    value: {
      note: string;
      channel: "WECHAT_CUSTOMER_SERVICE" | "EXTERNAL_CRM" | "OTHER_APPROVED_CHANNEL";
      externalReference: string;
      result: "REACHED" | "USER_ACKNOWLEDGED" | "RESOLVED";
    },
  ) =>
    post<Notification>(`/api/v1/admin/notifications/${id}/manual-complete`, {
      ...value,
    }),
  updateServiceAreaInterest: (
    id: string,
    body: { status: "CONTACTED" | "CLOSED"; note: string },
  ) =>
    post<ServiceAreaInterest>(`/api/v1/admin/service-area-interests/${id}/status`, body),
  audits: () => request<AuditLog[]>("/api/v1/admin/audit-logs"),
};
