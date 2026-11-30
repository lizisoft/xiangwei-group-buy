import { z } from "zod";
import { identifierSchema, mainlandChinaMobileSchema } from "./common.js";

export const bookVehicleSchema = z.object({
  logisticsPlatform: z.string().trim().min(2).max(80),
  vehicleOrderNo: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? null : value,
    z.string().trim().min(2).max(100).nullable().default(null),
  ),
  driverName: z.string().trim().min(2).max(80).nullable().default(null),
  driverPhone: mainlandChinaMobileSchema.nullable().default(null),
  vehiclePlate: z.string().trim().min(2).max(32).nullable().default(null),
  estimatedArrivalAt: z.iso.datetime({ offset: true }).nullable().default(null),
});
export const emergencyVehicleCorrectionSchema = bookVehicleSchema.extend({
  reason: z.string().trim().min(2).max(500),
});
export const createDispatchBatchSchema = z.object({
  campaignId: identifierSchema,
});

export const fulfillmentExceptionTypeSchema = z.enum([
  "SHORT_RECEIPT",
  "QUALITY_REJECTED",
  "PACKAGE_DAMAGED",
  "TRANSIT_SHORTAGE",
  "TRANSIT_DAMAGE",
  "PICKUP_POINT_REJECTED",
  "PICKUP_SHORTAGE",
  "PICKUP_DAMAGE",
  "QUALITY_CLAIM",
]);
export const communityArrivalSchema = z
  .object({
    receivedBy: z.string().trim().min(2).max(120),
    confirmationNote: z.string().trim().max(500).nullable().default(null),
    emergencyReason: z.string().trim().min(2).max(500).nullable().default(null),
    items: z
      .array(
        z
          .object({
            catalogSkuId: identifierSchema,
            receivedQuantity: z.int().min(0),
            rejectedQuantity: z.int().min(0).default(0),
            shortQuantity: z.int().min(0).default(0),
            damagedQuantity: z.int().min(0).default(0),
            reason: fulfillmentExceptionTypeSchema.nullable().default(null),
            evidenceNote: z.string().trim().max(500).nullable().default(null),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();
const pickupOrderLookupFields = {
  deliveryPlanId: identifierSchema.optional(),
  orderNo: z.string().trim().min(1).max(64).optional(),
  pickupPointId: identifierSchema.optional(),
  code: z.string().regex(/^\d{6}$/).optional(),
} as const;
const pickupOrderLookupSchema = z.object(pickupOrderLookupFields).refine(
  (value) =>
    Boolean(value.deliveryPlanId && value.orderNo) ||
    Boolean(value.pickupPointId && value.code),
  {
    message:
      "查询订单需要配送计划号和订单号，或自提点号和六位取货码",
  },
);
export const pickupOrderLookupQuerySchema = pickupOrderLookupSchema;
export const pickupOrderLookupBodySchema = pickupOrderLookupSchema;
export const verifyPickupSchema = z.object({
  orderId: identifierSchema,
  deliveryPlanId: identifierSchema,
  code: z.string().regex(/^\d{6}$/),
  pickupRequestId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  items: z
    .array(
      z.object({
        catalogSkuId: identifierSchema,
        quantity: z.int().min(1).max(999),
      }),
    )
    .max(100)
    .optional(),
});

export const communityCancellationReviewSchema = z.object({
  approved: z.boolean(),
  note: z.string().trim().min(2).max(500),
});
export const communityPickupExtensionSchema = z.object({
  deadlineAt: z.iso.datetime({ offset: true }),
  note: z.string().trim().min(2).max(500),
});
export const communityPickupDispositionSchema = z.object({
  action: z.enum(["REFUND", "LOSS"]),
  note: z.string().trim().min(2).max(500),
});
export const partialRefundExecutionSchema = z.object({
  confirmationNote: z.string().trim().min(2).max(500),
});
export const communityQualityCaseSchema = z
  .object({
    clientRequestId: z.string().trim().min(8).max(64),
    items: z
      .array(
        z
          .object({
            catalogSkuId: identifierSchema,
            quantity: z.int().min(1).max(999),
            reason: z.enum([
              "PICKUP_SHORTAGE",
              "PICKUP_DAMAGE",
              "QUALITY_CLAIM",
            ]),
            description: z.string().trim().min(5).max(500),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .superRefine((value, context) => {
    const seen = new Set<string>();
    for (const [index, item] of value.items.entries()) {
      if (seen.has(item.catalogSkuId))
        context.addIssue({
          code: "custom",
          path: ["items", index, "catalogSkuId"],
          message: "同一商品请合并为一条品质申报",
        });
      seen.add(item.catalogSkuId);
    }
  });
export const communityQualityAcceptanceSchema = z.object({
  note: z.string().trim().min(2).max(500),
});
export const communityQualityDecisionSchema = z.object({
  approved: z.boolean(),
  note: z.string().trim().min(2).max(500),
});

export type BookVehicleInput = z.infer<typeof bookVehicleSchema>;
export type EmergencyVehicleCorrectionInput = z.infer<
  typeof emergencyVehicleCorrectionSchema
>;
