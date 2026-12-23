import type { AccessRole } from "@hometown/api-contracts";
import type {
  AdminCredential,
  AuditLog,
  AuthSession,
  Campaign,
  CampaignGroup,
  CampaignItem,
  CatalogSku,
  CheckoutBatch,
  CommunityAllocationDraft,
  CommunityCancellationRequest,
  CommunityDeliveryConfirmation,
  CommunityPickupReceipt,
  CommunityPickupWindow,
  CommunityQualityCase,
  DeliveryPlan,
  DispatchBatch,
  FulfillmentAllocation,
  FulfillmentException,
  HomepageBanner,
  InternalStaff,
  LedgerTransaction,
  NotificationPreference,
  Order,
  OrderLine,
  OrderNotification,
  OrderRefund,
  PartialRefund,
  PasswordChangeToken,
  Payment,
  PaymentBatch,
  PickupCredential,
  PickupPoint,
  PrivacyConsent,
  ProductCategory,
  Role,
  ServiceArea,
  ServiceAreaInterest,
  StaffPickupPointAssignment,
  User,
} from "./types.js";

export const STORE_READ_METHODS: ReadonlySet<string> = new Set([
  "findUserByWechatOpenId",
  "listConsumerUsers",
  "getUsersByIds",
  "searchConsumerUsers",
  "findConsumerUserByPublicNumber",
  "findOtherConsumerUserByPhone",
  "listConsumerUsersMissingPublicNumbers",
  "hasDuplicateConsumerPublicNumbers",
  "getUser",
  "getActiveAuthSession",
  "getPrivacyConsent",
  "findAdminCredential",
  "findAdminCredentialByUserId",
  "getAccessRole",
  "listAccessRoles",
  "getInternalStaff",
  "listInternalStaff",
  "listStaffPickupPointAssignments",
  "hasActivePickupPointAssignment",
  "listServiceAreas",
  "listPickupPoints",
  "listCatalogSkus",
  "getCatalogSku",
  "listProductCategories",
  "getProductCategory",
  "listHomepageBanners",
  "getHomepageBanner",
  "listCampaigns",
  "listCampaignGroups",
  "getCampaignGroup",
  "listCampaignsByStatus",
  "countCampaignsByServiceAreaStatuses",
  "countActiveCampaignReferencesForCatalogSku",
  "countInProgressDeliveryForPickupPoint",
  "getCampaign",
  "hasCampaignBusinessReferences",
  "getCampaignItem",
  "getIdempotency",
  "listOrdersByCampaign",
  "listOrdersByUser",
  "listOrders",
  "searchOrders",
  "countOrdersByStatus",
  "listPickupCodeCandidates",
  "getNetSalesQuantities",
  "listExpiredPendingOrders",
  "getOrder",
  "getOrderByNo",
  "getCheckoutBatchByOutTradeNo",
  "listOrderLinesByCampaign",
  "listOrderDeliveryFacts",
  "getPaymentByOrder",
  "getCheckoutBatch",
  "getCheckoutBatchByOrder",
  "getPaymentBatchByCheckoutBatch",
  "getOrderRefundByOrder",
  "getOrderRefund",
  "getOrderRefundByProviderNo",
  "listOrderRefunds",
  "listPendingOrderRefunds",
  "listRefundingOrders",
  "getPartialRefund",
  "getPartialRefundByProviderNo",
  "listPartialRefunds",
  "listPartialRefundsByOrder",
  "listPartialRefundsByException",
  "listPendingPartialRefunds",
  "listLedgerTransactions",
  "listFinanceRefundPage",
  "listFinanceLedgerPage",
  "findLatestAudit",
  "listAuditLogs",
  "getDeliveryPlan",
  "getDeliveryPlanByCampaign",
  "listDeliveryPlans",
  "listDeliveryPlansByCampaigns",
  "getDispatchBatch",
  "listDispatchBatches",
  "getPickupCredential",
  "getCommunityPickupWindow",
  "listExpiredAuthenticationData",
  "listCommunityPickupReceipts",
  "listCommunityPickupReceiptsByOrder",
  "listPickupReceiptOrderPage",
  "getCommunityDeliveryConfirmationByBatch",
  "getFulfillmentException",
  "listFulfillmentExceptions",
  "listFulfillmentAllocations",
  "listOperationsQueue",
  "listCommunityPickupWindowsPastDeadline",
  "listCommunityPickupWindowsDueBy",
  "listCommunityPickupWindowsByStatus",
  "listCommunityCancellationRequests",
  "listPendingCommunityCancellationRequests",
  "getCommunityQualityCaseByOrderRequest",
  "listCommunityQualityCases",
  "listCommunityQualityCasesByOrder",
  "getServiceAreaInterest",
  "listServiceAreaInterests",
  "listServiceAreaInterestPage",
  "listServiceAreaInterestsByUser",
  "getOrderNotification",
  "listOrderNotificationsByUser",
  "listManualOrderNotifications",
  "getNotificationPreference",
  "pickupRecordExists",
]);

export interface IdempotencyRecord {
  fingerprint: string;
  orderId: string;
  checkoutBatchId?: string;
}

export interface OrderDeliveryFacts {
  partialRefunds: PartialRefund[];
  qualityCases: CommunityQualityCase[];
  pickupReceipts: CommunityPickupReceipt[];
  cancellations: CommunityCancellationRequest[];
  pickupWindows: CommunityPickupWindow[];
  exceptions: FulfillmentException[];
  allocations: FulfillmentAllocation[];
  deliveryPlans: DeliveryPlan[];
}

export interface NewOrderLine {
  id: string;
  catalogSkuId: string;
  productId: string;
  title: string;
  skuName: string;
  quantity: number;
  unitPriceCents: number;
  amountCents: number;
  imageUrl?: string | null;
}

export interface OperationsQueueTypes {
  cancellations: CommunityCancellationRequest;
  quality: CommunityQualityCase;
  windows: CommunityPickupWindow;
  exceptions: FulfillmentException;
  notifications: OrderNotification;
}

export interface OperationsQueueQuery {
  page: number;
  pageSize: number;
  status?: string | undefined;
  allowedStatuses?: readonly string[];
  sourceStage?: "PICKUP_ARRIVAL" | "CUSTOMER_CLAIM" | undefined;
}

export interface StoreOrderSearchQuery {
  userId?: string | undefined;
  beforeCreatedAt?: string | undefined;
  beforeId?: string | undefined;
  status?: string | undefined;
  statuses?: readonly string[] | undefined;
  /** Include orders with a quality case or partial refund alongside the selected statuses. */
  includeAfterSale?: boolean | undefined;
  excludeStatuses?: readonly string[] | undefined;
  campaignId?: string | undefined;
  pickupPointId?: string | undefined;
  serviceAreaId?: string | undefined;
  catalogSkuId?: string | undefined;
  orderNo?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  dateType?: "CREATED_AT" | "PAID_AT" | undefined;
  keyword?: string | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface StoreOrderSearchPage {
  items: Order[];
  total: number;
  page: number;
  pageSize: number;
  hasMore?: boolean;
  nextCursor?: { createdAt: string; id: string } | null;
}

export interface ConsumerSearchPage {
  items: User[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PickupReceiptOrderPage {
  items: Array<{ receipt: CommunityPickupReceipt; order: Order }>;
  total: number;
  page: number;
  pageSize: number;
}

export interface PickupCodeCandidate {
  order: Order;
  codeHash: string;
}

export interface OperationsQueuePage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ServiceAreaInterestPageQuery {
  page: number;
  pageSize: number;
  status?: ServiceAreaInterest["status"];
}
export type ServiceAreaInterestPage = OperationsQueuePage<ServiceAreaInterest>;

export interface FinanceRefundPageQuery {
  limit: number;
  status?: string;
  orderId?: string;
  reference?: string;
  cursor?: string;
}
export interface FinanceRefundPage {
  items: Array<(OrderRefund | PartialRefund) & { refundType: "FULL" | "PARTIAL" }>;
  total: number;
  nextCursor: string | null;
  pageSize: number;
}

export interface FinanceLedgerPageQuery {
  limit: number;
  referenceId?: string;
  cursor?: string;
}
export interface FinanceLedgerEntry extends LedgerTransaction {
  orderId: string | null;
  orderNo: string | null;
  refundNo: string | null;
}
export interface FinanceLedgerPage {
  items: FinanceLedgerEntry[];
  total: number;
  nextCursor: string | null;
  pageSize: number;
}

export interface StoreLifecycle {
  getAggregatePayloadStatus?(): { payloadBytes: number | null; tier: "ok" | "warning" | "critical" };
  readSnapshot<T>(work: (store: CommerceStore) => Promise<T>): Promise<T>;
  listOperationsQueue<K extends keyof OperationsQueueTypes>(
    kind: K,
    query: OperationsQueueQuery,
  ): Promise<OperationsQueuePage<OperationsQueueTypes[K]>>;
  transaction<T>(work: (store: CommerceStore) => Promise<T>): Promise<T>;
  health(): Promise<"ok">;
  databaseNow(): Promise<string>;
  close(): Promise<void>;
  getPersistenceMode?(): Promise<"LEGACY" | "PREPARED" | "ENTITY">;
}

export interface AuthUserStore {
  findUserByWechatOpenId(openId: string): Promise<User | null>;
  getUser(id: string): Promise<User | null>;
  listConsumerUsers(): Promise<User[]>;
  getUsersByIds(ids: readonly string[]): Promise<User[]>;
  searchConsumerUsers(query: string, page: number, pageSize: number): Promise<ConsumerSearchPage>;
  findConsumerUserByPublicNumber(number: number): Promise<User | null>;
  findOtherConsumerUserByPhone(phone: string, excludeUserId: string): Promise<User | null>;
  listConsumerUsersMissingPublicNumbers(limit: number): Promise<User[]>;
  hasDuplicateConsumerPublicNumbers(): Promise<boolean>;
  allocateConsumerPublicNumber(userId: string): Promise<number>;
  saveUser(value: User): Promise<void>;
  savePrivacyConsent(userId: string, documentVersion: string): Promise<void>;
  getPrivacyConsent(userId: string, documentVersion: string): Promise<PrivacyConsent | null>;
  getAuthSession(tokenHash: string): Promise<AuthSession | null>;
  getActiveAuthSession(tokenHash: string): Promise<AuthSession | null>;
  saveAuthSession(value: AuthSession): Promise<void>;
  deleteAuthSession(tokenHash: string): Promise<void>;
  deleteAuthSessionsByUser(userId: string): Promise<void>;
  getPasswordChangeToken(tokenHash: string): Promise<PasswordChangeToken | null>;
  listExpiredAuthenticationData(
    now: string,
    limit: number,
  ): Promise<{ sessions: string[]; passwordChangeTokens: string[] }>;
  deleteExpiredAuthenticationData(
    now: string,
    sessions: string[],
    passwordChangeTokens: string[],
  ): Promise<number>;
  savePasswordChangeToken(value: PasswordChangeToken): Promise<void>;
  deletePasswordChangeToken(tokenHash: string): Promise<void>;
  findAdminCredential(username: string): Promise<AdminCredential | null>;
  findAdminCredentialByUserId(userId: string): Promise<AdminCredential | null>;
  saveAdminCredential(value: AdminCredential): Promise<void>;
}

export interface StaffAccessStore {
  /**
   * Keep the authorization projection and credential revision in sync.  A
   * revision is supplied only for a real authorization change; ordinary
   * profile edits leave both the revision and extant sessions untouched.
   */
  replaceUserRoles(
    userId: string,
    roles: Role[],
    authorizationVersion?: number,
  ): Promise<void>;
  getAccessRole(id: string): Promise<AccessRole | null>;
  listAccessRoles(): Promise<AccessRole[]>;
  saveAccessRole(value: AccessRole): Promise<void>;
  deleteAccessRole(id: string): Promise<void>;
  getInternalStaff(userId: string): Promise<InternalStaff | null>;
  listInternalStaff(query?: string): Promise<InternalStaff[]>;
  saveInternalStaff(value: InternalStaff): Promise<void>;
  listStaffPickupPointAssignments(staffUserId?: string): Promise<StaffPickupPointAssignment[]>;
  replaceStaffPickupPointAssignments(
    staffUserId: string,
    values: StaffPickupPointAssignment[],
  ): Promise<void>;
  hasActivePickupPointAssignment(userId: string, pickupPointId: string): Promise<boolean>;
}

export interface ServiceAreaCatalogStore {
  listServiceAreas(): Promise<ServiceArea[]>;
  saveServiceArea(value: ServiceArea): Promise<void>;
  updateServiceAreaOrderEnabled(id: string, enabled: boolean): Promise<boolean>;
  listPickupPoints(serviceAreaId?: string): Promise<PickupPoint[]>;
  savePickupPoint(value: PickupPoint): Promise<void>;
  deletePickupPoint(id: string): Promise<boolean>;
  listCatalogSkus(): Promise<CatalogSku[]>;
  getCatalogSku(id: string): Promise<CatalogSku | null>;
  saveCatalogSku(value: CatalogSku): Promise<void>;
  listProductCategories(includeInactive?: boolean): Promise<ProductCategory[]>;
  getProductCategory(id: string): Promise<ProductCategory | null>;
  saveProductCategory(value: ProductCategory): Promise<void>;
  deleteProductCategory(id: string): Promise<boolean>;
  listHomepageBanners(includeInactive?: boolean): Promise<HomepageBanner[]>;
  getHomepageBanner(id: string): Promise<HomepageBanner | null>;
  saveHomepageBanner(value: HomepageBanner): Promise<void>;
  deleteHomepageBanner(id: string, expectedVersion: number): Promise<boolean>;
}

export interface CampaignStore {
  listCampaigns(): Promise<Campaign[]>;
  listCampaignGroups(): Promise<CampaignGroup[]>;
  getCampaignGroup(id: string): Promise<CampaignGroup | null>;
  saveCampaignGroup(value: CampaignGroup): Promise<void>;
  updateCampaignGroup(value: CampaignGroup, expectedVersion: number): Promise<boolean>;
  /** Campaigns in the given statuses only; avoids reading campaign history. */
  listCampaignsByStatus(statuses: readonly string[]): Promise<Campaign[]>;
  countCampaignsByServiceAreaStatuses(serviceAreaId: string, statuses: readonly string[]): Promise<number>;
  countActiveCampaignReferencesForCatalogSku(catalogSkuId: string, statuses: readonly string[]): Promise<number>;
  countInProgressDeliveryForPickupPoint(
    pickupPointId: string,
    planStatuses: readonly string[],
    campaignStatuses: readonly string[],
  ): Promise<number>;
  getCampaign(id: string): Promise<Campaign | null>;
  getCampaignForUpdate(id: string): Promise<Campaign | null>;
  saveCampaign(value: Campaign): Promise<void>;
  updateCampaign(value: Campaign, expectedVersion: number): Promise<boolean>;
  deleteDraftCampaign(id: string, expectedVersion: number): Promise<boolean>;
  hasCampaignBusinessReferences(id: string): Promise<boolean>;
  replaceCampaignItems(campaignId: string, items: CampaignItem[]): Promise<void>;
  getCampaignItem(campaignId: string, catalogSkuId: string): Promise<CampaignItem | null>;
  reserveCampaignInventory(campaignId: string, catalogSkuId: string, quantity: number): Promise<boolean>;
  releaseCampaignInventory(campaignId: string, catalogSkuId: string, quantity: number): Promise<boolean>;
}

export interface OrderStore {
  getIdempotency(actorId: string, key: string): Promise<IdempotencyRecord | null>;
  getIdempotencyForUpdate(actorId: string, key: string): Promise<IdempotencyRecord | null>;
  saveIdempotency(actorId: string, key: string, value: IdempotencyRecord): Promise<void>;
  listOrdersByCampaign(campaignId: string): Promise<Order[]>;
  listOrdersByUser(userId: string): Promise<Order[]>;
  listOrders(limit: number): Promise<Order[]>;
  searchOrders(query: StoreOrderSearchQuery): Promise<StoreOrderSearchPage>;
  countOrdersByStatus(statuses?: readonly string[], excludeStatuses?: readonly string[]): Promise<number>;
  listPickupCodeCandidates(pickupPointId: string, codeHash: string, orderNo?: string): Promise<PickupCodeCandidate[]>;
  getNetSalesQuantities(campaignId?: string): Promise<Map<string, number>>;
  listPickupReceiptOrderPage(
    pickupPointIds: readonly string[],
    orderNo: string | undefined,
    page: number,
    pageSize: number,
  ): Promise<PickupReceiptOrderPage>;
  listExpiredPendingOrders(now: string, limit: number): Promise<Order[]>;
  getOrder(id: string): Promise<Order | null>;
  getOrderForUpdate(id: string): Promise<Order | null>;
  getOrderByNo(orderNo: string): Promise<Order | null>;
  getOrderByNoForUpdate(orderNo: string): Promise<Order | null>;
  getCheckoutBatch(id: string): Promise<CheckoutBatch | null>;
  getCheckoutBatchForUpdate(id: string): Promise<CheckoutBatch | null>;
  getCheckoutBatchByOrder(orderId: string): Promise<CheckoutBatch | null>;
  getCheckoutBatchByOutTradeNo(outTradeNo: string): Promise<CheckoutBatch | null>;
  getCheckoutBatchByOutTradeNoForUpdate(outTradeNo: string): Promise<CheckoutBatch | null>;
  saveCheckoutBatch(value: CheckoutBatch): Promise<void>;
  saveOrder(value: Order): Promise<void>;
  saveOrderStatus(value: Order): Promise<void>;
  transitionOrderStatus(
    id: string,
    expected: Order["status"][],
    next: Order["status"],
    paidAt?: string | null,
  ): Promise<boolean>;
  cancelPendingOrder(id: string): Promise<boolean>;
  markPendingOrderPaid(id: string, paidAt: string): Promise<boolean>;
  saveOrderLines(orderId: string, values: NewOrderLine[]): Promise<void>;
  listOrderLinesByCampaign(campaignId: string): Promise<OrderLine[]>;
  listOrderLinesByCampaignForUpdate(campaignId: string): Promise<OrderLine[]>;
  listOrderLinesByOrderForUpdate(orderId: string): Promise<OrderLine[]>;
  updateOrderLine(value: OrderLine): Promise<boolean>;
  listOrderDeliveryFacts(orderIds: string[]): Promise<OrderDeliveryFacts>;
}

export interface PaymentRefundStore {
  getPaymentByOrder(orderId: string): Promise<Payment | null>;
  getPaymentByOrderForUpdate(orderId: string): Promise<Payment | null>;
  getPaymentBatchByCheckoutBatch(checkoutBatchId: string): Promise<PaymentBatch | null>;
  getPaymentBatchForUpdate(checkoutBatchId: string): Promise<PaymentBatch | null>;
  savePaymentBatch(value: PaymentBatch): Promise<void>;
  savePaymentBatchIfInitiationClaimed(value: PaymentBatch, token: string): Promise<boolean>;
  savePayment(value: Payment): Promise<void>;
  savePaymentIfStatus(value: Payment, expected: Payment["status"][]): Promise<boolean>;
  savePaymentIfInitiationClaimed(value: Payment, claimToken: string): Promise<boolean>;
  claimPaymentCallback(eventId: string, bodyHash: string): Promise<boolean>;
  getOrderRefundByOrder(orderId: string): Promise<OrderRefund | null>;
  getOrderRefund(id: string): Promise<OrderRefund | null>;
  getOrderRefundByProviderNo(providerRefundNo: string): Promise<OrderRefund | null>;
  saveOrderRefund(value: OrderRefund): Promise<void>;
  claimOrderRefundSubmission(
    id: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<boolean>;
  saveOrderRefundIfClaimed(value: OrderRefund, claimToken: string): Promise<boolean>;
  saveOrderRefundIfUnclaimed(value: OrderRefund, now: string): Promise<boolean>;
  saveOrderRefundIfStatus(value: OrderRefund, expected: OrderRefund["status"][]): Promise<boolean>;
  listOrderRefunds(limit: number): Promise<OrderRefund[]>;
  listPendingOrderRefunds(limit: number): Promise<OrderRefund[]>;
  listRefundingOrders(limit: number): Promise<Order[]>;
  getPartialRefund(id: string): Promise<PartialRefund | null>;
  getPartialRefundByProviderNo(providerRefundNo: string): Promise<PartialRefund | null>;
  listPartialRefunds(limit: number): Promise<PartialRefund[]>;
  listPartialRefundsByOrder(orderId: string): Promise<PartialRefund[]>;
  listPartialRefundsByException(exceptionId: string): Promise<PartialRefund[]>;
  listPendingPartialRefunds(limit: number): Promise<PartialRefund[]>;
  savePartialRefund(value: PartialRefund): Promise<void>;
  claimPartialRefundSubmission(
    id: string,
    leaseUntil: string,
    now: string,
    claimToken: string,
  ): Promise<boolean>;
  savePartialRefundIfClaimed(value: PartialRefund, claimToken: string): Promise<boolean>;
  savePartialRefundIfUnclaimed(value: PartialRefund, now: string): Promise<boolean>;
  savePartialRefundIfStatus(value: PartialRefund, expected: PartialRefund["status"][]): Promise<boolean>;
}

export interface FinanceAuditStore {
  listFinanceRefundPage(query: FinanceRefundPageQuery): Promise<FinanceRefundPage>;
  listFinanceLedgerPage(query: FinanceLedgerPageQuery): Promise<FinanceLedgerPage>;
  appendLedgerTransaction(value: LedgerTransaction): Promise<boolean>;
  listLedgerTransactions(referenceId?: string): Promise<LedgerTransaction[]>;
  saveAuditLog(value: AuditLog): Promise<void>;
  findLatestAudit(resourceType: string, resourceId: string, action: string): Promise<AuditLog | null>;
  listAuditLogs(limit: number): Promise<AuditLog[]>;
}

export interface FulfillmentStore {
  getDeliveryPlan(id: string): Promise<DeliveryPlan | null>;
  getDeliveryPlanByCampaign(campaignId: string): Promise<DeliveryPlan | null>;
  listDeliveryPlans(): Promise<DeliveryPlan[]>;
  /** Delivery plans belonging to the given campaigns only. */
  listDeliveryPlansByCampaigns(campaignIds: readonly string[]): Promise<DeliveryPlan[]>;
  saveDeliveryPlan(value: DeliveryPlan): Promise<void>;
  getDispatchBatch(id: string): Promise<DispatchBatch | null>;
  listDispatchBatches(): Promise<DispatchBatch[]>;
  saveDispatchBatch(value: DispatchBatch): Promise<void>;
  getPickupCredential(orderId: string): Promise<PickupCredential | null>;
  savePickupCredential(value: PickupCredential): Promise<void>;
  savePickupRecord(orderId: string, deliveryPlanId: string, verifierId: string): Promise<void>;
  pickupRecordExists(orderId: string): Promise<boolean>;
  getCommunityPickupReceiptByRequestIdForUpdate(
    orderId: string,
    pickupRequestId: string,
  ): Promise<CommunityPickupReceipt | null>;
  listCommunityPickupReceipts(): Promise<CommunityPickupReceipt[]>;
  listCommunityPickupReceiptsByOrder(orderId: string): Promise<CommunityPickupReceipt[]>;
  saveCommunityPickupReceipt(value: CommunityPickupReceipt): Promise<boolean>;
  getCommunityDeliveryConfirmationByBatch(batchId: string): Promise<CommunityDeliveryConfirmation | null>;
  saveCommunityDeliveryConfirmation(value: CommunityDeliveryConfirmation): Promise<boolean>;
  getFulfillmentException(id: string): Promise<FulfillmentException | null>;
  getFulfillmentExceptionForUpdate(id: string): Promise<FulfillmentException | null>;
  getFulfillmentExceptionByOrderRequestForUpdate(
    orderId: string,
    requestId: string,
  ): Promise<FulfillmentException | null>;
  listFulfillmentExceptions(limit: number): Promise<FulfillmentException[]>;
  saveFulfillmentException(value: FulfillmentException): Promise<void>;
  listFulfillmentAllocations(exceptionId: string): Promise<FulfillmentAllocation[]>;
  saveFulfillmentAllocations(values: FulfillmentAllocation[]): Promise<void>;
  markFulfillmentAllocationsRefunded(
    exceptionId: string,
    refund: PartialRefund,
    at: string,
  ): Promise<boolean>;
  getCommunityAllocationDraftByDeliveryForUpdate(deliveryId: string): Promise<CommunityAllocationDraft | null>;
  saveCommunityAllocationDraft(value: CommunityAllocationDraft): Promise<boolean>;
  getCommunityPickupWindowForUpdate(orderId: string): Promise<CommunityPickupWindow | null>;
  getCommunityPickupWindow(orderId: string): Promise<CommunityPickupWindow | null>;
  saveCommunityPickupWindow(value: CommunityPickupWindow): Promise<void>;
  listCommunityPickupWindowsPastDeadline(now: string, limit: number): Promise<CommunityPickupWindow[]>;
  listCommunityPickupWindowsDueBy(from: string, to: string, limit: number): Promise<CommunityPickupWindow[]>;
  listCommunityPickupWindowsByStatus(
    statuses: CommunityPickupWindow["status"][],
    limit: number,
  ): Promise<CommunityPickupWindow[]>;
  getCommunityCancellationRequestByOrderForUpdate(orderId: string): Promise<CommunityCancellationRequest | null>;
  listCommunityCancellationRequests(limit: number): Promise<CommunityCancellationRequest[]>;
  listPendingCommunityCancellationRequests(limit: number): Promise<CommunityCancellationRequest[]>;
  saveCommunityCancellationRequest(value: CommunityCancellationRequest): Promise<boolean>;
  getCommunityQualityCaseByOrderRequest(orderId: string, requestId: string): Promise<CommunityQualityCase | null>;
  getCommunityQualityCaseByOrderRequestForUpdate(
    orderId: string,
    requestId: string,
  ): Promise<CommunityQualityCase | null>;
  getCommunityQualityCaseForUpdate(id: string): Promise<CommunityQualityCase | null>;
  listCommunityQualityCases(limit: number): Promise<CommunityQualityCase[]>;
  listCommunityQualityCasesByOrder(orderId: string): Promise<CommunityQualityCase[]>;
  listCommunityQualityCasesByOrderForUpdate(orderId: string): Promise<CommunityQualityCase[]>;
  saveCommunityQualityCase(value: CommunityQualityCase): Promise<boolean>;
}

export interface NotificationInterestStore {
  saveServiceAreaInterest(value: ServiceAreaInterest): Promise<void>;
  getServiceAreaInterest(id: string): Promise<ServiceAreaInterest | null>;
  listServiceAreaInterests(limit: number): Promise<ServiceAreaInterest[]>;
  listServiceAreaInterestPage(query: ServiceAreaInterestPageQuery): Promise<ServiceAreaInterestPage>;
  listServiceAreaInterestsByUser(userId: string): Promise<ServiceAreaInterest[]>;
  createOrderNotificationIfAbsent(value: OrderNotification): Promise<boolean>;
  saveOrderNotificationIfClaimed(value: OrderNotification, claimToken: string): Promise<boolean>;
  getOrderNotification(id: string): Promise<OrderNotification | null>;
  listOrderNotificationsByUser(userId: string): Promise<OrderNotification[]>;
  listManualOrderNotifications(limit: number): Promise<OrderNotification[]>;
  claimPendingOrderNotifications(
    limit: number,
    leaseDurationMs: number,
    claimToken: string,
  ): Promise<OrderNotification[]>;
  beginOrderNotificationSubmission(input: {
    id: string;
    claimToken: string;
    attemptId: string;
  }): Promise<OrderNotification | null>;
  markOrderNotificationSentIfSubmission(
    id: string,
    attemptId: string,
    receiptId: string | null,
  ): Promise<OrderNotification | null>;
  recordSubmissionUnknownIfSubmission(
    id: string,
    attemptId: string,
    reason: string,
  ): Promise<OrderNotification | null>;
  markOrderNotificationRead(id: string, readAt: string): Promise<void>;
  requeuePendingOrderNotification(id: string, now: string): Promise<OrderNotification | null>;
  markOrderNotificationManualCompleted(
    id: string,
    actorId: string,
    note: string,
    completedAt: string,
    evidence: {
      channel: "WECHAT_CUSTOMER_SERVICE" | "EXTERNAL_CRM" | "OTHER_APPROVED_CHANNEL";
      externalReference: string;
      result: "REACHED" | "USER_ACKNOWLEDGED" | "RESOLVED";
    },
  ): Promise<OrderNotification | null>;
  saveNotificationPreference(value: NotificationPreference): Promise<void>;
  getNotificationPreference(userId: string): Promise<NotificationPreference | null>;
}

/** The complete persistence boundary for the single community group-buy product. */
export interface CommerceStore
  extends StoreLifecycle,
    AuthUserStore,
    StaffAccessStore,
    ServiceAreaCatalogStore,
    CampaignStore,
    OrderStore,
    PaymentRefundStore,
    FinanceAuditStore,
    FulfillmentStore,
    NotificationInterestStore {}
