import { api, AuthExpiredError } from "./api";

export const paymentAttemptOutcomes = ["returned", "cancelled", "failed", "uncertain", "prepay-failed", "unsupported"] as const;
export type PaymentAttemptOutcome = typeof paymentAttemptOutcomes[number];

export function isPaymentAttemptOutcome(value: unknown): value is PaymentAttemptOutcome {
  return paymentAttemptOutcomes.some((outcome) => outcome === value);
}

function requestWechatPayment(payload: Record<string, string> | undefined): Promise<PaymentAttemptOutcome> {
  const { timeStamp, nonceStr, package: packageValue, paySign } = payload ?? {};
  if (!timeStamp || !nonceStr || !packageValue || !paySign)
    return Promise.resolve("prepay-failed");
  if (typeof wx.requestPayment !== "function") return Promise.resolve("unsupported");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: PaymentAttemptOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(outcome);
    };
    // A missing SDK callback must not trap the customer on checkout forever.
    const timeout = setTimeout(() => finish("uncertain"), 45_000);
    try {
      wx.requestPayment({
        timeStamp,
        nonceStr,
        package: packageValue,
        signType: "RSA",
        paySign,
        success: () => finish("returned"),
        fail: (error) => {
          const message = (error.errMsg ?? "").trim();
          if (("errno" in error && error.errno === 102) ||
              /^requestPayment:fail (?:jsapi has no permission|no permission|access denied|banned|not supported)[.;]?$/i.test(message)) {
            finish("unsupported");
          } else if (/^requestPayment:fail (?:cancel|cancelled|canceled|user cancel)$/i.test(message)) {
            finish("cancelled");
          } else if (/^requestPayment:fail (?:sign error|invalid signature|parameter error)$/i.test(message)) {
            finish("failed");
          } else {
            finish("uncertain");
          }
        },
      });
    } catch {
      finish("uncertain");
    }
  });
}

/** A lost prepay response cannot produce a checkout attempt on this device. */
async function attemptPayment(
  initiate: () => ReturnType<typeof api.initiatePayment>,
  confirmMock: () => Promise<unknown>,
  beforeNext?: () => boolean,
): Promise<PaymentAttemptOutcome> {
  let payment: Awaited<ReturnType<typeof initiate>>;
  try {
    payment = await initiate();
  } catch (error) {
    if (error instanceof AuthExpiredError) throw error;
    return "prepay-failed";
  }
  if (beforeNext && !beforeNext()) return "uncertain";
  if (payment.provider === "wechat") return requestWechatPayment(payment.clientPayload);
  try {
    await confirmMock();
    return "returned";
  } catch (error) {
    if (error instanceof AuthExpiredError) throw error;
    return "uncertain";
  }
}

export function payOrder(orderId: string, beforeNext?: () => boolean): Promise<PaymentAttemptOutcome> {
  return attemptPayment(() => api.initiatePayment(orderId), () => api.mockPay(orderId), beforeNext);
}

export function payOrderCheckout(checkoutBatchId: string, beforeNext?: () => boolean): Promise<PaymentAttemptOutcome> {
  return attemptPayment(() => api.initiateCheckoutPayment(checkoutBatchId), () => api.mockPayCheckout(checkoutBatchId), beforeNext);
}
