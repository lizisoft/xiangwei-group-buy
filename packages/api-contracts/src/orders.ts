import { z } from "zod";
import { identifierSchema } from "./common.js";

export const orderLineSchema = z.object({
  skuId: identifierSchema,
  quantity: z.int().min(1).max(999),
});
export const homeDeliveryAddressSchema = z.object({
  regionCode: z.string().regex(/^\d{6}$/),
  recipient: z.string().trim().min(1).max(40),
  phone: z.string().trim().max(32).refine((value) => /^1[3-9]\d{9}$/.test(value.normalize("NFKC").replace(/\s/gu, ""))),
  addressLine: z.string().trim().min(4).max(200),
}).strict();
export const homeDeliveryRequestSchema = z.object({
  method: z.literal("HOME"),
  address: homeDeliveryAddressSchema,
  expectedTotalCents: z.int().positive(),
}).strict();
export type HomeDeliveryAddress = z.infer<typeof homeDeliveryAddressSchema>;

export const orderRequestSchema = z.object({
  campaignId: identifierSchema,
  serviceAreaId: identifierSchema,
  pickupPointId: identifierSchema,
  items: z.array(orderLineSchema).min(1).max(100),
  fulfillment: homeDeliveryRequestSchema.optional(),
});
export const multiOrderCheckoutSchema = z.object({
  expectedTotalCents: z.int().positive().optional(),
  groups: z.array(orderRequestSchema).min(1).max(20).superRefine((groups, context) => {
    const keys = new Set<string>();
    groups.forEach((group, index) => {
      const key = `${group.campaignId}\u0000${group.pickupPointId}`;
      if (keys.has(key)) context.addIssue({ code: "custom", path: [index], message: "相同团期与自提点只能结算一组订单" });
      keys.add(key);
    });
  }),
});

export const adminOrderSearchQuerySchema = z.object({
  keyword: z.string().trim().max(80).default(""),
  status: z.enum([
    "PENDING_PAYMENT",
    "PAID_WAITING_CLOSE",
    "LOCKED",
    "ALLOCATING",
    "IN_TRANSIT",
    "READY_FOR_PICKUP",
    "PICKED_UP",
    "COMPLETED",
    "CANCELLING",
    "REFUNDING",
    "REFUNDED",
    "CANCELLED",
  ]).optional(),
  campaignId: identifierSchema.optional(),
  pickupPointId: identifierSchema.optional(),
  dateType: z.enum(["CREATED_AT", "PAID_AT"]).default("CREATED_AT"),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).superRefine((value, ctx) => {
  if (value.from && value.to && value.from > value.to)
    ctx.addIssue({ code: "custom", path: ["to"], message: "结束日期不能早于开始日期" });
});

export type AdminOrderSearchQuery = z.infer<typeof adminOrderSearchQuerySchema>;
export const cancelOrderSchema = z
  .object({ reason: z.string().trim().min(2).max(500).optional() })
  .strict();

export type OrderRequest = z.infer<typeof orderRequestSchema>;
export type MultiOrderCheckoutRequest = z.infer<typeof multiOrderCheckoutSchema>;
