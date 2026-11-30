export interface Envelope<T> {
  data: T;
}
export interface ErrorEnvelope {
  code?: string;
  message?: string;
  requestId?: string;
  details?: unknown;
}
export class AdminApiError extends Error {
  readonly code?: string;
  readonly requestId?: string;
  readonly details?: unknown;
  readonly statusCode?: number;
  readonly retryAfterSeconds?: number;
  constructor(
    message: string,
    options: {
      code?: string;
      requestId?: string;
      details?: unknown;
      statusCode?: number;
      retryAfterSeconds?: number;
    } = {},
  ) {
    super(message);
    this.name = "AdminApiError";
    Object.assign(this, options);
  }
}

export function parseRetryAfterSeconds(
  value: string | null,
  now = Date.now(),
): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.max(1, Math.ceil(seconds));
  const date = Date.parse(value);
  if (!Number.isFinite(date) || date <= now) return undefined;
  return Math.max(1, Math.ceil((date - now) / 1_000));
}

const validationFieldNames: Record<string, string> = {
  category: "分类",
  title: "商品名称",
  origin: "产地",
  skuName: "销售规格（包装单位）",
  retailPriceCents: "售价",
  defaultSellableQuantity: "默认团期可售量",
  regionCode: "服务区域",
  serviceAreaId: "服务区域",
  pickupPointId: "自提点",
  dispatchAt: "计划发车时间",
  cutoffAt: "截单时间",
  estimatedArrivalStartAt: "预计到货开始时间",
  estimatedArrivalEndAt: "预计到货结束时间",
  name: "分类名称",
  sortOrder: "分类排序",
  categoryId: "分类",
};
function translateOperatorValidation(field: string, message: string): string {
  const min = message.match(/at least (\d+) character/i)?.[1];
  if (min) return `${field}至少 ${min} 个字符`;
  const max = message.match(/at most (\d+) character/i)?.[1];
  if (max) return `${field}不能超过 ${max} 个字符`;
  if (/invalid input/i.test(message)) return `${field}格式不正确`;
  return message;
}
export function formatOperatorDetails(details: unknown): string | null {
  if (!Array.isArray(details)) return null;
  const messages = details
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const value = item as { path?: unknown; message?: unknown };
      if (typeof value.message !== "string" || !value.message) return null;
      const path = Array.isArray(value.path) ? value.path : [];
      const field = typeof path[0] === "string" ? validationFieldNames[path[0]] : undefined;
      const readable = translateOperatorValidation(field ?? "该字段", value.message);
      return field ? `${field}：${readable}` : readable;
    })
    .filter((value): value is string => Boolean(value));
  return messages.length ? [...new Set(messages)].join("；") : null;
}
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function appendAdminRequestId(error: unknown, text: string): string {
  const value = error as { requestId?: unknown };
  return typeof value?.requestId === "string" && requestIdPattern.test(value.requestId)
    ? `${text}（请求编号：${value.requestId}）`
    : text;
}
function adminErrorTextBase(error: unknown): string {
  const value = error as {
    message?: unknown;
    code?: unknown;
    details?: unknown;
    statusCode?: unknown;
  };
  const message = typeof value?.message === "string" ? value.message : "";
  const statusCode = typeof value?.statusCode === "number" ? value.statusCode : 0;
  const validation = formatOperatorDetails(value?.details);
  if (validation) return validation;
  const businessMessage = [
    "商品仍有进行中团期或未完成订单，不能停用",
    "区域仍有进行中团期或未完成订单，不能暂停下单",
    "自提点仍有进行中团期、配送或授权负责人，不能停用",
    "存在进行中履约或有效点位负责人授权，不能停用自提点",
    "自提点仍被进行中团期、待履约流程或未完成订单引用，不能删除",
    "已删除自提点不可重新启用，请新建自提点",
    "分类仍被商品引用，只能停用，不能删除",
  ].find((candidate) => message.includes(candidate));
  if (businessMessage) return businessMessage;
  if (
    value?.code === "NETWORK_UNAVAILABLE" ||
    /failed to fetch|load failed|networkerror|network request failed|econnrefused|fetch failed/i.test(
      message,
    )
  )
    return "暂时无法连接后台服务，请稍后重试；持续失败请联系超级管理员";
  if (["AUTH_CHALLENGE_INVALID", "AUTH_BUSY", "CSRF_INVALID", "REAUTH_REQUIRED"].includes(String(value?.code))) return message || "请重试安全验证";
  if (statusCode === 401 && value?.code === "INVALID_CREDENTIALS")
    return "账号或密码不正确";
  if (statusCode === 401 || value?.code === "AUTHENTICATION_REQUIRED")
    return "登录状态已失效，请重新登录后再试";
  if (statusCode === 403 && value?.code === "ACCOUNT_DISABLED")
    return "该账号已停用，请联系超级管理员";
  if (statusCode === 403 && value?.code === "PASSWORD_SETUP_REQUIRED")
    return "该账号需要超级管理员重置临时密码";
  if (statusCode === 429)
    return "请求过于频繁，请稍后再试";
  if (statusCode === 403 || value?.code === "FORBIDDEN")
    return "当前账号没有执行此操作的权限";
  if (statusCode === 404) return "未找到要操作的数据，请刷新后重试";
  if (value?.code === "CONCURRENT_MODIFICATION")
    return "数据刚刚被其他操作更新，请刷新列表后再试";
  if (
    [
      "INVALID_STATE_TRANSITION",
      "CAMPAIGN_NOT_DRAFT",
      "CAMPAIGN_CLOSED",
      "CAMPAIGN_VERSION_CONFLICT",
      "DELIVERY_SITE_NOT_CONFIRMED",
    ].includes(String(value?.code)) &&
    message
  )
    return message;
  if (statusCode === 409 || value?.code === "RESOURCE_IN_USE")
    return "当前数据状态已变化或仍被使用，请刷新后重试";
  if (statusCode >= 500) return "后台服务暂时不可用，请稍后重试";
  if (value?.code === "VALIDATION_ERROR") return "请检查标有提示的字段后重试";
  return "操作未完成，请检查填写内容后重试";
}
export function adminErrorText(error: unknown): string {
  return appendAdminRequestId(error, adminErrorTextBase(error));
}
