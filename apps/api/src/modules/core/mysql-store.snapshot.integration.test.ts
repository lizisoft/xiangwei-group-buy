import { RoleService } from "../auth/role-service.js";
import { createAdminCredential, AdminAuthService } from "../auth/admin-auth.js";
import { attachAccess } from "../auth/access-control.js";
import { randomUUID } from "node:crypto";
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { moneyCents } from "@hometown/domain";
import { runWithInternalWriteActor } from "../auth/internal-write-context.js";
import { MysqlStore } from "./mysql-store.js";
import { MemoryStore } from "./store.js";
import type { Order, User } from "./types.js";

const databaseUrl = process.env.INTEGRATION_DATABASE_URL;
const required = process.env.REQUIRE_INTEGRATION_TESTS === "true";
const requireEntityStore = process.env.REQUIRE_ENTITY_STORE_INTEGRATION_TESTS === "true";
const user = (id = randomUUID()): User => ({
  id,
  wechatOpenId: null,
  displayName: null,
  avatarUrl: null,
  profileUpdatedAt: null,
  profileVersion: 0,
  status: "ACTIVE",
  createdAt: new Date().toISOString(),
});
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};
// A bounded race prevents an accidental FOR UPDATE read from hanging the suite.
const promptly = <T>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Read blocked behind an uncommitted writer")), 1500);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

it.runIf(required)("requires real MySQL configuration for snapshot integration", () => {
  expect(databaseUrl).toBeTruthy();
});

describe.skipIf(!databaseUrl)("MysqlStore real isolated aggregate scopes", () => {
  let first: MysqlStore;
  let second: MysqlStore;
  let control: Pool;
  let entity: boolean;
  beforeAll(async () => {
    first = MysqlStore.create(databaseUrl!);
    second = MysqlStore.create(databaseUrl!);
    control = mysql.createPool({ uri: databaseUrl!, timezone: "Z" });
    await first.health();
    const [rows] = await control.query<RowDataPacket[]>("SELECT mode FROM community_entity_store_state WHERE id=1");
    entity = rows[0]?.mode === "ENTITY";
  });
  afterAll(async () => {
    await Promise.all([first.close(), second.close(), control.end()]);
  });
  async function stored() {
    const [rows] = await control.query<RowDataPacket[]>("SELECT CAST(payload AS CHAR) AS payload, CAST(updated_at AS CHAR) AS updatedAt FROM community_product_state WHERE id=1");
    return rows[0];
  }

  async function hasPersistedEntry(collection: "deletedAccessRoleIds" | "sessions" | "passwordChangeTokens", key: string) {
    if (entity) {
      const [rows] = await control.execute<RowDataPacket[]>("SELECT 1 FROM community_entity_records WHERE collection=? AND entity_key=?", [collection, key]);
      return rows.length === 1;
    }
    const state = JSON.parse(String((await stored())!.payload));
    return collection === "deletedAccessRoleIds"
      ? state[collection].includes(key)
      : state[collection].some(([entryKey]: [string, unknown]) => entryKey === key);
  }

  it("skips LEGACY updates for idle polls and reordered keys, but persists a same-size nested edit once", async (context) => {
    if (entity) return context.skip();
    const value = { ...user(), displayName: "甲" };
    // Older rows omit profile defaults. Loading them must not cause a lazy
    // migration on an idle worker pass, even when a user is saved unchanged.
    await first.saveUser({
      id: value.id, status: value.status, displayName: value.displayName,
      wechatOpenId: value.wechatOpenId, createdAt: value.createdAt,
    });
    expect(await second.getUser(value.id)).toEqual(value);
    const before = await stored();
    const pool = (first as unknown as { pool: Pool }).pool;
    const acquire = pool.getConnection.bind(pool);
    const executions: Array<ReturnType<typeof vi.spyOn<PoolConnection, "execute">>> = [];
    const acquisition = vi.spyOn(pool, "getConnection").mockImplementation(async () => {
      const connection = await acquire();
      executions.push(vi.spyOn(connection, "execute"));
      return connection;
    });
    const updates = () => executions.flatMap(spy => spy.mock.calls)
      .filter(call => /^UPDATE community_product_state\b/i.test(String(call[0])));
    try {
      for (let i = 0; i < 3; i++) {
        expect(await first.claimPendingOrderNotifications(0, 1000, randomUUID())).toEqual([]);
      }
      const { displayName, ...fields } = value;
      await first.saveUser({ displayName, ...fields });
      expect(updates()).toHaveLength(0);
      expect(await stored()).toEqual(before);
      expect(first.getAggregatePayloadStatus().payloadBytes).toBe(Buffer.byteLength(String(before!.payload)));

      await first.transaction(async scoped => {
        await scoped.transaction(nested => nested.saveUser({ ...value, displayName: "乙" }));
      });
      expect(updates()).toHaveLength(1);
      expect(await second.getUser(value.id)).toEqual({ ...value, displayName: "乙" });
    } finally {
      executions.forEach(spy => spy.mockRestore());
      acquisition.mockRestore();
    }
  });

  it("rechecks revoked custom permissions after acquiring the cross-connection write lock", async () => {
    const id = randomUUID(); const now = new Date().toISOString();
    const superActor = {userId: "integration-rbac-root", roles: ["SUPER_ADMIN"] as ["SUPER_ADMIN"]};
    const input = {name: `岗位${id}`, description:"",scope:"PLATFORM",permissions:["products.edit"],status:"ACTIVE"};
    const role = await new RoleService(first).save(null,input,superActor,"create-role");
    await first.saveUser(user(id));
    await first.saveInternalStaff({userId:id,staffNo:id,displayName:id,phone:"13800138000",role:"OPERATOR",accessRoleId:role.id,status:"ACTIVE",authorizationVersion:1,createdBy:null,activatedAt:now,suspendedAt:null,suspensionReason:null,createdAt:now,updatedAt:now});
    await first.replaceUserRoles(id,["OPERATOR"],1);
    await first.saveAdminCredential(await createAdminCredential(id,id,"rbac-integration-only-password",["OPERATOR"],false,1));
    const login=await new AdminAuthService(first,3600).login(id,"rbac-integration-only-password");
    if(login.nextAction!=="LOGIN")throw new Error("Expected normal login");
    const actor=await attachAccess(second,await new AdminAuthService(second,3600).authenticate(`Bearer ${login.accessToken}`));
    if(!actor)throw new Error("Expected staff actor");
    actor.requiredPermissions=["products.edit"];
    const locked=gate(); const finish=gate();
    const revoke=first.transaction(async store=>{locked.release();await finish.promise;await new RoleService(store).save(role.id,{...input,permissions:[],version:role.version},superActor,"revoke-role");});
    await locked.promise;
    let wrote=false;
    const staleWrite=runWithInternalWriteActor(actor,()=>second.transaction(async()=>{wrote=true;}));
    const rejected=expect(staleWrite).rejects.toMatchObject({code:"FORBIDDEN"});
    finish.release();await revoke;await rejected;expect(wrote).toBe(false);
    expect((await second.getAccessRole(role.id))?.permissions).toEqual([]);
    expect(await new AdminAuthService(second,3600).authenticate(`Bearer ${login.accessToken}`)).toBeNull();
  });

  it("persists an access-role deletion tombstone across aggregate reload and store reopen", async () => {
    const id = randomUUID();
    const actor = { userId: `integration-root-${id}`, roles: ["SUPER_ADMIN"] as ["SUPER_ADMIN"] };
    const input = { name: `待删除岗位${id.slice(0, 8)}`, description: "", scope: "PLATFORM", permissions: ["products.view"], status: "ACTIVE" };
    const role = await new RoleService(first).save(null, input, actor, `create-${id}`);
    await new RoleService(first).delete(role.id, actor, `delete-${id}`);

    expect(await second.getAccessRole(role.id)).toBeNull();
    expect(await second.listAccessRoles()).not.toContainEqual(expect.objectContaining({ id: role.id }));
    const reopened = MysqlStore.create(databaseUrl!);
    try {
      expect(await reopened.getAccessRole(role.id)).toBeNull();
      expect(await hasPersistedEntry("deletedAccessRoleIds", role.id)).toBe(true);
    } finally {
      await reopened.close();
    }
  });

  it("uses one unlocked snapshot for repeated/nested reads and never persists", async () => {
    const value = { ...user(), wechatOpenId: `snapshot-${randomUUID()}` };
    await first.saveUser(value);
    const before = await stored();
    const pool = (first as unknown as { pool: Pool }).pool;
    const acquire = pool.getConnection.bind(pool);
    const querySpies: Array<ReturnType<typeof vi.spyOn<PoolConnection, "query">>> = [];
    const acquisition = vi.spyOn(pool, "getConnection").mockImplementation(async () => {
      const connection = await acquire();
      querySpies.push(vi.spyOn(connection, "query"));
      return connection;
    });
    try {
      await first.readSnapshot(async scoped => {
        expect(scoped).toBe(first);
        expect(await scoped.getUser(value.id)).toEqual(value);
        expect(await first.getUser(value.id)).toEqual(value);
        await first.readSnapshot(async nested => {
          expect(await nested.listConsumerUsers()).toContainEqual(value);
        });
      });
      expect(acquisition).toHaveBeenCalledTimes(1);
      const queries = querySpies.flatMap(spy => spy.mock.calls.map(call => String(call[0])));
      expect(queries.filter(query => query === "SELECT payload FROM community_product_state WHERE id=1")).toHaveLength(entity ? 0 : 1);
      expect(queries.filter(query => query === "SELECT mode FROM community_entity_store_state WHERE id=1")).toHaveLength(1);
      if (entity) {
        expect(queries).toContain("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      } else {
        expect(queries).toHaveLength(2);
      }
      expect(queries.some(query => /\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query))).toBe(false);
      expect(queries.some(query => /\bFOR\s+UPDATE\b/i.test(query))).toBe(false);
      expect(await stored()).toEqual(before);
    } finally {
      querySpies.forEach(spy => spy.mockRestore());
      acquisition.mockRestore();
    }
  });

  it("keeps overlapping snapshots independent across a committed write on the same store", async () => {
    const value = user();
    const loaded = gate(); const resume = gate();
    const oldRead = first.readSnapshot(async scoped => {
      expect(await scoped.getUser(value.id)).toBeNull();
      loaded.release();
      await resume.promise;
      expect(await scoped.getUser(value.id)).toBeNull();
    });
    await loaded.promise;
    try {
      await first.saveUser(value);
      await first.readSnapshot(async scoped => {
        expect(await scoped.getUser(value.id)).toEqual(value);
      });
    } finally { resume.release(); }
    await oldRead;
  });

  it("does not read uncommitted state or block readers behind the writer row lock", async () => {
    const value = user();
    const written = gate(); const release = gate();
    const writing = first.transaction(async scoped => {
      await scoped.saveUser(value);
      expect(await scoped.readSnapshot(tx => tx.getUser(value.id))).toEqual(value);
      written.release();
      await release.promise;
    });
    await written.promise;
    try {
      const values = await promptly(Promise.all([first.getUser(value.id), second.getUser(value.id)]));
      expect(values).toEqual([null, null]);
    } finally { release.release(); }
    await writing;
    expect(await second.getUser(value.id)).toEqual(value);
  });

  it("serializes independent pool writes and retains both updates", async () => {
    const a = user(); const b = user();
    const held = gate(); const release = gate();
    const writing = first.transaction(async scoped => {
      await scoped.saveUser(a); held.release(); await release.promise;
    });
    await held.promise;
    let secondEntered = false;
    const other = second.transaction(async scoped => {
      secondEntered = true;
      expect(await scoped.getUser(a.id)).toEqual(a);
      await scoped.saveUser(b);
    });
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(secondEntered).toBe(false);
    } finally { release.release(); }
    await Promise.all([writing, other]);
    expect(await first.getUser(a.id)).toEqual(a);
    expect(await first.getUser(b.id)).toEqual(b);
  });

  it.runIf(requireEntityStore)("rejects a business-key collision without overwriting the primary-key row", async () => {
    expect(await first.getPersistenceMode()).toBe("ENTITY");
    const openId = `entity-unique-${randomUUID()}`;
    const original = { ...user(), wechatOpenId: openId };
    const conflicting = { ...user(), wechatOpenId: openId };
    try {
      await first.saveUser(original);
      await expect(first.saveUser(conflicting)).rejects.toMatchObject({ code: "INTEGRITY_VIOLATION" });
      expect(await first.getUser(original.id)).toEqual(original);
      expect(await first.getUser(conflicting.id)).toBeNull();
    } finally {
      await control.execute("DELETE FROM community_entity_records WHERE collection='users' AND entity_key=?", [original.id]);
    }
  });

  it.runIf(requireEntityStore)("keeps SQL order search equivalent to MemoryStore substring search", async () => {
    expect(await first.getPersistenceMode()).toBe("ENTITY");
    const id = randomUUID();
    const userId = `entity-search-user-${id}`;
    const orderId = `entity-search-order-${id}`;
    const createdAt = new Date().toISOString();
    const customer: User = {
      id: userId, wechatOpenId: `entity-search-openid-${id}`, consumerNumber: 987654,
      phoneNumber: "13800123456", phoneVerifiedAt: createdAt, displayName: "张三水果站%_账号",
      status: "ACTIVE", createdAt,
    };
    const order: Order = {
      id: orderId, orderNo: `ORDER-Needle-%_-${id}`, userId, campaignId: `campaign-${id}`,
      serviceAreaId: `area-${id}`, pickupPointId: `point-${id}`, deliveryPlanId: `plan-${id}`,
      status: "COMPLETED", totalCents: moneyCents(1500), items: [], createdAt,
      expiresAt: createdAt, paidAt: createdAt, pickedUpAt: createdAt,
    };
    const memory = new MemoryStore(false);
    try {
      await memory.saveUser(customer);
      await memory.saveOrder(order);
      await first.saveUser(customer);
      await first.saveOrder(order);
      for (const keyword of ["needle", "水站", "三", "0123", "%_"]) {
        const expected = await memory.searchOrders({ keyword, page: 1, pageSize: 10 });
        const actual = await first.searchOrders({ keyword, page: 1, pageSize: 10 });
        expect(actual.items.map((value) => value.id)).toEqual(expected.items.map((value) => value.id));
        expect(actual.total).toBe(expected.total);
      }
    } finally {
      await control.execute("DELETE FROM community_entity_records WHERE (collection='orders' AND entity_key=?) OR (collection='users' AND entity_key=?)", [orderId, userId]);
    }
  });

  it("rolls back writes and reuses the locked snapshot for nested transactions", async () => {
    const value = user();
    await expect(first.transaction(async scoped => {
      await scoped.saveUser(value);
      await scoped.transaction(async nested => {
        expect(await nested.getUser(value.id)).toEqual(value);
      });
      throw new Error("intentional rollback");
    })).rejects.toThrow("intentional rollback");
    expect(await first.getUser(value.id)).toBeNull();
    expect(await second.getUser(value.id)).toBeNull();
  });

  it("rejects writes, ForUpdate, expiry-cleaning getters, and transactions in readonly scopes", async () => {
    const value = user(); const before = await stored();
    await first.readSnapshot(async scoped => {
      await expect(scoped.saveUser(value)).rejects.toThrow(/Readonly/);
      await expect(scoped.getOrderForUpdate("absent")).rejects.toThrow(/Readonly/);
      await expect(scoped.getAuthSession("absent")).rejects.toThrow(/Readonly/);
      await expect(scoped.getPasswordChangeToken("absent")).rejects.toThrow(/Readonly/);
      await expect(scoped.transaction(async () => undefined)).rejects.toThrow(/Readonly/);
    });
    expect(await stored()).toEqual(before);
    expect(await first.getUser(value.id)).toBeNull();
  });

  it("keeps expiry-cleaning getters on the write path", async () => {
    const value = user();
    const tokenHash = randomUUID();
    await first.saveUser(value);
    await first.saveAuthSession({ tokenHash, userId: value.id, expiresAt: "2000-01-01T00:00:00.000Z", createdAt: value.createdAt });
    try {
      expect(await hasPersistedEntry("sessions", tokenHash)).toBe(true);
      expect(await first.getAuthSession(tokenHash)).toBeNull();
      expect(await hasPersistedEntry("sessions", tokenHash)).toBe(false);
    } finally {
      await first.deleteAuthSession(tokenHash);
    }
  });

  it("reads pickup windows without changing aggregate updated_at", async () => {
    const orderId = `pickup-read-${randomUUID()}`;
    await first.saveCommunityPickupWindow({
      orderId, deliveryPlanId: `plan-${orderId}`, arrivedAt: "2026-09-28T00:00:00.000Z",
      deadlineAt: "2026-09-29T00:00:00.000Z", status: "ACTIVE", extensionCount: 0,
      extendedBy: null, extendedAt: null, dispositionBy: null, dispositionAt: null,
      dispositionNote: null, refundExceptionId: null, lossExceptionId: null,
    });
    const before = await stored();
    await first.readSnapshot(async scoped => {
      expect(await scoped.getCommunityPickupWindow(orderId)).toMatchObject({ orderId, status: "ACTIVE" });
    });
    expect(await stored()).toEqual(before);
  });

  it("cleans expired authentication entries in a bounded transaction without deleting live entries", async () => {
    const id = randomUUID();
    const expiredSession = `expired-session-${id}`;
    const liveSession = `live-session-${id}`;
    const expiredPassword = `expired-password-${id}`;
    const livePassword = `live-password-${id}`;
    await first.saveAuthSession({ tokenHash: expiredSession, userId: `user-${id}`, roles: ["USER"], authorizationVersion: 0, expiresAt: "2000-01-01T00:00:00.000Z" });
    await first.saveAuthSession({ tokenHash: liveSession, userId: `user-${id}`, roles: ["USER"], authorizationVersion: 0, expiresAt: "2999-01-01T00:00:00.000Z" });
    await first.savePasswordChangeToken({ tokenHash: expiredPassword, userId: `staff-${id}`, authorizationVersion: 1, expiresAt: "2000-01-01T00:00:00.000Z", createdAt: "1999-01-01T00:00:00.000Z" });
    await first.savePasswordChangeToken({ tokenHash: livePassword, userId: `staff-${id}`, authorizationVersion: 1, expiresAt: "2999-01-01T00:00:00.000Z", createdAt: "2026-09-28T00:00:00.000Z" });
    const expired = await first.readSnapshot(scoped => scoped.listExpiredAuthenticationData("2026-09-28T00:00:00.000Z", 2));
    expect(expired).toEqual({ sessions: [expiredSession], passwordChangeTokens: [expiredPassword] });
    await first.transaction(scoped => scoped.deleteExpiredAuthenticationData("2026-09-28T00:00:00.000Z", expired.sessions, expired.passwordChangeTokens));
    expect(await hasPersistedEntry("sessions", liveSession)).toBe(true);
    expect(await hasPersistedEntry("sessions", expiredSession)).toBe(false);
    expect(await hasPersistedEntry("passwordChangeTokens", livePassword)).toBe(true);
    expect(await hasPersistedEntry("passwordChangeTokens", expiredPassword)).toBe(false);
  });

  it("pure active-session reads reject expiry, revocation and other users without persisting", async () => {
    const a = user(); const b = user();
    const key = randomUUID(); const otherKey = randomUUID();
    await first.saveUser(a); await first.saveUser(b);
    await first.saveAuthSession({tokenHash: key, userId: a.id, roles: ["USER"], authorizationVersion: 0, expiresAt: new Date(Date.now()+60_000).toISOString()});
    await first.saveAuthSession({tokenHash: otherKey, userId: b.id, roles: ["USER"], authorizationVersion: 0, expiresAt: "2000-01-01T00:00:00.000Z"});
    const before = await stored();
    await first.readSnapshot(async scoped => {
      expect(await scoped.getActiveAuthSession(key)).toMatchObject({userId: a.id});
      expect(await scoped.getActiveAuthSession(otherKey)).toBeNull();
      expect(await scoped.getActiveAuthSession(randomUUID())).toBeNull();
    });
    expect(await stored()).toEqual(before);
    await second.saveUser({...a, status: "SUSPENDED"});
    expect(await first.getActiveAuthSession(key)).toBeNull();
    await second.saveUser(a);
    expect(await first.getActiveAuthSession(key)).toMatchObject({userId: a.id});
    await second.deleteAuthSession(key);
    expect(await first.getActiveAuthSession(key)).toBeNull();
    await first.deleteAuthSession(otherKey);
  });

  it("defaults a newly introduced store method to the locked write path", async () => {
    const value = user();
    const method = "snapshotTestFutureWrite";
    Object.defineProperty(MemoryStore.prototype, method, {
      configurable: true,
      value: async function(this: MemoryStore, next: User) { await this.saveUser(next); },
    });
    try {
      const extended = first as unknown as Record<string, (next: User) => Promise<void>>;
      await first.readSnapshot(async () => {
        await expect(extended[method]!(value)).rejects.toThrow(/Readonly/);
      });
      if (entity) {
        await expect(extended[method]!(value)).rejects.toThrow(/entity.*plan|plan.*entity/i);
        expect(await second.getUser(value.id)).toBeNull();
      } else {
        await extended[method]!(value);
        expect(await second.getUser(value.id)).toEqual(value);
      }
    } finally { Reflect.deleteProperty(MemoryStore.prototype, method); }
  });

  it("rejects async work inherited from a completed scope", async () => {
    const resume = gate();
    let lateRead!: Promise<User | null>;
    await first.readSnapshot(async () => {
      lateRead = resume.promise.then(() => first.getUser("absent"));
    });
    const assertion = expect(lateRead).rejects.toThrow(/already completed/);
    resume.release();
    await assertion;
  });

  it("keeps internal-write actor revision checks ahead of mutation", async () => {
    const value = user();
    await expect(runWithInternalWriteActor({ userId: "absent-staff", roles: ["OPERATOR"], authorizationVersion: 1 }, () => first.saveUser(value))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await second.getUser(value.id)).toBeNull();
  });

  it("uses database time inside write snapshots for notification lease checks", async () => {
    await first.transaction(async scoped => {
      const actual = await scoped.databaseNow();
      const [rows] = await control.query<RowDataPacket[]>("SELECT UTC_TIMESTAMP(3) AS now");
      expect(Math.abs(Date.parse(actual) - new Date(rows[0]!.now as Date).getTime())).toBeLessThan(2000);
    });
  });
});
