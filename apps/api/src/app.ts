import { registerAccessRoutes } from "./routes/access-routes.js";
import { attachAccess } from "./modules/auth/access-control.js";
import { PRODUCT_DETAIL_IMAGE_MAX_BYTES, ProductImages } from "./modules/media/product-images.js";
import { registerProductImageRoutes } from "./routes/product-image-routes.js";
import { registerMerchandisingRoutes } from "./routes/merchandising-routes.js";
import { registerProfileRoutes } from "./routes/profile-routes.js";
import { WechatApiPhoneExchange, type WechatPhoneExchange } from "./modules/auth/wechat-phone.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from "fastify";
import { identifierSchema } from "@hometown/api-contracts";
import { BusinessError } from "@hometown/domain";
import type { AppConfig } from "./config.js";
import { WebSessions, requiresReauthentication } from "./modules/auth/web-session.js";
import { LoginProtection, securityHash } from "./modules/auth/login-protection.js";
import { AdminAuthService } from "./modules/auth/admin-auth.js";
import { readDemoActor, requireActor } from "./modules/auth/auth.js";
import { StaffService } from "./modules/auth/staff-service.js";
import { runWithInternalWriteActor } from "./modules/auth/internal-write-context.js";
import { AuthService, WechatApiCodeExchange, type WechatCodeExchange } from "./modules/auth/wechat-auth.js";
import { NoopCampaignScheduler, RedisCampaignScheduler, type CampaignScheduler } from "./modules/campaigns/campaign-scheduler.js";
import { CampaignService } from "./modules/campaigns/campaign-service.js";
import { MysqlStore } from "./modules/core/mysql-store.js";
import { MemoryStore, type CommerceStore } from "./modules/core/store.js";
import { operationalErrorDiagnostics, operationalErrorText } from "./modules/core/operational-error.js";
import { LedgerService } from "./modules/finance/ledger-service.js";
import { CommunityFulfillmentService } from "./modules/fulfillment/community-fulfillment-service.js";
import { CommunityOperationsService } from "./modules/fulfillment/community-operations-service.js";
import { CommunityQualityService } from "./modules/fulfillment/community-quality-service.js";
import { calculateNetSalesSnapshot } from "./modules/catalog/catalog-sales.js";
import { createCatalogViews } from "./modules/catalog/catalog-views.js";
import { DeliveryPlanService } from "./modules/fulfillment/delivery-plan-service.js";
import { FulfillmentService } from "./modules/fulfillment/fulfillment-service.js";
import { NotificationService } from "./modules/notifications/notification-service.js";
import { DisabledSubscriptionMessageProvider, WechatSubscriptionMessageProvider, type SubscriptionMessageProvider } from "./modules/notifications/wechat-subscription-provider.js";
import { OrderService } from "./modules/orders/order-service.js";
import { MockPaymentProvider, WechatPaymentProvider, type PaymentProvider } from "./modules/payments/payment-provider.js";
import { PaymentService } from "./modules/payments/payment-service.js";
import { createAmapReverseLocationAdapter, createGeoSearch } from "./modules/service-areas/geo-search.js";
import type { ReverseLocationAdapter } from "./modules/service-areas/pickup-location-validation.js";
import { registerAuthRoutes } from "./routes/auth-routes.js";
import { registerCommunityRoutes } from "./routes/community-routes.js";
import { registerFinanceRoutes } from "./routes/finance-routes.js";
import { registerFulfillmentRoutes } from "./routes/fulfillment-routes.js";
import { registerOrderRoutes } from "./routes/orders-routes.js";
import { registerPublicCatalogRoutes } from "./routes/public-catalog-routes.js";
import { createReconciliationRunner } from "./modules/core/reconciliation-runner.js";
import { registerServiceAreaRoutes } from "./routes/service-area-routes.js";
import { registerCatalogRoutes } from "./routes/catalog-routes.js";
import { registerConsumerRoutes } from "./routes/consumer-routes.js";
import { registerCampaignRoutes } from "./routes/campaign-routes.js";
import { registerDeliveryPlanRoutes } from "./routes/delivery-plan-routes.js";
import { registerStaffRoutes } from "./routes/staff-routes.js";
import { registerPaymentRoutes } from "./routes/payment-routes.js";
import { registerQualityExceptionRoutes } from "./routes/quality-exception-routes.js";
import { registerInterestRoutes } from "./routes/interest-routes.js";
import { registerNotificationRoutes } from "./routes/notification-routes.js";
import { registerAuditRoutes } from "./routes/audit-routes.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody: string;
  }
}
export interface AppDependencies {
  config: AppConfig;
  store?: CommerceStore;
  scheduler?: CampaignScheduler;
  logger?: FastifyServerOptions["logger"];
  /** Local runners supply simulated locations through the same validation path. */
  reverseLocationAdapter?: ReverseLocationAdapter;
  geoSearch?: ReturnType<typeof createGeoSearch>;
  wechatCodeExchange?: WechatCodeExchange;
  wechatPhoneExchange?: WechatPhoneExchange;
  subscriptionMessageProvider?: SubscriptionMessageProvider;
  paymentProvider?: PaymentProvider;
}

export async function hasReadyAdminBootstrap(store: CommerceStore): Promise<boolean> {
  return (
    await Promise.all(
      (await store.listInternalStaff()).map(async (staff) => {
        if (staff.status !== "ACTIVE" || staff.role !== "SUPER_ADMIN") return false;
        const [user, credential] = await Promise.all([
          store.getUser(staff.userId),
          store.findAdminCredentialByUserId(staff.userId),
        ]);
        return Boolean(
          user?.status === "ACTIVE" &&
            credential &&
            credential.legacyDisabled !== true &&
            !credential.mustChangePassword &&
            credential.roles.length === 1 &&
            credential.roles[0] === "SUPER_ADMIN" &&
            credential.authorizationVersion === staff.authorizationVersion,
        );
      }),
    )
  ).some(Boolean);
}

/**
 * The application test server has no external map capability.  This fixture is
 * deliberately available only to NODE_ENV=test and never selected by a normal
 * development or production process.  Feature tests that exercise failures
 * inject an explicit adapter instead.
 */
function createDeterministicTestReverseLocationAdapter(): ReverseLocationAdapter {
  return {
    async reverse(latitude, longitude) {
      // Browser and API fixtures use several coordinates inside the same
      // test-only East-District service area. This adapter exists solely to
      // keep deterministic tests independent of an external provider; path
      // mismatch cases inject their own adapter explicitly.
      const directoryRegionCode = "110101";
      return {
        status: "MAPPED",
        coordinateSystem: "GCJ-02",
        latitude: Number(latitude.toFixed(6)),
        longitude: Number(longitude.toFixed(6)),
        providerAdministrativeId: directoryRegionCode,
        directoryRegionCode,
        displayAddress: "测试行政目录位置",
      };
    },
  };
}

export async function buildApp(
  dependencies: AppDependencies,
): Promise<FastifyInstance> {
  const { config } = dependencies;
  const imageStorageOptions = {
    storageQuotaBytes: config.PRODUCT_IMAGE_STORAGE_QUOTA_BYTES,
    minimumFreeBytes: config.PRODUCT_IMAGE_MIN_FREE_BYTES,
  };
  const productImages = new ProductImages(config.PRODUCT_IMAGE_DIR, undefined, imageStorageOptions);
  const detailImages = new ProductImages(config.PRODUCT_IMAGE_DIR, '/api/v1/product-images/', {
    maxUploadBytes: PRODUCT_DETAIL_IMAGE_MAX_BYTES,
    maxStoredBytes: PRODUCT_DETAIL_IMAGE_MAX_BYTES,
    maxWidth: 1200,
    maxHeight: 20_000,
    maxInputPixels: 40_000_000,
    uploadErrorMessage: '请上传有效的 JPEG、PNG 或 WebP 详情长图（最多 10 MB、宽度不超过 1200 像素）',
    ...imageStorageOptions,
  });
  const profileImages = new ProductImages(resolve(config.PRODUCT_IMAGE_DIR, "profiles"), "/api/v1/profile-images/", imageStorageOptions);
  await Promise.all([productImages.initialize(), detailImages.initialize(), profileImages.initialize()]);
  const app = Fastify({
    logger:
      dependencies.logger ?? (config.NODE_ENV === "test"
        ? false
        : {
            level: config.LOG_LEVEL,
            serializers: {
              req: (request) => ({
                method: request.method,
                // Never serialize query strings: pickup-code lookups have a
                // legacy GET form and their code must not enter application logs.
                url: (request.url ?? "").split("?", 1)[0] ?? "",
                requestId: request.id,
              }),
            },
            redact: [
              "req.headers.authorization",
              "req.headers.x-csrf-token",
              "req.body.password",
              "req.body.currentPassword",
              "req.body.newPassword",
              "req.body.passwordChangeToken",
              "req.body.challenge",
              "req.body.code",
              "req.body.phoneCode",
              "req.body.phoneNumber",
              "req.body.openid",
              "req.headers.cookie",
              "res.headers.set-cookie",
            ],
          }),
    genReqId: () => randomUUID(),
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 1_048_576,
  });
  const store: CommerceStore =
    dependencies.store ??
    (config.DATA_STORE === "mysql"
      ? MysqlStore.create(config.DATABASE_URL!, {
          payloadWarningBytes: config.AGGREGATE_PAYLOAD_WARNING_BYTES,
          payloadCriticalBytes: config.AGGREGATE_PAYLOAD_CRITICAL_BYTES,
          onPayloadAlert: (event) => app.log.warn(
            { aggregatePayloadBytes: event.payloadBytes, tier: event.tier },
            "aggregate payload capacity threshold exceeded",
          ),
        })
      : new MemoryStore(false));
  const persistenceMode = await store.getPersistenceMode?.() ?? "LEGACY";
  const maintenanceMode = config.MAINTENANCE_MODE || persistenceMode === "PREPARED" ||
    (persistenceMode === "ENTITY" && !config.SINGLE_WRITER_CONFIRMED);
  if (config.CATALOG_ADMIN_ONLY) {
    const staffAuthPaths = new Set([
      "/api/v1/auth/admin/challenge", "/api/v1/auth/admin/login", "/api/v1/auth/admin/session",
      "/api/v1/auth/admin/reauthenticate", "/api/v1/auth/admin/complete-password-change", "/api/v1/auth/admin/logout",
    ]);
    const deploymentPaths = new Set(["/health/ready", "/health/reconciliation"]);
    const simpleAdminPaths = new Set(["dashboard", "me/access", "me/change-password", "region-directory", "geo/search", "geo/reverse",
      "service-areas", "pickup-points", "catalog/skus", "catalog/categories", "campaigns", "campaign-groups", "product-images", "product-detail-images"]);
    const allowedResourcePath = /^(service-areas\/[^/]+\/order-status|pickup-points\/[^/]+|catalog\/categories\/[^/]+|campaigns\/[^/]+(?:\/open)?|campaign-groups\/[^/]+)$/;
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0]!;
      const resource = path.startsWith("/api/v1/admin/") ? path.slice("/api/v1/admin/".length) : "";
      if (!(deploymentPaths.has(path) || staffAuthPaths.has(path) || simpleAdminPaths.has(resource) || allowedResourcePath.test(resource))) {
        return reply.code(503).send({ code: "CATALOG_ADMIN_ONLY", message: "当前仅开放商品配置，交易尚未开通" });
      }
    });
  }
  if (maintenanceMode) {
    app.addHook("onRequest", async (request, reply) => {
      if (request.url.startsWith("/health")) return;
      reply.header("retry-after", "60").code(503).send({
        error: { code: "MAINTENANCE_MODE", message: "系统正在维护，请稍后重试" },
      });
    });
  }
  const holder: { campaigns?: CampaignService } = {};
  let scheduler: CampaignScheduler = maintenanceMode
    ? new NoopCampaignScheduler()
    : dependencies.scheduler ?? new NoopCampaignScheduler();
  if (!maintenanceMode && !dependencies.scheduler && config.QUEUE_DRIVER === "redis")
    scheduler = new RedisCampaignScheduler(
      config.REDIS_URL!,
      async (id, version) => {
        if (!holder.campaigns) throw new Error("团期服务尚未初始化");
        await holder.campaigns.close(id, true, version);
      },
    );
  const campaigns = new CampaignService(store, scheduler);
  holder.campaigns = campaigns;
  const orders = new OrderService(store, campaigns, config.PICKUP_AUTO_CONFIRM_48H, config.HOME_DELIVERY_RATES_CENTS);
  const ledger = new LedgerService();
  const subscription: SubscriptionMessageProvider =
    dependencies.subscriptionMessageProvider ??
    (!config.CATALOG_ADMIN_ONLY && config.WECHAT_SUBSCRIBE_ENABLED && config.WECHAT_APP_ID && config.WECHAT_APP_SECRET
      ? new WechatSubscriptionMessageProvider(config)
      : new DisabledSubscriptionMessageProvider(!config.WECHAT_SUBSCRIBE_ENABLED));
  const notifications = new NotificationService(store, subscription);
  const fulfillment = new FulfillmentService(
    store,
    config.PICKUP_CODE_SECRET,
    ledger,
    notifications,
  );
  const communityFulfillment = new CommunityFulfillmentService(
    store,
    config.PICKUP_CODE_SECRET,
    notifications,
  );
  const communityQuality = new CommunityQualityService(store);
  const deliveryPlans = new DeliveryPlanService(store);
  const unavailablePayment = () => {
    throw new BusinessError("INVALID_STATE_TRANSITION", "支付尚未开放", 503);
  };
  const disabledPayments: PaymentProvider = {
    name: "wechat",
    initiate: unavailablePayment,
    parseNotification: unavailablePayment,
    refund: unavailablePayment,
    queryRefund: unavailablePayment,
    parseRefundNotification: unavailablePayment,
  };
  const provider =
    config.CATALOG_ADMIN_ONLY ? disabledPayments : dependencies.paymentProvider ??
    (config.PAYMENT_PROVIDER === "wechat"
      ? new WechatPaymentProvider({
          appId: config.WECHAT_APP_ID!,
          mchid: config.WECHAT_PAY_MCHID!,
          certificateSerial: config.WECHAT_PAY_CERT_SERIAL!,
          privateKeyPath: config.WECHAT_PAY_PRIVATE_KEY_PATH!,
          publicKeyId: config.WECHAT_PAY_PUBLIC_KEY_ID!,
          publicKeyPath: config.WECHAT_PAY_PUBLIC_KEY_PATH!,
          apiV3Key: config.WECHAT_PAY_API_V3_KEY!,
          notifyUrl: config.WECHAT_PAY_NOTIFY_URL!,
          refundNotifyUrl: config.WECHAT_PAY_REFUND_NOTIFY_URL!,
          merchantName: config.WECHAT_PAY_MERCHANT_NAME!,
        })
      : new MockPaymentProvider());
  const payments = new PaymentService(store, provider, ledger, notifications);
  const communityOperations = new CommunityOperationsService(
    store,
    payments,
    notifications,
  );
  campaigns.setRefundHandler(async (store, id) => {
    await payments.ensureOrderRefundIntent(store, id);
  });
  campaigns.setPostponeNotificationHandler(async (transactionStore, campaign, plan) => {
    await notifications.enqueueCampaign(
      transactionStore,
      "CAMPAIGN_POSTPONED",
      campaign.id,
      plan,
      `campaign-postponed:${campaign.id}:${campaign.version}`,
    );
  });
  const authService =
    config.AUTH_PROVIDER === "wechat"
      ? new AuthService(
          store,
          dependencies.wechatCodeExchange ??
            new WechatApiCodeExchange(
              config.WECHAT_APP_ID!,
              config.WECHAT_APP_SECRET!,
            ),
          config.AUTH_SESSION_TTL_SECONDS,
          dependencies.wechatPhoneExchange ?? new WechatApiPhoneExchange(config.WECHAT_APP_ID!, config.WECHAT_APP_SECRET!),
          config.PRIVACY_NOTICE_VERSION,
        )
      : null;
  const adminAuthService = new AdminAuthService(
    store,
    config.STAFF_SESSION_TTL_SECONDS,
  );
  const webSessions = new WebSessions(config);
  const loginProtection = new LoginProtection(config.STAFF_CHALLENGE_BITS, config.QUEUE_DRIVER === "redis" ? config.REDIS_URL : undefined);
  await loginProtection.initialize();
  const staffService = new StaffService(store);

  const audit = (
    request: FastifyRequest,
    actorId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    beforeData: unknown,
    afterData: unknown,
  ) =>
    store.saveAuditLog({
      id: randomUUID(),
      actorId,
      action,
      resourceType,
      resourceId,
      requestId: request.id,
      beforeData,
      afterData,
      createdAt: new Date().toISOString(),
    });
  const auditInTransaction = (
    transactionStore: CommerceStore,
    request: FastifyRequest,
    actorId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    beforeData: unknown,
    afterData: unknown,
  ) =>
    transactionStore.saveAuditLog({
      id: randomUUID(),
      actorId,
      action,
      resourceType,
      resourceId,
      requestId: request.id,
      beforeData,
      afterData,
      createdAt: new Date().toISOString(),
    });
  campaigns.setPostponeAuditHandler(
    async (transactionStore, context, before, after) => {
      await transactionStore.saveAuditLog({
        id: randomUUID(),
        actorId: context.actorId,
        action: "CAMPAIGN_POSTPONED",
        resourceType: "CAMPAIGN",
        resourceId: after.id,
        requestId: context.requestId,
        beforeData: before,
        afterData: after,
        createdAt: await transactionStore.databaseNow(),
      });
    },
  );
  campaigns.setActionAuditHandler(
    async (transactionStore, context, action, before, after) => {
      await transactionStore.saveAuditLog({
        id: randomUUID(),
        actorId: context.actorId,
        action: `CAMPAIGN_${action}`,
        resourceType: "CAMPAIGN",
        resourceId: after.id,
        requestId: context.requestId,
        beforeData: before,
        afterData: {
          ...after,
          ...(context.reason ? { reason: context.reason } : {}),
        },
        createdAt: await transactionStore.databaseNow(),
      });
    },
  );
  const rejectExternalEvidence = async (
    request: FastifyRequest,
    actorId: string,
    resourceType: string,
    resourceId: string,
    body: unknown,
  ) => {
    const visit = (value: unknown): boolean =>
      !!value &&
      typeof value === "object" &&
      (Array.isArray(value)
        ? value.some(visit)
        : Object.entries(value as Record<string, unknown>).some(
            ([key, nested]) =>
              key.toLowerCase() === "evidenceurl" || visit(nested),
          ));
    if (visit(body)) {
      await audit(
        request,
        actorId,
        "COMMUNITY_EVIDENCE_URL_REJECTED",
        resourceType,
        resourceId,
        null,
        { hasEvidenceUrl: true },
      );
      throw new BusinessError(
        "EVIDENCE_URL_NOT_ALLOWED",
        "社区团购仅支持文字说明，不接受外部证据链接",
        400,
      );
    }
  };
  const assertPointAccess = async (
    actor: { userId: string; roles: readonly string[] },
    pointId: string,
  ) => {
    const point = (await store.listPickupPoints()).find(
      (v) => v.id === pointId,
    );
    const user = await store.getUser(actor.userId);
    if (
      !point ||
      point.status !== "ACTIVE" ||
      !user ||
      user.status !== "ACTIVE"
    )
      throw new BusinessError("FORBIDDEN", "当前负责人或自提点不可用", 403);
    if (
      !actor.roles.includes("SUPER_ADMIN") &&
      !(await store.hasActivePickupPointAssignment(actor.userId, pointId))
    )
      throw new BusinessError("FORBIDDEN", "当前负责人没有该自提点权限", 403);
  };
  const { publicPlan, campaignView, publicCampaignView } = createCatalogViews(store);

  app.decorateRequest("rawBody", "");
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (request, body, done) => {
      const raw = typeof body === "string" ? body : body.toString("utf8");
      request.rawBody = raw;
      try {
        done(null, JSON.parse(raw));
      } catch {
        done(
          new BusinessError("VALIDATION_ERROR", "请求体不是有效的 JSON", 400),
          undefined,
        );
      }
    },
  );
  await app.register(cors, {
    origin: config.NODE_ENV === "production" ? false : true,
  });
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(rateLimit, {
    global: true,
    max: config.RATE_LIMIT_MAX,
    timeWindow: "1 minute",
    keyGenerator: (request) => request.ip,
  });
  app.decorateRequest("actor", null);
  app.addHook("onSend", async (request, reply) => {
    // The id is generated by Fastify for every request; overwrite any caller
    // supplied header so support references cannot be forged or confused.
    reply.header("x-request-id", request.id);
  });
  if (config.REQUIRE_HTTPS)
    app.addHook("onRequest", async (request) => {
      const value = request.headers["x-forwarded-proto"];
      const protocol = Array.isArray(value)
        ? value[0]
        : value?.split(",")[0]?.trim();
      if (protocol !== "https")
        throw new BusinessError(
          "HTTPS_REQUIRED",
          "HTTPS connection required",
          426,
        );
  });
  app.decorateRequest("staffAuthorization", undefined);
  app.decorateRequest("staffSession", null);
  app.addHook("onRequest", (request, _reply, done) => {
    const cookieAuthorization = webSessions.authorization(request);
    const bearer = request.headers.authorization;
    const publicLogin = ["/api/v1/auth/admin/login", "/api/v1/auth/admin/complete-password-change"].includes(request.url.split("?")[0]!);
    if (cookieAuthorization && bearer) { done(new BusinessError("FORBIDDEN", "请使用单一登录身份", 403)); return; }
    if (publicLogin) { request.actor = null; runWithInternalWriteActor(null, done); return; }
    if (!cookieAuthorization && !bearer) {
      request.actor = config.AUTH_PROVIDER === "demo" ? readDemoActor(request) : null;
      runWithInternalWriteActor(request.actor, done);
      return;
    }
    let revokedSessionHash: string | undefined;
    void store.readSnapshot(async (snapshot) => {
      if (cookieAuthorization) {
        const origin = webSessions.assertSameOrigin(request, false);
        const actor = await adminAuthService.authenticate(cookieAuthorization, snapshot, hash => { revokedSessionHash = hash; }, origin);
        if (!actor) return null;
        request.staffAuthorization = cookieAuthorization;
        request.staffSession = await snapshot.getActiveAuthSession(securityHash(cookieAuthorization.slice(7)));
        return attachAccess(snapshot, { ...actor, sessionTokenHash: request.staffSession!.tokenHash, webOrigin: origin });
      }
      // Only the WeChat consumer contract uses HTTP Bearer authentication.
      return authService ? authService.authenticate(bearer, snapshot) : null;
    }).then(async actor => {
      if (revokedSessionHash) await store.deleteAuthSession(revokedSessionHash);
      request.actor = actor;
      runWithInternalWriteActor(actor, done);
    }, (error: Error) => done(error));
  });
  app.addHook("preValidation", async (request, reply) => {
    if (!request.staffSession) return;
    reply.header("cache-control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) webSessions.assertCsrf(request);
    if (requiresReauthentication(request.method, request.routeOptions.url ?? "")) {
      if (!request.staffSession.reauthenticatedUntil || Date.parse(request.staffSession.reauthenticatedUntil) <= Date.now())
        throw new BusinessError("REAUTH_REQUIRED", "此操作需要再次验证登录密码", 403);
      if (request.actor) request.actor.requireFreshAuthentication = true;
    }
  });
  registerAccessRoutes(app, store);
  app.setErrorHandler((error, request, reply) => {
    // @fastify/rate-limit throws a framework error rather than a BusinessError.
    // Preserve its protocol status at the product boundary instead of allowing
    // the generic handler below to turn normal back-pressure into a 500.
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 429
    ) {
      reply.header("Retry-After", "60");
      return reply.status(429).send({
        code: "RATE_LIMITED",
        message: "请求过于频繁，请稍后再试",
        requestId: request.id,
      });
    }
    if (!(error instanceof BusinessError) && typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 413)
      return reply.status(413).send({ code: "VALIDATION_ERROR", message: "请求内容过大", requestId: request.id });
    if (error instanceof BusinessError && error.code === "REAUTH_REQUIRED") reply.header("x-reauthentication-required", "1");
    if (error instanceof BusinessError)
      return reply
        .status(error.statusCode)
        .send({
          code: error.code,
          message: error.message,
          requestId: request.id,
          ...(error.details === undefined ? {} : { details: error.details }),
        });
    if (typeof error === "object" && error !== null && "issues" in error)
      return reply
        .status(400)
        .send({
          code: "VALIDATION_ERROR",
          message: "请求参数不正确",
          requestId: request.id,
          details: error.issues,
        });
    request.log.error(
      { error: operationalErrorDiagnostics(error), requestId: request.id },
      "unhandled request error",
    );
    return reply
      .status(500)
      .send({
        code: "INTERNAL_ERROR",
        message: "服务暂时不可用",
        requestId: request.id,
      });
  });
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async (_request, reply) => {
    const reconciliationState = reconciliation.getReadinessState();
    const reconciliationStale =
      !reconciliationState.lastCompletedAt ||
      Date.now() - Date.parse(reconciliationState.lastCompletedAt) > 150_000;
    const probe = async (check: () => Promise<"ok" | "degraded">): Promise<"ok" | "degraded"> => {
      try {
        return await check();
      } catch (error) {
        app.log.warn({ error: operationalErrorText(error) }, "readiness dependency check failed");
        return "degraded";
      }
    };
    const dependencies: Record<string, "ok" | "degraded"> = {
      loginProtection: await loginProtection.health(),
      dataStore: await probe(() => store.health()),
      queue: await probe(() => scheduler.health()),
      reconciliation:
        reconciliationState.lastError || reconciliationStale ? "degraded" : "ok",
    };
    if (config.NODE_ENV === "production") {
      const managedSuperAdmin = await hasReadyAdminBootstrap(store);
      Object.assign(dependencies, {
        adminBootstrap: managedSuperAdmin ? "ok" : "degraded",
      });
      if (!managedSuperAdmin)
        return reply.status(503).send({
          status: "degraded",
          code: "ADMIN_BOOTSTRAP_REQUIRED",
          message: "尚未配置受管的 ACTIVE 超级管理员",
          dependencies,
        });
    }
    if (
      dependencies.dataStore !== "ok" ||
      dependencies.queue !== "ok" ||
      reconciliationState.lastError ||
      reconciliationStale
    )
      return reply.status(503).send({ status: "degraded", dependencies });
    return { status: "ok", dependencies };
  });
  registerProductImageRoutes(app, { productImages, detailImages, profileImages, store });
  registerMerchandisingRoutes(app, {
    store,
    images: productImages,
  });
  registerProfileRoutes(app, {
    store,
    images: profileImages,
    authService,
  });
  registerAuthRoutes(app, {
    authService,
    adminAuthService,
    privacyNoticeVersion: config.PRIVACY_NOTICE_VERSION,
    webSessions, loginProtection,
    staffLogoutOnly: config.CATALOG_ADMIN_ONLY,
  });
  const listPickupPointManagerDirectory = async (serviceAreaId?: string) => {
    const [points, assignments, staff] = await Promise.all([
      store.listPickupPoints(serviceAreaId),
      store.listStaffPickupPointAssignments(),
      store.listInternalStaff(),
    ]);
    return points.map((point) => {
      const managerIds = new Set(assignments.filter((value) => value.pickupPointId === point.id).map((value) => value.staffUserId));
      const managers = staff.filter((value) => managerIds.has(value.userId) && value.role === "PICKUP_MANAGER" && !value.archivedAt)
        .sort((left, right) => left.displayName.localeCompare(right.displayName, "zh-CN"));
      const managerNames = managers.map((value) => value.displayName);
      return {
        ...point,
        photoUrl: point.photoUrl ?? null,
        contactName: managerNames.length ? `${managerNames.join("、")}${managers.length > 1 ? "（关联冲突）" : ""}` : "",
        contactPhone: managers.length === 1 ? managers[0]!.phone : "",
        managerNames,
        managerConflict: managers.length > 1,
      };
    });
  };
  registerPublicCatalogRoutes(app, {
    readSnapshot: work => store.readSnapshot(work),
    campaigns,
    getSalesSnapshot: () => calculateNetSalesSnapshot(store),
    listServiceAreas: () => store.listServiceAreas(),
    listProductCategories: () => store.listProductCategories(),
    listPickupPoints: async (id) => (await listPickupPointManagerDirectory(id)).map((point) => {
      Reflect.deleteProperty(point, "managerNames");
      Reflect.deleteProperty(point, "managerConflict");
      point.photoUrl = point.photoUrl ?? null;
      return point;
    }),
    getDeliveryPlanByCampaign: (id) => store.getDeliveryPlanByCampaign(id),
    withCampaignItems: publicCampaignView,
    publicDeliveryPlan: publicPlan,
  });
  registerOrderRoutes(app, {
    store,
    orders,
    payments,
    audit,
    rejectCommunityExternalEvidence: rejectExternalEvidence,
  });
  registerFulfillmentRoutes(app, {
    store,
    fulfillment,
    assertActivePickupPointAccess: assertPointAccess,
  });
  registerCommunityRoutes(app, {
    store,
    communityFulfillment,
    communityOperations,
    assertActivePickupPointAccess: assertPointAccess,
    rejectCommunityExternalEvidence: rejectExternalEvidence,
  });
  registerFinanceRoutes(app, store, payments);

  // Browser integration tests may prepare a persisted expiry fact, but the
  // product action itself is always performed through the operator/finance UI.
  // This route is intentionally absent from development and production apps.
  if (config.NODE_ENV === "test")
    app.post(
      "/__test/community/orders/:id/expire-pickup-window",
      async (request) => {
        requireActor(request, ["SUPER_ADMIN"]);
        const orderId = identifierSchema.parse(
          (request.params as { id: string }).id,
        );
        return {
          data: await store.transaction(async (transactionStore) => {
            const window =
              await transactionStore.getCommunityPickupWindowForUpdate(orderId);
            if (!window)
              throw new BusinessError("RESOURCE_NOT_FOUND", "领取窗口不存在", 404);
            if (!["ACTIVE", "EXTENDED"].includes(window.status))
              throw new BusinessError(
                "INVALID_STATE_TRANSITION",
                "当前领取窗口不能设为逾期待处理",
                409,
              );
            window.status = "EXPIRED_PENDING";
            window.deadlineAt = new Date(Date.now() - 1_000).toISOString();
            await transactionStore.saveCommunityPickupWindow(window);
            return window;
          }),
        };
      },
    );

  const geoSearch = config.NODE_ENV === "development" && dependencies.geoSearch
    ? dependencies.geoSearch
    : createGeoSearch();
  const reverseLocationAdapter =
    dependencies.reverseLocationAdapter ??
    (config.NODE_ENV === "test"
      ? createDeterministicTestReverseLocationAdapter()
      : createAmapReverseLocationAdapter());
  registerServiceAreaRoutes(app, {
    store,
    config,
    geoSearch,
    reverseLocationAdapter,
    hasCustomReverseLocationAdapter: Boolean(dependencies.reverseLocationAdapter),
    detailImages,
    listPickupPointManagerDirectory,
    auditInTransaction,
  });
  registerCatalogRoutes(app, { store, detailImages, auditInTransaction });
  registerConsumerRoutes(app, { store, auditInTransaction });
  registerCampaignRoutes(app, { store, campaigns, communityFulfillment, campaignView, audit });
  registerDeliveryPlanRoutes(app, { store, deliveryPlans, auditInTransaction, publicPlan });
  registerStaffRoutes(app, { staffService });
  registerPaymentRoutes(app, { payments, provider });
  registerQualityExceptionRoutes(app, { store, communityQuality, payments, rejectExternalEvidence });
  registerInterestRoutes(app, { store, config });
  registerNotificationRoutes(app, { store, notifications, subscription });
  registerAuditRoutes(app, store);

  const reconciliation = createReconciliationRunner({
    app,
    store,
    scheduler,
    orders,
    payments,
    communityOperations,
    notifications,
    maintenanceMode,
    catalogAdminOnly: config.CATALOG_ADMIN_ONLY,
    persistenceMode,
  });
  await reconciliation.start();
  app.addHook("onClose", async () => {
    reconciliation.stop();
    loginProtection.close();
    await scheduler.close();
    await store.close();
  });
  return app;
}
