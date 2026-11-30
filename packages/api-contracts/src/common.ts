import { z } from "zod";

export const identifierSchema = z.string().trim().min(1).max(64);
export const mainlandChinaMobileSchema = z
  .string()
  .trim()
  .regex(/^1[3-9]\d{9}$/, "请输入有效的中国大陆手机号");
export const privacyNoticeVersionSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
export const adminPasswordSchema = z.string().min(8).max(128);

export interface ApiErrorResponse {
  code: string;
  message: string;
  requestId: string;
  details?: unknown;
}
