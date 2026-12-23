import type { AccessRole, PermissionDefinition } from "@hometown/api-contracts";
import type { ConsumerSummary, ConsumerDetail } from "../consumers-page.tsx";
export type { AccessRole, PermissionDefinition, ConsumerSummary, ConsumerDetail };

export interface AccessSnapshot { permissions: string[]; roleId: string; roleName: string; scope: "PLATFORM" | "PICKUP"; isSuperAdmin: boolean }
export type StaffRole =
  | "SUPER_ADMIN"
  | "OPERATOR"
  | "CUSTOMER_SERVICE"
  | "FINANCE"
  | "PICKUP_MANAGER";
export interface ServiceArea {
  id: string;
  regionCode: string;
  name: string;
  status: "ENABLED" | "DISABLED";
  orderEnabled: boolean;
  createdAt: string;
}
export interface PickupPoint {
  photoUrl?: string | null;
  id: string;
  serviceAreaId: string;
  name: string;
  address: string;
  businessHours: string;
  pickupInstructions: string;
  latitude: number;
  longitude: number;
  contactName: string;
  contactPhone: string;
  managerNames?: string[];
  managerConflict?: boolean;
  status: "ACTIVE" | "INACTIVE";
  archivedAt?: string | null;
  capacityPerDay: number | null;
  createdAt: string;
}
export interface GeoPlace {
  title: string;
  address: string;
  latitude: number;
  longitude: number;
  provinceName?: string;
  cityName?: string;
  districtName?: string;
  adcode?: string;
}
export interface RegionDirectoryEntry {
  regionCode: string;
  name: string;
  provinceCode: string;
  provinceName: string;
  cityCode: string;
  cityName: string;
  path: string;
}
export interface CatalogSku {
  id: string;
  createdAt?: string;
  productId: string;
  categoryId?: string | null;
  name: string;
  retailPriceCents: number;
  defaultSellableQuantity: number;
  status: "ACTIVE" | "INACTIVE";
  product: {
    title: string;
    category: string;
    origin: string;
    imageUrl: string | null;
    imageUrls?: string[];
    description?: string;
    detailImageUrls?: string[];
    salesQuantity?: number;
    status: string;
  };
}
export interface ProductCategory {
  id: string;
  name: string;
  iconKey: "basket" | "leaf" | "grain" | "beans" | "ready-food" | "seasoning" | "fruit" | "tools";
  sortOrder: number;
  status: "ACTIVE" | "INACTIVE";
  createdAt: string;
  updatedAt: string;
}
export interface HomepageBanner {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  targetType: "NONE" | "CAMPAIGN" | "CATEGORY";
  targetValue: string | null;
  scope: "ALL" | "SERVICE_AREA";
  serviceAreaId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  sortOrder: number;
  status: "ACTIVE" | "INACTIVE";
  version: number;
  createdAt: string;
  updatedAt: string;
}
export type CampaignInput = {
    title: string;
    serviceAreaId: string;
    pickupPointId: string;
    cutoffAt: string;
    dispatchAt: string;
    estimatedArrivalStartAt: string | null;
    estimatedArrivalEndAt: string | null;
    minTotalQuantity: number;
    failureAction: "CANCEL_AND_REFUND" | "POSTPONE";
    items: Array<{
      catalogSkuId: string;
      retailPriceCents: number;
      sellableQuantity: number;
    }>;
  };
export type CampaignGroupInput = {
  title: string;
  cutoffAt: string;
  groupingMode: "PER_POINT" | "ALL_POINTS";
  minTotalQuantity: number;
  failureAction: "CANCEL_AND_REFUND" | "POSTPONE";
  points: Array<{ pickupPointId: string; dispatchAt: string; estimatedArrivalStartAt: string | null; estimatedArrivalEndAt: string | null }>;
  items: Array<{ catalogSkuId: string; retailPriceCents: number; stockByPoint: Array<{ pickupPointId: string; sellableQuantity: number }> }>;
};
export interface Campaign {
  id: string;
  campaignGroupId?: string;
  campaignGroupVersion?: number | null;
  groupingMode?: "PER_POINT" | "ALL_POINTS";
  groupPaidQuantity?: number;
  createdAt?: string;
  title: string;
  serviceAreaId: string;
  cutoffAt: string;
  dispatchAt: string;
  estimatedArrivalStartAt: string | null;
  estimatedArrivalEndAt: string | null;
  minTotalQuantity: number;
  failureAction: "CANCEL_AND_REFUND" | "POSTPONE";
  status: string;
  version: number;
  postponementCount?: number;
  paidQuantity?: number;
  items: Array<{
    skuId: string;
    title: string;
    skuName: string;
    category?: string;
    origin?: string;
    unitPriceCents: number;
    stock: number;
    soldQuantity: number;
    paidQuantity?: number;
  }>;
  deliveryPlan: DeliveryPlan | null;
}
export interface DeliveryPlan {
  id: string;
  createdAt?: string;
  campaignId: string;
  serviceAreaId: string;
  pickupPointId: string;
  status: "SITE_CONFIRMED" | "VEHICLE_BOOKED" | "IN_TRANSIT" | "ARRIVED";
  siteName: string;
  address: string;
  vehicleOrderNo: string | null;
  logisticsPlatform: string | null;
  driverName: string | null;
  driverPhone: string | null;
  vehiclePlate: string | null;
  estimatedArrivalAt: string | null;
  dispatchedAt: string | null;
  arrivedAt: string | null;
}
export interface Order {
  id: string;
  orderNo: string;
  campaignId: string;
  pickupPointId: string;
  deliveryPlanId: string;
  status: string;
  totalCents: number;
  homeDelivery?: {
    shippingFeeCents: number;
    address?: { regionName: string; recipient: string; phone: string; addressLine: string };
    shipment: { carrier: string; trackingNumber: string; submittedAt: string; deliveredAt: string | null } | null;
  };
  consumerNumber?: number | null;
  maskedPhone?: string | null;
  phoneNumber?: string;
  customerName?: string | null;
  paidAt: string | null;
  expiresAt?: string;
  createdAt?: string;
  pickedUpAt?: string | null;
  campaignTitle?: string | null;
  pickupPointName?: string | null;
  deliveryPlan?: {
    id: string;
    campaignId: string;
    pickupPointId: string;
    status: string;
    siteName: string;
    address: string;
    arrivalStartAt: string | null;
    arrivalEndAt: string | null;
    estimatedArrivalAt: string | null;
  } | null;
  qualityDeadlineAt?: string | null;
  pickupDeadlineAt?: string | null;
  pickupWindowOpen?: boolean;
  pickupWindow?: PickupWindow | null;
  cancellation?: {
    status: string;
    reason: string;
    reviewNote: string | null;
    requestedAt: string;
    refundId: string | null;
  } | null;
  fulfillmentExceptions?: Array<{
    id: string;
    status: string;
    sourceStage: string;
    responsibility: string;
    resolutionNote: string | null;
    items: Array<{
      catalogSkuId: string;
      fulfilledQuantity: number;
      exceptionQuantity: number;
      refundedQuantity: number;
      reason: string | null;
    }>;
  }>;
  partialRefunds?: Array<{
    id: string;
    exceptionId: string;
    status: string;
    amountCents: number;
  }>;
  communityQualityCases?: QualityCase[];
  pickupReceipts?: Array<{
    id: string;
    pickedUpAt: string;
    qualityDeadlineAt: string;
    qualityWindowOpen: boolean;
    quantity: number;
    items: Array<{ skuId: string; quantity: number }>;
  }>;
  items: Array<{
    skuId?: string;
    productId?: string;
    productTitle?: string | null;
    skuName?: string;
    name: string;
    quantity: number;
    unitPriceCents?: number;
    amountCents?: number;
    fulfilledQuantity: number;
    pickedUpQuantity: number;
    exceptionQuantity: number;
    refundedQuantity: number;
  }>;
}
export interface InternalStaff {
  userId: string;
  staffNo: string;
  displayName: string;
  phone: string;
  role: StaffRole;
  accessRoleId?: string;
  status: "PASSWORD_SETUP_REQUIRED" | "ACTIVE" | "SUSPENDED";
  pickupPointIds: string[];
  createdAt: string;
  archivedAt?: string | null;
}
export interface CommunityDelivery {
  id: string;
  createdAt?: string;
  estimatedArrivalAt?: string | null;
  arrivalConfirmedAt?: string | null;
  campaignId: string;
  campaignTitle: string;
  pickupPointId: string;
  status: DeliveryPlan["status"];
  siteName: string;
  address: string;
  dispatchBatchId: string | null;
  arrivalConfirmed: boolean;
  communityDeliveryId: string | null;
  allocationDraftStatus: "PENDING_OPERATOR_CONFIRMATION" | "CONFIRMED" | null;
  expectedItems: Array<{
    catalogSkuId: string;
    title: string;
    skuName: string;
    expectedQuantity: number;
  }>;
}
export type CommunityArrivalItem = {
  catalogSkuId: string;
  receivedQuantity: number;
  rejectedQuantity: number;
  shortQuantity: number;
  damagedQuantity: number;
  reason:
    | "SHORT_RECEIPT"
    | "PICKUP_POINT_REJECTED"
    | "TRANSIT_DAMAGE"
    | null;
  evidenceNote: string | null;
};
export type CommunityArrivalRequest = {
  receivedBy: string;
  confirmationNote: string | null;
  items: CommunityArrivalItem[];
  /** Present only for a SUPER_ADMIN emergency proxy confirmation. */
  emergencyReason?: string;
};
export interface DispatchBatch {
  id: string;
  campaignId: string;
  serviceAreaId: string;
  status: "DRAFT" | "IN_TRANSIT" | "ARRIVED" | "CLOSED";
  createdAt: string;
}
export interface QualityCase {
  homeDeliveredAt?: string | null;
  id: string;
  orderId: string;
  orderNo: string | null;
  status: string;
  /** Provider-facing partial-refund fact, if finance has started execution. */
  financeRefundStatus: string | null;
  /** Status of every provider refund obligation attached to this quality case. */
  financeRefundStatuses?: string[];
  refundAmountCents: number | null;
  financialFactsError: string | null;
  refundAmountKind: "PENDING" | "RECORDED" | null;
  refundStatus: string | null;
  registeredAt: string;
  acceptanceNote: string | null;
  decisionNote: string | null;
  items: Array<{
    catalogSkuId: string;
    name: string;
    quantity: number;
    reason: string;
    description: string;
  }>;
}
export interface CancellationRequest {
  id: string;
  orderId: string;
  orderNo: string | null;
  reason: string;
  status: string;
  requestedAt: string;
  reviewNote: string | null;
  refundAmountCents: number | null;
  financialFactsError: string | null;
  refundAmountKind: "PENDING" | "RECORDED" | null;
  refundStatus: string | null;
  items: Array<{catalogSkuId: string; name: string; quantity: number}>;
}
export interface PickupWindow {
  orderId: string;
  deliveryPlanId: string;
  arrivedAt: string;
  deadlineAt: string;
  status: string;
  extensionCount: number;
  dispositionNote: string | null;
  orderNo: string | null;
  orderStatus: string | null;
  pickupPointId: string | null;
  pickupPointName: string | null;
  nextResponsibility: "OPERATOR" | "FINANCE" | null;
  refundExceptionId: string | null;
  refundAmountCents: number | null;
  financialFactsError: string | null;
  refundAmountKind: "PENDING" | "RECORDED" | null;
  refundStatus: string | null;
}
export interface FinanceRefundFacts {
  refundAmountCents: number | null;
  financialFactsError: string | null;
  refundAmountKind: "PENDING" | "RECORDED" | null;
  refundStatus: string | null;
}
export interface FulfillmentException {
  financeRefundFacts?: FinanceRefundFacts;
  refundAmountKind?: FinanceRefundFacts["refundAmountKind"];
  refundStatus?: string | null;
  id: string;
  campaignId: string;
  orderId: string | null;
  sourceStage: string;
  status: string;
  responsibility: string;
  registeredAt: string;
  resolutionNote: string | null;
  orderNo: string | null;
  pickupPointId: string | null;
  pickupPointName: string | null;
  refundAmountCents: number | null;
  financialFactsError?: string | null;
  items: Array<{
    catalogSkuId: string;
    name: string;
    expectedQuantity: number;
    acceptedQuantity: number;
    rejectedQuantity: number;
    shortQuantity: number;
    damagedQuantity: number;
    affectedQuantity: number;
    unitPriceCents: number | null;
    amountCents: number | null;
    reason: string;
    description: string;
  }>;
}
export interface PackingLabel {
  orderId: string;
  orderNo: string;
  pickupPointId: string | null;
  fulfillmentMethod?: "HOME" | "PICKUP";
  pickupPointName: string | null;
  paidAt: string;
  items: Array<{
    catalogSkuId: string;
    name: string;
    quantity: number;
  }>;
}
export interface Refund {
  id: string;
  orderId: string;
  providerRefundNo: string;
  status: string;
  amountCents: number;
  createdAt: string;
}
export interface FinancePage<T> { items: T[]; total: number; nextCursor: string | null; pageSize: number }
export interface RefundHistoryRow extends Refund { refundType: "FULL" | "PARTIAL"; manualProviderStatus?: string | null; manualHoldReason?: string | null; lastError?: string | null; manualRetryAttempts?: number }
export interface LedgerTransaction {
  id: string;
  referenceId: string;
  orderId?: string | null;
  orderNo?: string | null;
  refundNo?: string | null;
  eventType: string;
  createdAt: string;
  debitCents: number;
  creditCents: number;
  isBalanced: boolean;
  lines: Array<{
    accountCode: string;
    direction: "DEBIT" | "CREDIT";
    amountCents: number;
  }>;
}
export interface AuditLog {
  id: string;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  requestId: string;
  beforeData: unknown;
  afterData: unknown;
  createdAt: string;
}
export interface Notification {
  id: string;
  orderId: string;
  orderNo: string | null;
  userDisplay: string;
  type: string;
  title: string;
  status: string;
  createdAt: string;
  deliveryAttempts: number;
  lastDeliveryError: string | null;
  lastActivityAt: string;
  manualCompletedAt: string | null;
  manualCompletedBy: string | null;
  manualCompletionNote: string | null;
  manualCompletionChannel: string | null;
  manualCompletionExternalReference: string | null;
  manualCompletionResult: string | null;
  providerSubmissionStartedAt: string | null;
  providerResultRecordedAt: string | null;
  submissionUnknownReason: string | null;
}
export interface ServiceAreaInterest {
  id: string;
  regionText: string;
  contactName: string;
  maskedContactPhone: string;
  privacyConsentedAt: string;
  status: "NEW" | "CONTACTED" | "CLOSED";
  createdAt: string;
  statusNote: string | null;
  statusChangedAt: string | null;
}
export interface PickupLookup {
  id: string;
  orderNo: string;
  deliveryPlanId: string;
  status: string;
  items: Array<{
    skuId: string;
    name: string;
    quantity: number;
    readyQuantity: number;
    alreadyPickedQuantity: number;
    remainingPickupQuantity: number;
    exceptionQuantity: number;
  }>;
}
export interface PickupRecord {
  id: string;
  orderNo: string;
  campaignTitle: string;
  pickupPointId: string;
  pickupPointName: string;
  pickedUpAt: string;
  verifierName: string;
  items: Array<{ skuId: string; name: string; quantity: number }>;
}
