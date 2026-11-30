import { z } from "zod";
import {
  adminPasswordSchema,
  identifierSchema,
  mainlandChinaMobileSchema,
  privacyNoticeVersionSchema,
} from "./common.js";

export const wechatLoginSchema = z.object({
  phoneCode: z.string().trim().min(1).max(256).optional(),
  code: z.string().trim().min(6).max(128),
  privacyAccepted: z.literal(true),
  privacyVersion: privacyNoticeVersionSchema,
});
export const adminLoginSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/),
  password: adminPasswordSchema,
});
export const adminPasswordChangeSchema = z.object({
  currentPassword: adminPasswordSchema,
  newPassword: adminPasswordSchema,
});
export const completeAdminPasswordChangeSchema = z.object({
  passwordChangeToken: z.string().trim().min(32).max(128),
  newPassword: adminPasswordSchema,
});
export const internalStaffRoleSchema = z.enum([
  "SUPER_ADMIN",
  "OPERATOR",
  "CUSTOMER_SERVICE",
  "FINANCE",
  "PICKUP_MANAGER",
]);
export const internalStaffStatusSchema = z.enum([
  "PASSWORD_SETUP_REQUIRED",
  "ACTIVE",
  "SUSPENDED",
]);
const internalStaffBaseSchema = z.object({
  displayName: z.string().trim().min(2).max(80),
  phone: mainlandChinaMobileSchema,
  role: internalStaffRoleSchema,
  accessRoleId: identifierSchema.optional(),
  pickupPointIds: z.array(identifierSchema).max(100).default([]),
});
export const createInternalStaffSchema = internalStaffBaseSchema.extend({
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/),
  status: z.enum(["ACTIVE", "SUSPENDED"]).default("ACTIVE"),
});
export const updateInternalStaffSchema = z
  .object({
    displayName: z.string().trim().min(2).max(80).optional(),
    phone: mainlandChinaMobileSchema.optional(),
    role: internalStaffRoleSchema.optional(),
    accessRoleId: identifierSchema.optional(),
    status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
    pickupPointIds: z.array(identifierSchema).max(100).optional(),
    reason: z.string().trim().min(2).max(500).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "至少提供一项员工变更",
  });
export const resetInternalStaffCredentialSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});
export const archiveInternalStaffSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});
export const internalStaffDirectoryQuerySchema = z.object({
  query: z.string().trim().max(80).optional(),
});

export const consumerProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(30).refine(
    (value) => ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    }),
    "姓名不能包含控制字符",
  ),
  avatarUrl: z.string().trim().max(2048).nullable(),
  expectedVersion: z.int().min(0).default(0),
});

export const phoneRebindSchema = z.object({
  phoneCode: z.string().trim().min(1).max(256),
  expectedVersion: z.int().min(0).default(0),
});

export type CreateInternalStaffInput = z.infer<
  typeof createInternalStaffSchema
>;
export type UpdateInternalStaffInput = z.infer<
  typeof updateInternalStaffSchema
>;
