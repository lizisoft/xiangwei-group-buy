import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createAdminCredential } from "./modules/auth/admin-auth.js";
import { StaffHttpClient } from "./modules/auth/staff-http.test-helper.js";
import { NoopCampaignScheduler } from "./modules/campaigns/campaign-scheduler.js";
import { MemoryStore } from "./modules/core/store.js";

const environment = {
  NODE_ENV: "production",
  CATALOG_ADMIN_ONLY: "true",
  PAYMENT_PROVIDER: "disabled",
  DATA_STORE: "mysql",
  DATABASE_URL: "mysql://fixture:fixture@127.0.0.1/catalog",
  QUEUE_DRIVER: "redis",
  REDIS_URL: "redis://127.0.0.1:1",
  REQUIRE_HTTPS: "true",
  STAFF_WEB_ORIGINS: "https://saas.liziqi.icu",
  AUTH_PROVIDER: "wechat",
  WECHAT_APP_ID: "wxfixture",
  WECHAT_APP_SECRET: "fixture-secret",
  PICKUP_CODE_SECRET: "fixture-pickup-secret",
};

describe("catalog administration launch", () => {
  it("requires an explicit production-only, HTTPS and payment-off state", () => {
    expect(loadConfig(environment).PAYMENT_PROVIDER).toBe("disabled");
    expect(() => loadConfig({ ...environment, CATALOG_ADMIN_ONLY: undefined })).toThrow();
    expect(() => loadConfig({ ...environment, PAYMENT_PROVIDER: "mock" })).toThrow();
    expect(() => loadConfig({ ...environment, STAFF_WEB_ORIGINS: "https://liziqi.icu" })).toThrow();
    expect(() => loadConfig({ ...environment, NODE_ENV: "development" })).toThrow();
    expect(() => loadConfig({ ...environment, REQUIRE_HTTPS: "false" })).toThrow();
  });

  it("requires managed staff and blocks checkout, finance, consumer and provider callbacks", async () => {
    const directory = await mkdtemp(join(tmpdir(), "xwj-admin-gate-"));
    const store = new MemoryStore(false);
    const now = new Date().toISOString();
    const password = "OfflineAdminFixture-593";
    await store.saveUser({ id: "operator", wechatOpenId: null, status: "ACTIVE", createdAt: now });
    await store.saveInternalStaff({ userId: "operator", staffNo: "TEST", displayName: "测试管理员", phone: "13800138000",
      role: "SUPER_ADMIN", status: "PASSWORD_SETUP_REQUIRED", createdAt: now, createdBy: null, activatedAt: null, suspendedAt: null,
      suspensionReason: null, authorizationVersion: 1 });
    await store.replaceUserRoles("operator", ["SUPER_ADMIN"], 1);
    await store.saveAdminCredential(await createAdminCredential("operator", "operator", password, ["SUPER_ADMIN"], true, 1));
    const app = await buildApp({
      logger: false,
      config: { ...loadConfig({ ...environment, PRODUCT_IMAGE_DIR: directory }), QUEUE_DRIVER: "memory" },
      store,
      scheduler: new NoopCampaignScheduler(),
    });
    const headers = { host: "saas.liziqi.icu", "x-forwarded-proto": "https" };
    try {
      for (const path of ["catalog/skus", "service-areas", "pickup-points", "campaigns"]) {
        const response = await app.inject({ method: "GET", url: "/api/v1/admin/" + path, headers });
        expect(response.statusCode, path).toBe(401);
      }
      const staff = new StaffHttpClient(app, "https://saas.liziqi.icu");
      const login = await staff.login("operator", password);
      expect(login.statusCode).toBe(200);
      expect(login.json().data.passwordChangeToken).toEqual(expect.any(String));
      expect(login.cookies.some((cookie) => cookie.name === "__Host-staff-session")).toBe(false);
      expect((await staff.send({ method: "POST", url: "/api/v1/admin/service-areas", payload: { regionCode: "110101" } })).statusCode).toBe(401);
      const newPassword = "OfflineChangedFixture-794";
      expect((await staff.complete(login.json().data.passwordChangeToken, newPassword)).statusCode).toBe(200);
      expect((await new StaffHttpClient(app, "https://saas.liziqi.icu").login("operator", password)).statusCode).toBe(401);
      const activeLogin = await staff.login("operator", newPassword);
      expect(activeLogin.statusCode).toBe(200);
      expect(activeLogin.cookies.some((cookie) => cookie.name === "__Host-staff-session" && cookie.httpOnly && cookie.secure)).toBe(true);
      expect((await staff.send({ method: "POST", url: "/api/v1/admin/service-areas", payload: { regionCode: "110101" } })).statusCode).toBe(201);
      const saved = await staff.send({ method: "POST", url: "/api/v1/admin/catalog/skus", payload: {
        title: "测试", category: "水果", origin: "隔离测试", skuName: "1份", retailPriceCents: 100, defaultSellableQuantity: 20, status: "ACTIVE",
      } });
      expect(saved.statusCode).toBe(201);
      expect(saved.json().data.retailPriceCents).toBe(100);
      expect((await staff.send({ method: "POST", url: "/api/v1/auth/admin/logout", payload: {} })).statusCode).toBe(204);
      expect((await staff.send({ method: "GET", url: "/api/v1/admin/catalog/skus" })).statusCode).toBe(401);
      for (const path of ["orders", "order-checkouts", "auth/wechat/login", "payments/wechat/notify", "payments/wechat/refund-notify", "admin/campaigns/id/cancel"]) {
        const response = await app.inject({ method: "POST", url: "/api/v1/" + path, headers, payload: {} });
        expect(response.statusCode, path).toBe(503);
        expect(response.json().code).toBe("CATALOG_ADMIN_ONLY");
      }
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
