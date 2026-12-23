import { PageTitle, Status, money, mutationErrorText } from "../admin-page-support.tsx";
import { PermissionButton as Button, useCan } from "../access-context.tsx";
import { adminErrorNotice } from "../request-error.tsx";
import { useEffect, useRef, useState } from "react";
import { Alert, App as AntApp, Card, DatePicker, Descriptions, Empty, Input, Modal, Select, Space, Spin, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import dayjs from "dayjs";
import { api, adminErrorText, type Campaign, type Order, type PickupPoint } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { displayLabel } from "../labels.ts";
import { dateTime } from "../admin-page-support.tsx";

function HomeShipmentActions({ order, onSave }: { order: Order; onSave: () => Promise<void> }) {
  const shipment = order.homeDelivery?.shipment;
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [evidenceReference, setEvidenceReference] = useState("");
  const [saving, setSaving] = useState(false);
  const { message } = AntApp.useApp();
  if (!["LOCKED", "ALLOCATING", "IN_TRANSIT"].includes(order.status)) return null;
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (shipment) await api.confirmHomeDelivery(order.id, {
        carrier: shipment.carrier, trackingNumber: shipment.trackingNumber, evidenceReference: evidenceReference.trim(),
      });
      else await api.registerHomeShipment(order.id, { carrier: carrier.trim(), trackingNumber: trackingNumber.trim() });
      await onSave();
      void message.success(shipment ? "已确认送达" : "已保存运单");
    } catch (error) {
      void message.error(adminErrorText(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card size="small" title={shipment ? "送达确认" : "登记运单"}>
      <Space direction="vertical" style={{ width: "100%" }}>
        {shipment ? (
          <label>最终送达凭证编号<Input value={evidenceReference} onChange={(event) => setEvidenceReference(event.target.value)} maxLength={100} /></label>
        ) : (
          <>
            <label>快递公司<Input value={carrier} onChange={(event) => setCarrier(event.target.value)} maxLength={40} /></label>
            <label>运单号<Input value={trackingNumber} onChange={(event) => setTrackingNumber(event.target.value)} maxLength={48} /></label>
          </>
        )}
        <Button permission="logistics.edit" loading={saving}
          disabled={shipment ? !evidenceReference.trim() : !carrier.trim() || !/^[A-Za-z0-9-]{6,48}$/.test(trackingNumber.trim())}
          onClick={() => void save()}>{shipment ? "确认已送达" : "保存运单"}</Button>
      </Space>
    </Card>
  );
}

function CancellationRegistration({ order, onRegistered }: { order: Order; onRegistered: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const { message } = AntApp.useApp();
  const register = async () => {
    if (saving || reason.trim().length < 2) return;
    setSaving(true);
    try {
      await api.registerCancellation(order.id, reason.trim());
      void message.success("已登记，请在取消申请中查看审核进度");
      onRegistered();
    } catch (error) {
      void message.error(adminErrorText(error));
    } finally {
      setSaving(false);
    }
  };
  return <Card size="small" title="发货前异常处理">
    <Space direction="vertical" style={{ width: "100%" }}>
      <Typography.Text type="secondary">登记后需运营审核、财务执行，才会原路退回本单实付金额。请勿填写联系方式或地址。</Typography.Text>
      <Input.TextArea aria-label="异常原因" placeholder="填写异常原因（至少 2 个字）" value={reason}
        onChange={event => setReason(event.target.value)} maxLength={500} disabled={saving} />
      <Button permission="service.accept" disabled={reason.trim().length < 2} loading={saving}
        onClick={() => void register()}>登记异常取消</Button>
    </Space>
  </Card>;
}

export function Orders({
  campaigns,
  points,
  onNavigate,
}: {
  campaigns: Campaign[];
  points: PickupPoint[];
  onNavigate: (page: AdminPage) => void;
}) {
  const { message } = AntApp.useApp();
  type Filters = {
    keyword: string;
    status?: string;
    campaignId?: string;
    pickupPointId?: string;
    dateType: "CREATED_AT" | "PAID_AT";
    from?: string;
    to?: string;
  };
  const emptyFilters: Filters = { keyword: "", dateType: "CREATED_AT" };
  const [draftFilters, setDraftFilters] = useState<Filters>(emptyFilters);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [searching, setSearching] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState({ items: [] as Order[], total: 0, page: 1, pageSize: 20 });
  const [selected, setSelected] = useState<Order | null>(null);
  const [detailOrderId, setDetailOrderId] = useState(() => new URLSearchParams(window.location.search).get("orderId"));
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [pickupCounts, setPickupCounts] = useState<Awaited<ReturnType<typeof api.pickupOrderCounts>> | null>(null);
  const [countLoading, setCountLoading] = useState(false);
  const can = useCan();
  const canViewPhone = can("consumers.phone.view");
  const [phoneLookupFailed, setPhoneLookupFailed] = useState(false);
  const [requestVersion, setRequestVersion] = useState(0);
  const filtersVersion = useRef(0);
  useEffect(() => {
    const syncOrderId = () => setDetailOrderId(new URLSearchParams(window.location.search).get("orderId"));
    window.addEventListener("popstate", syncOrderId);
    return () => window.removeEventListener("popstate", syncOrderId);
  }, []);
  useEffect(() => {
    if (!detailOrderId) {
      setSelected(null);
      setDetailError("");
      return;
    }
    let active = true;
    setSelected(null);
    setDetailError("");
    setDetailLoading(true);
    void api.adminOrder(detailOrderId).then((order) => {
      if (active) setSelected(order);
    }).catch((error) => {
      if (active) setDetailError(adminErrorText(error));
    }).finally(() => {
      if (active) setDetailLoading(false);
    });
    return () => { active = false; };
  }, [detailOrderId, requestVersion]);
  useEffect(() => {
    let active = true;
    setSearching(true);
    setFailed(false);
    void api.ordersSearch({ ...filters, page, pageSize: 20 }).then((next) => {
      if (active) setResult(next);
    }).catch(() => {
      if (active) {
        setFailed(true);
        setResult({ items: [], total: 0, page, pageSize: 20 });
      }
    }).finally(() => {
      if (active) setSearching(false);
    });
    return () => { active = false; };
  }, [filters, page, requestVersion]);
  useEffect(() => {
    if (!selected || !canViewPhone || !selected.consumerNumber || selected.phoneNumber) return;
    let active = true;
    setPhoneLookupFailed(false);
    void api.consumerPhone(selected.consumerNumber).then((detail) => {
      if (active) setSelected((current) => current?.id === selected.id
        ? { ...current, ...(detail.phoneNumber ? { phoneNumber: detail.phoneNumber } : {}) }
        : current);
    }).catch(() => {
      if (active) setPhoneLookupFailed(true);
    });
    return () => { active = false; };
  }, [selected, canViewPhone]);
  const updateDraft = <K extends keyof Filters>(key: K, value: Filters[K] | undefined) =>
    setDraftFilters((current) => ({ ...current, [key]: value }));
  const applyFilters = () => { filtersVersion.current += 1; setSearching(true); setResult({ items: [], total: 0, page: 1, pageSize: 20 }); setPage(1); setFilters({ ...draftFilters }); };
  const resetFilters = () => { filtersVersion.current += 1; setSearching(true); setResult({ items: [], total: 0, page: 1, pageSize: 20 }); setDraftFilters(emptyFilters); setPage(1); setFilters(emptyFilters); };
  const refreshOrders = () => { setSearching(true); setResult({ items: [], total: 0, page, pageSize: 20 }); setRequestVersion((value) => value + 1); };
  const openOrderDetail = (order: Order) => {
    const url = new URL(window.location.href);
    url.searchParams.set("page", "orders");
    url.searchParams.set("orderId", order.id);
    window.history.pushState({ ...window.history.state, adminOrderDetail: true }, "", `${url.pathname}${url.search}${url.hash}`);
    setDetailOrderId(order.id);
  };
  const closeOrderDetail = () => {
    if (window.history.state?.adminOrderDetail) {
      window.history.back();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("orderId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    setDetailOrderId(null);
  };
  const exportOrders = async () => {
    if (searching || exporting || failed || result.total === 0) return;
    const requestedFiltersVersion = filtersVersion.current;
    setExporting(true);
    try {
      const exported = await api.exportOrders(filters);
      if (requestedFiltersVersion !== filtersVersion.current)
        throw new Error("筛选条件已变化，请等待最新结果后重试导出");
      const blob = exported.blob;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "乡味集-订单筛选结果.csv";
      link.click();
      URL.revokeObjectURL(url);
      void message.success(`已导出 ${exported.rowCount} 笔筛选结果`);
    } catch (error) {
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setExporting(false);
    }
  };
  const detailCampaign = selected
    ? campaigns.find((campaign) => campaign.id === selected.campaignId)
    : undefined;
  const canService=can("service.view"), canFinance=can("finance.view"), canCancellations=can("cancellations.view"), canRecords=can("finance-records.view");
  const casePage = canService ? "service" : "finance";
  const loadPickupCounts = async () => {
    if (!filters.campaignId || countLoading) return;
    setCountLoading(true);
    try {
      setPickupCounts(await api.pickupOrderCounts(filters.campaignId));
    } catch (error) {
      void message.error(adminErrorText(error));
    } finally {
      setCountLoading(false);
    }
  };
  return (
    <>
      <PageTitle
        title="订单列表"
        subtitle="按时间、状态、团期、自提点与关键词查询；导出范围与当前筛选一致"
        action={
          <Space>
            <Button onClick={refreshOrders} loading={searching}>刷新</Button>
          </Space>
        }
      />
      <Card
        className="order-filter-panel"
        title="筛选订单"
        extra={<Typography.Text type="secondary">查询与导出使用相同条件</Typography.Text>}
      >
        <div className="order-filter-grid">
          <label className="order-filter-field order-filter-keyword">
            <span>关键词</span>
            <Input
              value={draftFilters.keyword}
              placeholder="订单号 / 用户ID / 姓名 / 手机号"
              maxLength={80}
              onChange={(event) => updateDraft("keyword", event.target.value)}
              onPressEnter={applyFilters}
              aria-label="订单关键词"
            />
          </label>
          <label className="order-filter-field">
            <span>订单状态</span>
            <Select
              allowClear
              value={draftFilters.status ?? null}
              placeholder="全部状态"
              options={[
                "PENDING_PAYMENT", "PAID_WAITING_CLOSE", "LOCKED", "ALLOCATING",
                "IN_TRANSIT", "READY_FOR_PICKUP", "PICKED_UP", "COMPLETED",
                "CANCELLING", "REFUNDING", "REFUNDED", "CANCELLED",
              ].map((value) => ({ value, label: displayLabel(value) }))}
              onChange={(value) => updateDraft("status", value)}
              aria-label="订单状态"
            />
          </label>
          {can("campaigns.view") && <label className="order-filter-field">
            <span>团期</span>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              value={draftFilters.campaignId ?? null}
              placeholder="全部团期"
              options={campaigns.map((value) => ({ value: value.id, label: value.title }))}
              onChange={(value) => updateDraft("campaignId", value)}
              aria-label="订单团期"
            />
          </label>}
          {can("pickup-points.view") && <label className="order-filter-field">
            <span>自提点</span>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              value={draftFilters.pickupPointId ?? null}
              placeholder="全部自提点"
              options={points.map((value) => ({ value: value.id, label: value.name }))}
              onChange={(value) => updateDraft("pickupPointId", value)}
              aria-label="订单自提点"
            />
          </label>}
          <div className="order-filter-field order-filter-dates">
            <span>时间范围</span>
            <Space.Compact block>
              <Select
                value={draftFilters.dateType}
                options={[
                  { value: "CREATED_AT", label: "下单时间" },
                  { value: "PAID_AT", label: "支付时间" },
                ]}
                onChange={(value: Filters["dateType"]) => updateDraft("dateType", value)}
                aria-label="筛选时间类型"
              />
              <DatePicker.RangePicker
                value={draftFilters.from || draftFilters.to
                  ? [draftFilters.from ? dayjs(draftFilters.from) : null, draftFilters.to ? dayjs(draftFilters.to) : null]
                  : null}
                format="YYYY-MM-DD"
                onChange={(_, values) => {
                  updateDraft("from", values[0] || undefined);
                  updateDraft("to", values[1] || undefined);
                }}
                aria-label="订单日期范围"
              />
            </Space.Compact>
          </div>
          <div className="order-filter-actions">
            <Button type="primary" onClick={applyFilters} loading={searching}>查询</Button>
            <Button type="text" onClick={resetFilters}>重置</Button>
          </div>
        </div>
      </Card>
      <Card
        className="order-results-panel"
        title={<span>订单结果 <Typography.Text type="secondary">· {searching ? "查询中…" : `共 ${result.total} 笔`}</Typography.Text></span>}
        extra={<Space>
          {can("logistics.edit") && filters.campaignId && <Button loading={countLoading} onClick={() => void loadPickupCounts()}>网点单量试算</Button>}
          <Button onClick={() => void exportOrders()} loading={exporting} disabled={searching || result.total === 0 || failed}>导出筛选结果</Button>
        </Space>}
      >
      <Typography.Text className="order-export-note" type="secondary">单次最多导出 10,000 笔；超出时请缩小筛选范围。</Typography.Text>
      {failed && <Alert type="error" showIcon message="订单列表加载失败" description="请重试查询；当前数据不会被误显示为空结果。" action={<Button onClick={refreshOrders}>重试</Button>} />}
      <Table
        rowKey="id"
        loading={searching}
        dataSource={result.items}
        locale={{ emptyText: failed ? "列表暂不可用" : filters.keyword ? "没有符合条件的订单" : "暂无订单" }}
        pagination={{ current: page, pageSize: result.pageSize, total: result.total, showSizeChanger: false, showTotal: (total) => searching ? "查询中…" : `共 ${total} 笔订单`, onChange: (nextPage) => { setSearching(true); setResult({ items: [], total: 0, page: nextPage, pageSize: 20 }); setPage(nextPage); } }}
        columns={[
          {
            title: "订单 / 用户",
            render: (_, value) => <div className="order-primary-cell">
              <Typography.Text className="mono" copyable>{value.orderNo}</Typography.Text>
              <Typography.Text type="secondary">用户ID {value.consumerNumber ?? "—"} · {value.maskedPhone ?? "未绑定手机号"}</Typography.Text>
            </div>,
          },
          {
            title: "商品",
            render: (_, v) =>
              v.items.map((i) => `${i.name} × ${i.quantity}`).join("；"),
          },
          { title: "团期 / 自提点", render: (_, value) => <div className="order-primary-cell"><span>{value.campaignTitle ?? campaigns.find(campaign => campaign.id === value.campaignId)?.title ?? "—"}</span><Typography.Text type="secondary">{value.pickupPointName ?? points.find(point => point.id === value.pickupPointId)?.name ?? "—"}</Typography.Text></div> },
          { title: "下单时间", render: (_, value) => dateTime(value.createdAt ?? "") },
          { title: "实付金额", align: "right", render: (_, v) => money(v.totalCents) },
          { title: "订单状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "操作",
            render: (_, v) => (
              <Button onClick={() => openOrderDetail(v)}>查看详情</Button>
            ),
          },
        ]}
      />
      </Card>
      <Modal open={Boolean(pickupCounts)} title="网点单量试算" footer={null} onCancel={() => setPickupCounts(null)}>
        {pickupCounts && <Space direction="vertical">
          <Typography.Text type="secondary">{pickupCounts.basis}</Typography.Text>
          {pickupCounts.groups.length ? pickupCounts.groups.map((group) => (
            <Card key={group.deliveryPlanId} size="small" title={points.find((point) => point.id === group.pickupPointId)?.name ?? group.pickupPointId}>
              <Typography.Paragraph>共 {group.count} 笔</Typography.Paragraph>
              {group.customers.map((customer) => <Typography.Paragraph key={customer.orderNumbers[0]}>{customer.orderNumbers.join("、")}</Typography.Paragraph>)}
            </Card>
          )) : <Empty description="没有可计入的实际提货记录" />}
        </Space>}
      </Modal>
      <Modal
        width={900}
        open={Boolean(detailOrderId)}
        title={selected ? `订单详情 · ${selected.orderNo}` : "订单详情"}
        footer={null}
        onCancel={closeOrderDetail}
        destroyOnHidden
      >
        {detailLoading ? <Spin /> : detailError ? <Alert type="error" showIcon message="订单详情加载失败" description={detailError} /> : selected && (
          <Space direction="vertical" size="large" style={{ width: "100%" }}>
            <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }}>
              <Descriptions.Item label="订单号">{selected.orderNo}</Descriptions.Item>
              <Descriptions.Item label="用户ID">{selected.consumerNumber ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="手机号">
                {canViewPhone
                  ? selected.phoneNumber ?? (phoneLookupFailed ? "暂时无法读取，请关闭后重试" : "正在读取")
                  : selected.maskedPhone ?? "未绑定"}
              </Descriptions.Item>
              <Descriptions.Item label="订单状态"><Status value={selected.status} /></Descriptions.Item>
              <Descriptions.Item label="团期">
                {selected.campaignTitle ?? detailCampaign?.title ?? selected.campaignId}
              </Descriptions.Item>
              <Descriptions.Item label={selected.homeDelivery ? "配送方式" : "固定自提点"}>
                {selected.homeDelivery ? "配送到家" : selected.pickupPointName ?? selected.deliveryPlan?.siteName ?? selected.pickupPointId}
              </Descriptions.Item>
              {selected.homeDelivery?.address && <Descriptions.Item label="收货地址" span={2}>
                {selected.homeDelivery.address.recipient} {selected.homeDelivery.address.phone} {selected.homeDelivery.address.regionName} {selected.homeDelivery.address.addressLine}
              </Descriptions.Item>}
              <Descriptions.Item label="支付状态">
                {selected.paidAt ? `已支付（${dateTime(selected.paidAt)}）` : "待支付"}
              </Descriptions.Item>
              <Descriptions.Item label="支付截止">
                {selected.expiresAt ? dateTime(selected.expiresAt) : "—"}
              </Descriptions.Item>
              <Descriptions.Item label="实付金额">{money(selected.totalCents)}</Descriptions.Item>
              {!selected.homeDelivery && <Descriptions.Item label="领取进度">
                {selected.items.reduce((sum, item) => sum + item.pickedUpQuantity, 0)} /
                {selected.items.reduce((sum, item) => sum + item.fulfilledQuantity, 0)} 件
              </Descriptions.Item>}
              <Descriptions.Item label="配送状态">
                {selected.homeDelivery
                  ? selected.homeDelivery.shipment?.deliveredAt ? "已送达" : selected.homeDelivery.shipment ? "运输中" : "待登记运单"
                  : selected.deliveryPlan ? displayLabel(selected.deliveryPlan.status) : "—"}
              </Descriptions.Item>
              {selected.homeDelivery ? <>
                <Descriptions.Item label="快递费">{money(selected.homeDelivery.shippingFeeCents)}</Descriptions.Item>
                <Descriptions.Item label="运单">{selected.homeDelivery.shipment ? `${selected.homeDelivery.shipment.carrier} · ${selected.homeDelivery.shipment.trackingNumber}` : "—"}</Descriptions.Item>
              </> : <Descriptions.Item label="领取安排">
                {selected.pickupWindow?.status === "HELD" ? "已自动确认，网点保管中" : selected.pickupDeadlineAt ? dateTime(selected.pickupDeadlineAt) : "—"}
              </Descriptions.Item>}
            </Descriptions>
            {selected.homeDelivery && can("logistics.edit") && <HomeShipmentActions key={selected.id} order={selected}
              onSave={async () => {
                const refreshed = await api.adminOrder(selected.id);
                setSelected((current) => current?.id === refreshed.id ? refreshed : current);
                refreshOrders();
              }} />}
            <Typography.Title level={5}>商品与规格快照</Typography.Title>
            <Table
              rowKey={(item) => `${item.skuId ?? item.name}-${item.quantity}`}
              size="small"
              pagination={false}
              dataSource={selected.items}
              columns={[
                { title: "商品", render: (_, item) => item.productTitle ?? item.name },
                { title: "规格", render: (_, item) => item.skuName ?? item.name },
                { title: "数量", dataIndex: "quantity" },
                { title: "单价", render: (_, item) => money(item.unitPriceCents ?? 0) },
                { title: "小计", render: (_, item) => money(item.amountCents ?? 0) },
                { title: "已履约", dataIndex: "fulfilledQuantity" },
                { title: "已领取", dataIndex: "pickedUpQuantity" },
                { title: "已退款", dataIndex: "refundedQuantity" },
              ]}
            />
            {can("service.accept") && selected.paidAt && !selected.cancellation && !selected.homeDelivery?.shipment &&
              ["PAID_WAITING_CLOSE", "LOCKED", "ALLOCATING"].includes(selected.status) &&
              <CancellationRegistration key={selected.id} order={selected} onRegistered={refreshOrders} />}
            <Typography.Title level={5}>退款与售后记录</Typography.Title>
            {(selected.partialRefunds?.length ?? 0) === 0 &&
            !selected.cancellation &&
            (selected.communityQualityCases?.length ?? 0) === 0 &&
            (selected.fulfillmentExceptions?.length ?? 0) === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无退款或售后记录" />
            ) : (
              <Space direction="vertical" style={{ width: "100%" }}>
                {selected.cancellation && (
                  <Alert
                    type="info"
                    message={`取消申请：${displayLabel(selected.cancellation.status)}`}
                    description={`${selected.cancellation.reason}${selected.cancellation.refundId ? ` · 退款单 ${selected.cancellation.refundId}` : ""}`}
                    action={(canCancellations || canFinance) &&
                      <Button type="link" onClick={() => onNavigate(canCancellations ? "cancellations" : "finance")}>
                        查看取消队列
                      </Button>
                    }
                  />
                )}
                {selected.partialRefunds?.map((refund) => (
                  <Alert
                    key={refund.id}
                    type={refund.status === "SUCCEEDED" ? "success" : "warning"}
                    message={`部分退款 ${money(refund.amountCents)} · ${displayLabel(refund.status)}`}
                    description={`关联异常 ${refund.exceptionId}`}
                    action={canRecords &&
                      <Button type="link" onClick={() => onNavigate("finance-records")}>
                        查看财务记录
                      </Button>
                    }
                  />
                ))}
                {selected.communityQualityCases?.map((qualityCase) => (
                  <Alert
                    key={qualityCase.id}
                    type="info"
                    message={`品质售后 ${displayLabel(qualityCase.status)}`}
                    description={qualityCase.items.map((item) => `${item.name} × ${item.quantity}：${item.description}`).join("；")}
                    action={(canService || canFinance) &&
                      <Button type="link" onClick={() => onNavigate(casePage)}>
                        查看品质队列
                      </Button>
                    }
                  />
                ))}
                {selected.fulfillmentExceptions?.map((exception) => (
                  <Alert
                    key={exception.id}
                    type="warning"
                    message={`履约异常 · ${displayLabel(exception.status)}`}
                    description={`${exception.sourceStage} · ${exception.responsibility}${exception.resolutionNote ? ` · ${exception.resolutionNote}` : ""}`}
                    action={(canService || canFinance) &&
                      <Button type="link" onClick={() => onNavigate(casePage)}>
                        查看异常队列
                      </Button>
                    }
                  />
                ))}
              </Space>
            )}
          </Space>
        )}
      </Modal>
    </>
  );
}
