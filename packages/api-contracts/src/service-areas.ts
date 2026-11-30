import { z } from "zod";
import { identifierSchema } from "./common.js";

export const openServiceAreaSchema = z.object({
  regionCode: z.string().regex(/^\d{6,12}$/),
});
export const updateServiceAreaOrderStatusSchema = z.object({
  orderEnabled: z.boolean(),
});
export const regionDirectoryQuerySchema = z.object({
  query: z.string().trim().max(80).optional().default(""),
});
export const geoSearchQuerySchema = z.object({
  query: z.string().trim().min(2).max(80),
});
export const geoReverseQuerySchema = z.object({
  latitude: z.coerce.number().finite().min(-90).max(90),
  longitude: z.coerce.number().finite().min(-180).max(180),
});
export const createPickupPointSchema = z.object({
  serviceAreaId: identifierSchema,
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(5).max(255),
  businessHours: z.string().trim().min(2).max(200),
  pickupInstructions: z.string().trim().min(2).max(500),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  contactName: z.string().trim().max(80).default(""),
  contactPhone: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^1[3-9]\d{9}$/.test(value),
      "请输入有效的中国大陆手机号",
    )
    .default(""),
  capacityPerDay: z.int().min(1).max(1_000_000).nullable().default(null),
  photoUrl: z.string().trim().min(1).max(2048),
  /**
   * A duplicate is only a review prompt.  The explicit acknowledgement is
   * intentionally carried on the write request rather than persisted as a
   * second location fact.
   */
  confirmDuplicate: z.boolean().optional().default(false),
});
export const updatePickupPointSchema = createPickupPointSchema
  .omit({ serviceAreaId: true })
  .partial()
  .extend({
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    capacityPerDay: z.int().min(1).max(1_000_000).nullable().optional(),
    // Defaults on create must not leak into PATCH, or a hours-only edit
    // would wipe the manager-synced contact.
    contactName: z.string().trim().max(80).optional(),
    contactPhone: z
      .string()
      .trim()
      .refine(
        (value) => value === "" || /^1[3-9]\d{9}$/.test(value),
        "请输入有效的中国大陆手机号",
      )
      .optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "至少提供一项自提点变更",
  });
export const batchCreatePickupPointsSchema = z.object({
  points: z
    .array(
      z.object({
        city: z.string().trim().min(2).max(80),
        name: z.string().trim().min(2).max(120),
        address: z.string().trim().min(5).max(255),
        businessHours: z.string().trim().min(2).max(200),
        pickupInstructions: z.string().trim().min(2).max(500),
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
        contactName: z.string().trim().max(80).default(""),
        contactPhone: z
          .string()
          .trim()
          .refine(
            (value) => value === "" || /^1[3-9]\d{9}$/.test(value),
            "请输入有效的中国大陆手机号",
          )
          .default(""),
        capacityPerDay: z.int().min(1).max(1_000_000).nullable().default(null),
        photoUrl: z.string().trim().min(1).max(2048),
      }),
    )
    .min(1)
    .max(500),
});

export type OpenServiceAreaInput = z.infer<typeof openServiceAreaSchema>;
export type CreatePickupPointInput = z.infer<typeof createPickupPointSchema>;
export type UpdatePickupPointInput = z.infer<typeof updatePickupPointSchema>;
export type BatchCreatePickupPointsInput = z.infer<
  typeof batchCreatePickupPointsSchema
>;
