import { z } from "zod";
import { mainlandChinaMobileSchema, privacyNoticeVersionSchema } from "./common.js";

export const createServiceAreaInterestSchema = z.object({
  regionText: z.string().trim().min(2).max(160),
  contactName: z.string().trim().min(2).max(80),
  contactPhone: mainlandChinaMobileSchema,
  privacyAccepted: z.literal(true),
  privacyVersion: privacyNoticeVersionSchema,
});
export const updateOwnServiceAreaInterestSchema =
  createServiceAreaInterestSchema;
export const updateServiceAreaInterestStatusSchema = z.object({
  status: z.enum(["CONTACTED", "CLOSED"]),
  note: z.string().trim().min(2).max(500),
});
export const notificationManualCompletionSchema = z.object({
  note: z.string().trim().min(2).max(500),
  channel: z.enum([
    "WECHAT_CUSTOMER_SERVICE",
    "EXTERNAL_CRM",
    "OTHER_APPROVED_CHANNEL",
  ]),
  externalReference: z.string().trim().min(4).max(120),
  result: z.enum([
    "REACHED",
    "USER_ACKNOWLEDGED",
    "RESOLVED",
  ]),
});
export const notificationPreferenceSchema = z.object({
  templateIds: z.record(z.string(), z.string().trim().min(1).max(128)).optional(),
  types: z
    .array(
      z.enum([
        "SITE_CONFIRMED",
        "VEHICLE_DISPATCHED",
        "ARRIVED",
        "PARTIAL_REFUND",
        "PICKUP_DEADLINE",
        "PICKUP_EXPIRED",
        "CAMPAIGN_POSTPONED",
      ]),
    )
    .max(7),
});
