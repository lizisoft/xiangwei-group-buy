import { actorCan } from "../modules/auth/access-control.js";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { BusinessError } from "@hometown/domain";
import { requireActor } from "../modules/auth/auth.js";
import { ensureConsumerPublicNumbers } from "../modules/customers/consumer-directory-service.js";
import type { CommerceStore } from "../modules/core/store.js";
import { maskPhone, type AuditInTransactionFn } from "./route-helpers.js";

export interface ConsumerRouteDependencies {
  store: CommerceStore;
  auditInTransaction: AuditInTransactionFn;
}

export function registerConsumerRoutes(
  app: FastifyInstance,
  dependencies: ConsumerRouteDependencies,
): void {
  const { store, auditInTransaction } = dependencies;
  const consumerSummary = async (user: NonNullable<Awaited<ReturnType<CommerceStore["getUser"]>>>) => ({
    id: user.consumerNumber!,
    maskedPhone: user.phoneNumber ? maskPhone(user.phoneNumber) : null,
    status: user.status,
    createdAt: user.createdAt,
    phoneVerified: Boolean(user.phoneVerifiedAt),
    orderCount: (await store.listOrdersByUser(user.id)).length,
  });
  app.get("/api/v1/admin/consumers", async (request) => {
    requireActor(request, ["SUPER_ADMIN", "CUSTOMER_SERVICE"]);
    const query = z.object({query:z.string().trim().max(80).default(""),page:z.coerce.number().int().min(1).max(100000).default(1),pageSize:z.coerce.number().int().min(1).max(100).default(20)}).parse(request.query);
    await ensureConsumerPublicNumbers(store);
    const result = await store.searchConsumerUsers(query.query, query.page, query.pageSize);
    return {data:{items:await Promise.all(result.items.map(consumerSummary)),total:result.total,page:result.page,pageSize:result.pageSize}};
  });
  app.get("/api/v1/admin/consumers/:id", async (request) => {
    requireActor(request, ["SUPER_ADMIN", "CUSTOMER_SERVICE"]);
    const consumerNumber = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).parse((request.params as {id:string}).id);
    await ensureConsumerPublicNumbers(store);
    const user = await store.findConsumerUserByPublicNumber(consumerNumber);
    if (!user) throw new BusinessError("RESOURCE_NOT_FOUND", "消费者不存在", 404);
    const orders = (await store.listOrdersByUser(user.id)).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,50).map(order => ({orderNo:order.orderNo,status:order.status,totalAmountCents:order.totalCents,createdAt:order.createdAt}));
    return {data:{...await consumerSummary(user),orders}};
  });
  app.get("/api/v1/admin/consumers/:id/phone", async (request) => {
    const actor = requireActor(request, ["SUPER_ADMIN", "CUSTOMER_SERVICE", "OPERATOR", "FINANCE"]);
    const consumerNumber = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).parse((request.params as {id:string}).id);
    await ensureConsumerPublicNumbers(store);
    const user = await store.findConsumerUserByPublicNumber(consumerNumber);
    if (!user) throw new BusinessError("RESOURCE_NOT_FOUND", "消费者不存在", 404);
    if (!actorCan(actor, "consumers.phone.view"))
      throw new BusinessError("FORBIDDEN", "没有查看手机号的权限", 403);
    if (!user.phoneNumber) throw new BusinessError("RESOURCE_NOT_FOUND", "用户尚未绑定手机号", 404);
    await store.transaction(transactionStore => auditInTransaction(
      transactionStore,
      request,
      actor.userId,
      "CONSUMER_PHONE_VIEWED",
      "CONSUMER",
      user.id,
      null,
      { consumerNumber, phoneViewed: true },
    ));
    return {data:{phoneNumber:user.phoneNumber}};
  });
}
