import { PageTitle, Status, mutationErrorText } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { newestFirst, earliestFirst } from "../list-order.ts";
import { adminErrorNotice } from "../request-error.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App as AntApp, Card, Empty, Input, InputNumber, Modal, Select, Space, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { ReloadOutlined } from "@ant-design/icons";
import { api, type CommunityDelivery, type DeliveryPlan, type PickupLookup, type PickupRecord } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { beginPickupRequest, clearPickupRequest, getPendingPickupRequest, isTerminalPickupError, markPickupRequestConfirmed, type PendingPickupRequest } from "../pickup-request.ts";
import { adminLoadErrorText } from "../logistics-ui.ts";
import { dateTime } from "../admin-page-support.tsx";
import { ArrivalConfirmationModal } from "./arrival-confirmation-modal.tsx";

export function PickupRecordsPage() {
  const [result, setResult] = useState<{
    data: PickupRecord[];
    pagination: { total: number; page: number; pageSize: number };
  }>({ data: [], pagination: { total: 0, page: 1, pageSize: 20 } });
  const [orderNoInput, setOrderNoInput] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (page: number, pageSize: number) => {
      setLoading(true);
      setError(null);
      try {
        setResult(await api.pickupRecords({ page, pageSize, ...(orderNo ? { orderNo } : {}) }));
      } catch (caught) {
        setError(adminLoadErrorText(caught));
      } finally {
        setLoading(false);
      }
    },
    [orderNo],
  );
  useEffect(() => {
    void load(1, 20);
  }, [load]);
  const applySearch = () => {
    const nextOrderNo = orderNoInput.trim();
    if (nextOrderNo === orderNo) {
      void load(1, result.pagination.pageSize);
      return;
    }
    setOrderNo(nextOrderNo);
  };
  const resetSearch = () => {
    setOrderNoInput("");
    if (!orderNo) {
      void load(1, result.pagination.pageSize);
      return;
    }
    setOrderNo("");
  };
  return (
    <>
      <PageTitle
        title="提货记录"
        subtitle="查看本点每次领取的商品、数量、操作人和时间，最新记录排在最上方"
      />
      <Card>
        <Space wrap>
          <Input
            allowClear
            style={{ width: 280 }}
            placeholder="输入订单号查询"
            value={orderNoInput}
            onChange={(event) => setOrderNoInput(event.target.value)}
            onPressEnter={applySearch}
          />
          <Button type="primary" onClick={applySearch}>
            查询
          </Button>
          <Button onClick={resetSearch}>
            重置
          </Button>
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void load(result.pagination.page, result.pagination.pageSize)}
          >
            刷新
          </Button>
        </Space>
      </Card>
      <Card style={{ marginTop: 16 }}>
        {error ? (
          <Alert
            type="error"
            showIcon
            message="提货记录加载失败"
            description={error}
            action={
              <Button onClick={() => void load(result.pagination.page, result.pagination.pageSize)}>
                重新加载
              </Button>
            }
          />
        ) : (
          <Table
            rowKey="id"
            loading={loading}
            dataSource={result.data}
            locale={{ emptyText: <Empty description="暂无提货记录" /> }}
            pagination={{
              current: result.pagination.page,
              pageSize: result.pagination.pageSize,
              total: result.pagination.total,
              showSizeChanger: true,
              showTotal: (total) => `共 ${total} 条`,
              onChange: (page, pageSize) => void load(page, pageSize),
            }}
            columns={[
              { title: "领取时间", dataIndex: "pickedUpAt", width: 180, render: (value: string) => dateTime(value) },
              { title: "订单号", dataIndex: "orderNo", width: 220 },
              { title: "团期", dataIndex: "campaignTitle" },
              { title: "自提点", dataIndex: "pickupPointName" },
              {
                title: "领取商品",
                render: (_, record) => record.items.map((item) => `${item.name} × ${item.quantity}`).join("；"),
              },
              { title: "操作人", dataIndex: "verifierName", width: 120 },
            ]}
            scroll={{ x: 1100 }}
          />
        )}
      </Card>
    </>
  );
}

export function PointWorkbench({
  view,
  deliveries,
  roles,
  loading,
  error,
  reload,
}: {
  view: AdminPage;
  deliveries: CommunityDelivery[];
  roles: string[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}) {
  const { message } = AntApp.useApp();
  const [plans, setPlans] = useState<DeliveryPlan[]>([]);
  const [order, setOrder] = useState<PickupLookup | null>(null);
  const [pickupPointId, setPickupPointId] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [needsOrderNo, setNeedsOrderNo] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const lookupGeneration = useRef(0);
  const [code, setCode] = useState("");
  const [pickupQuantities, setPickupQuantities] = useState<
    Record<string, number>
  >({});
  const [pickupReview, setPickupReview] = useState<PendingPickupRequest | null>(
    null,
  );
  const [submittingPickup, setSubmittingPickup] = useState(false);
  const [arrival, setArrival] = useState<CommunityDelivery | null>(null);
  const [arrivalNotice, setArrivalNotice] = useState(false);
  const [pickupLoading, setPickupLoading] = useState(true);
  const [pickupError, setPickupError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const loadPlans = async () => {
      setPickupLoading(true);
      setPickupError(null);
      try {
        const values = await api.pickupPlans();
        if (active) setPlans(values);
      } catch (caught) {
        if (active)
          setPickupError(adminLoadErrorText(caught));
      } finally {
        if (active) setPickupLoading(false);
      }
    };
    void loadPlans();
    return () => {
      active = false;
    };
  }, []);
  const pickupPoints = useMemo(() => [...new Map(plans
    .filter(plan => plan.pickupPointId)
    .map(plan => [plan.pickupPointId!, { id: plan.pickupPointId!, name: plan.siteName, address: plan.address }])).values()], [plans]);
  const invalidateLookup = () => {
    lookupGeneration.current += 1;
    setOrder(null);
    setPickupQuantities({});
    setPickupReview(null);
    setLookupError(null);
    setLookingUp(false);
  };
  useEffect(() => {
    if (!pickupPoints.some(point => point.id === pickupPointId)) {
      lookupGeneration.current += 1;
      setOrder(null);
      setPickupReview(null);
      setPickupPointId(pickupPoints.length === 1 ? pickupPoints[0]!.id : "");
    }
  }, [pickupPoints, pickupPointId]);
  useEffect(() => () => { lookupGeneration.current += 1; }, [view]);
  const refreshAfterArrival = async () => {
    try {
      await reload();
      setPlans(await api.pickupPlans());
    } catch {
      message.warning("已保存，列表刷新失败，请刷新");
    }
  };
  const pendingArrivals = earliestFirst(deliveries.filter(
    (delivery) => delivery.dispatchBatchId && !delivery.arrivalConfirmed,
  ), value => value.estimatedArrivalAt);
  const processingArrivals = newestFirst(deliveries.filter(
    (delivery) =>
      delivery.arrivalConfirmed &&
      delivery.allocationDraftStatus === "PENDING_OPERATOR_CONFIRMATION",
  ), value => value.arrivalConfirmedAt ?? value.createdAt);
  const completedArrivals = newestFirst(deliveries.filter(
    (delivery) =>
      delivery.arrivalConfirmed &&
      delivery.allocationDraftStatus !== "PENDING_OPERATOR_CONFIRMATION",
  ), value => value.arrivalConfirmedAt ?? value.createdAt);
  const setLookupOrder = (nextOrder: PickupLookup) => {
    setOrder(nextOrder);
    setPickupQuantities(
      Object.fromEntries(nextOrder.items.map((item) => [item.skuId, 0])),
    );
  };
  const lookup = async () => {
    if (!pickupPointId || !/^\d{6}$/.test(code) || lookingUp || submittingPickup || (needsOrderNo && !orderNo.trim())) return;
    const generation = ++lookupGeneration.current;
    setLookingUp(true);
    setOrder(null);
    setLookupError(null);
    try {
      const found = await api.lookupPickupCode(pickupPointId, code, needsOrderNo ? orderNo.trim() : undefined);
      if (generation !== lookupGeneration.current) return;
      // A successful refresh closes a previously confirmed request whose refresh failed.
      const pending = getPendingPickupRequest(localStorage, { orderId: found.id, deliveryPlanId: found.deliveryPlanId });
      if (pending?.state === "CONFIRMED") clearPickupRequest(localStorage, pending);
      setLookupOrder(found);
    } catch (error) {
      if (generation !== lookupGeneration.current) return;
      if ((error as { code?: string }).code === "PICKUP_CODE_AMBIGUOUS") setNeedsOrderNo(true);
      setLookupError(mutationErrorText(error));
    } finally {
      if (generation === lookupGeneration.current) setLookingUp(false);
    }
  };
  const openPickupReview = () => {
    if (!order) return;
    const items = order.items
      .map((item) => ({
        catalogSkuId: item.skuId,
        quantity: pickupQuantities[item.skuId] ?? 0,
      }))
      .filter((item) => item.quantity > 0);
    if (items.length === 0) {
      void message.error("请至少填写一项大于 0 的本次领取数量");
      return;
    }
    try {
      setPickupReview(
        beginPickupRequest(localStorage, {
          orderId: order.id,
          deliveryPlanId: order.deliveryPlanId,
          items,
        }),
      );
    } catch (error) {
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    }
  };
  const verify = async () => {
    if (!order || !pickupReview) return;
    setSubmittingPickup(true);
    try {
      await api.verifyPickup({
        orderId: order.id,
        deliveryPlanId: order.deliveryPlanId,
        code,
        pickupRequestId: pickupReview.pickupRequestId,
        items: pickupReview.items,
      });
      markPickupRequestConfirmed(localStorage, pickupReview);
      setPickupReview(null);
      void message.success("本次领取已核销");
      try {
        const refreshed = await api.lookupPickup(order.deliveryPlanId, order.orderNo);
        clearPickupRequest(localStorage, pickupReview);
        setLookupOrder(refreshed);
      } catch {
        setOrder(null);
        setLookupError("本次领取已核销，但结果刷新失败。请重新查询，勿重复交付商品。");
      }
    } catch (error) {
      if (isTerminalPickupError(error as { statusCode?: number; code?: string })) {
        clearPickupRequest(localStorage, pickupReview);
        setPickupReview(null);
      }
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setSubmittingPickup(false);
    }
  };
  return (
    <>
      <PageTitle
        title={view === "point-pickup" ? "领取核销" : "到货确认"}
        subtitle={view === "point-pickup" ? "输入用户出示的 6 位取货码，查找本点待领取商品并核对数量" : "对照实物确认到货数量，短少或破损请如实登记"}
      />
      {view !== "point-pickup" && <>
      {arrivalNotice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setArrivalNotice(false)}
          message="到货事实已登记"
          description="数量一致的商品可进入领取；短少或破损商品由平台继续处理。"
          style={{ marginBottom: 16 }}
        />
      )}
      {!roles.includes("PICKUP_MANAGER") ? (
        <Alert
          type="warning"
          showIcon
          message="当前账号无点位到货确认权限"
          description="请使用已分配自提点的负责人账号登录。"
        />
      ) : loading ? (
        <Card loading title="待确认到货" />
      ) : error ? (
        <Alert
          type="error"
          showIcon
          message="待确认到货加载失败"
          description={error}
          action={<Button onClick={() => void reload().catch(() => undefined)}>重新加载</Button>}
        />
      ) : pendingArrivals.length === 0 ? (
        <Card title="待确认到货">
          <Empty description="暂无已发车、待确认的授权点位配送" />
        </Card>
      ) : (
        <Card title="待确认到货">
          <Table
            rowKey="id"
            pagination={false}
            dataSource={pendingArrivals}
            columns={[
              { title: "团期", dataIndex: "campaignTitle" },
              { title: "自提点", dataIndex: "siteName" },
              {
                title: "操作",
                render: (_, delivery) => (
                  <Button permission="point-workbench.confirm"
                    type="primary"
                    disabled={!delivery.dispatchBatchId}
                    onClick={() => setArrival(delivery)}
                  >
                    逐商品确认到货
                  </Button>
                ),
              },
            ]}
          />
        </Card>
      )}
      {processingArrivals.length > 0 && (
        <Card title="平台处理中" style={{ marginTop: 16 }}>
          <Alert
            type="warning"
            showIcon
            message="仅异常商品暂不可领取"
            description="平台正在核对短少或破损对应的订单；同一批次中数量一致的商品可继续领取。"
            style={{ marginBottom: 16 }}
          />
          <Table
            rowKey="id"
            pagination={false}
            dataSource={processingArrivals}
            columns={[
              { title: "团期", dataIndex: "campaignTitle" },
              { title: "自提点", dataIndex: "siteName" },
              {
                title: "处理状态",
                render: () => <Status value="PENDING_OPERATOR_CONFIRMATION" />,
              },
              {
                title: "说明",
                render: () => "平台确认异常范围后会更新可领取数量",
              },
            ]}
          />
        </Card>
      )}
      {completedArrivals.length > 0 && (
        <Card title="近期到货记录" style={{ marginTop: 16 }}>
          <Table
            rowKey="id"
            pagination={false}
            dataSource={completedArrivals}
            columns={[
              { title: "团期", dataIndex: "campaignTitle" },
              { title: "自提点", dataIndex: "siteName" },
              { title: "到货结果", render: () => "数量已确认" },
              { title: "状态", render: () => <Status value="CONFIRMED" /> },
            ]}
          />
        </Card>
      )}
      </>}
      {view === "point-pickup" && <>
      <Card>
        {pickupError && (
          <Alert
            type="error"
            showIcon
            message="可领取点位加载失败"
            description={pickupError}
            style={{ marginBottom: 16 }}
          />
        )}
        <Space wrap align="start">
          <Select
            style={{ width: 280 }}
            aria-label="核销自提点"
            placeholder="选择自提点"
            value={pickupPointId || null}
            onChange={(value) => { invalidateLookup(); setPickupPointId(value); setNeedsOrderNo(false); setOrderNo(""); }}
            loading={pickupLoading}
            disabled={pickupLoading || !!pickupError || pickupPoints.length === 0 || submittingPickup}
            options={pickupPoints.map(point => ({ value: point.id, label: `${point.name} · ${point.address}` }))}
          />
          <Input
            style={{ width: 220 }}
            placeholder="6 位取货码"
            aria-label="用户出示的取货码"
            inputMode="numeric"
            maxLength={6}
            value={code}
            disabled={submittingPickup}
            onChange={(e) => { invalidateLookup(); setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setNeedsOrderNo(false); setOrderNo(""); }}
            onPressEnter={() => void lookup()}
          />
          {needsOrderNo && <Input
            style={{ width: 260 }}
            placeholder="取货码页面中的订单号"
            aria-label="重码订单号"
            value={orderNo}
            disabled={submittingPickup}
            onChange={event => { invalidateLookup(); setOrderNo(event.target.value); }}
            onPressEnter={() => void lookup()}
          />}
          <Button type="primary" loading={lookingUp}
            disabled={!pickupPointId || !/^\d{6}$/.test(code) || pickupLoading || !!pickupError || submittingPickup || (needsOrderNo && !orderNo.trim())}
            onClick={() => void lookup()}>
            查找待领取商品
          </Button>
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          请用户打开小程序中的取货码页面，输入取货码即可查询，无需先提供订单号。
        </Typography.Paragraph>
        {lookupError && <Alert type="warning" showIcon message={lookupError} style={{ marginTop: 12 }} />}
        {!pickupLoading && !pickupError && pickupPoints.length === 0 && <Alert type="info" showIcon message="当前没有已到货的自提点，请先在“到货确认”完成收货。" style={{ marginTop: 12 }} />}
      </Card>
      {order && (
        <Card title={`订单 ${order.orderNo}`} style={{ marginTop: 16 }}>
          <Table
            pagination={false}
            rowKey="skuId"
            dataSource={order.items}
            columns={[
              { title: "商品", dataIndex: "name" },
              { title: "到货可领总量", dataIndex: "readyQuantity" },
              { title: "已领取", dataIndex: "alreadyPickedQuantity" },
              { title: "本次最多领取", dataIndex: "remainingPickupQuantity" },
              {
                title: "本次领取数量",
                render: (_, item) => (
                  <InputNumber
                    aria-label={`${item.name} 本次领取数量`}
                    min={0}
                    max={item.remainingPickupQuantity}
                    precision={0}
                    value={pickupQuantities[item.skuId] ?? 0}
                    disabled={submittingPickup || item.remainingPickupQuantity === 0}
                    onChange={(value) =>
                      setPickupQuantities((current) => ({
                        ...current,
                        [item.skuId]: Math.max(
                          0,
                          Math.min(item.remainingPickupQuantity, Number(value ?? 0)),
                        ),
                      }))
                    }
                    onBlur={(event) =>
                      setPickupQuantities((current) => ({
                        ...current,
                        [item.skuId]: Math.max(
                          0,
                          Math.min(
                            item.remainingPickupQuantity,
                            Number(event.target.value || 0),
                          ),
                        ),
                      }))
                    }
                  />
                ),
              },
            ]}
          />
          <Space
            wrap
            size="small"
            style={{ marginTop: 16, width: "100%" }}
          >
            <Button
              size="middle"
              disabled={submittingPickup}
              onClick={() =>
                setPickupQuantities(
                  Object.fromEntries(
                    order.items.map((item) => [
                      item.skuId,
                      item.remainingPickupQuantity,
                    ]),
                  ),
                )
              }
            >
              全部领取
            </Button>
            <Button
              size="middle"
              disabled={submittingPickup}
              onClick={() =>
                setPickupQuantities(
                  Object.fromEntries(order.items.map((item) => [item.skuId, 0])),
                )
              }
            >
              清空数量
            </Button>
            <Button permission="point-pickup.verify"
              size="middle"
              type="primary"
              disabled={!/^\d{6}$/.test(code) || submittingPickup || !order.items.some(item => item.remainingPickupQuantity > 0)}
              onClick={openPickupReview}
            >
              确认领取
            </Button>
          </Space>
        </Card>
      )}
      </>}
      <Modal
        open={!!pickupReview}
        title="本次领取复核"
        okText="确认提交核销"
        cancelText="返回修改"
        confirmLoading={submittingPickup}
        okButtonProps={{ disabled: !/^\d{6}$/.test(code) || submittingPickup }}
        onOk={() => void verify()}
        onCancel={() => !submittingPickup && setPickupReview(null)}
      >
        <Typography.Paragraph>
          请核对用户出示的取货码和本次交付数量。确认后只扣减本次领取数量，剩余商品可分次领取。
        </Typography.Paragraph>
        <Table
          rowKey="catalogSkuId"
          pagination={false}
          dataSource={pickupReview?.items ?? []}
          columns={[
            {
              title: "商品",
              render: (_, item) =>
                order?.items.find((value) => value.skuId === item.catalogSkuId)
                  ?.name ?? item.catalogSkuId,
            },
            { title: "本次数量", dataIndex: "quantity" },
          ]}
        />
      </Modal>
      <ArrivalConfirmationModal
        arrival={arrival}
        emergencyProxy={false}
        onClose={() => setArrival(null)}
        onConfirmed={refreshAfterArrival}
        onSuccess={() => setArrivalNotice(true)}
      />
    </>
  );
}
