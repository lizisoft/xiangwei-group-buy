import { afterEach, expect, it, vi } from "vitest";

type OrdersPage = {
  data: { activeFilter: string; loadingMore: boolean; loadMoreError: string; orders: OrderDto[] };
  setData: (patch: Partial<OrdersPage["data"]>) => void;
  onShow: () => Promise<void>;
  changeFilter: (event: { currentTarget: { dataset: { filter: string } } }) => Promise<void>;
  loadMore: () => Promise<void>;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(["failure", "success"] as const)("ignores a late pagination %s from the previous filter", async (outcome) => {
  vi.stubGlobal("getApp", () => ({ globalData: { apiBaseUrl: "http://127.0.0.1:3100", authMode: "demo", demoLoginEnabled: true } }));
  vi.stubGlobal("wx", { getStorageSync: (key: string) => key === "hometown-demo-customer-session" ? true : undefined });
  let page!: OrdersPage;
  vi.stubGlobal("Page", (definition: OrdersPage) => { page = definition; });
  const { api } = await import("../../utils/api");
  await import("./index");
  page.setData = (patch) => { Object.assign(page.data, patch); };

  const first: OrderDto = {
    id: "first", orderNo: "TEST-1", campaignId: "campaign", serviceAreaId: "area", pickupPointId: "point", deliveryPlanId: "plan",
    status: "READY_FOR_PICKUP", items: [], totalCents: 4500, createdAt: "2026-11-25T00:00:00.000Z",
    expiresAt: "2026-11-26T00:00:00.000Z", paidAt: null, pickedUpAt: null, deliveryPlan: null,
  };
  const pending = { ...first, id: "pending", status: "PENDING_PAYMENT" };
  const older = { ...pending, id: "older" };
  const previous = deferred<Awaited<ReturnType<typeof api.listOrdersPage>>>();
  const current = deferred<Awaited<ReturnType<typeof api.listOrdersPage>>>();
  const nextCursor = { createdAt: first.createdAt, id: first.id };
  const list = vi.spyOn(api, "listOrdersPage")
    .mockResolvedValueOnce({ items: [first], hasMore: true, nextCursor })
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ items: [pending], hasMore: true, nextCursor: { ...nextCursor, id: pending.id } })
    .mockReturnValue(current.promise);

  await page.onShow();
  const oldRequest = page.loadMore();
  await page.changeFilter({ currentTarget: { dataset: { filter: "PENDING" } } });
  const newRequest = page.loadMore();
  if (outcome === "failure") previous.reject(new Error("old request timed out"));
  else previous.resolve({ items: [first], hasMore: false, nextCursor: null });
  await oldRequest;

  expect(page.data).toMatchObject({ activeFilter: "PENDING", loadingMore: true, loadMoreError: "", orders: [{ id: pending.id }] });
  const duplicateRequest = page.loadMore();
  expect(list).toHaveBeenCalledTimes(4);
  current.resolve({ items: [older], hasMore: false, nextCursor: null });
  await Promise.all([newRequest, duplicateRequest]);
  expect(page.data).toMatchObject({ loadingMore: false, loadMoreError: "" });
  expect(page.data.orders.map((order) => order.id)).toEqual([pending.id, older.id]);
});
