import { PageTitle, ListFilters, Status, money, matchesKeyword, mutationErrorText, refreshAfterMutation, priceRule } from "../admin-page-support.tsx";
import { PermissionButton as Button, useCan } from "../access-context.tsx";
import { newestFirst } from "../list-order.ts";
import { adminErrorNotice } from "../request-error.tsx";
import { useEffect, useState } from "react";
import { Alert, App as AntApp, Card, DatePicker, Descriptions, Dropdown, Empty, Form, Input, InputNumber, Modal, Select, Space, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { PlusOutlined, DownOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { api, AdminApiError, type Campaign, type CatalogSku, type PackingLabel, type PickupPoint, type ServiceArea } from "../api.ts";
import { centsToYuan, yuanToCents } from "../money-input.ts";
import { displayLabel } from "../labels.ts";
import { campaignScheduleError } from "../campaign-form.ts";
import { dateTime } from "../admin-page-support.tsx";

type CampaignDraftValues = {
  title: string;
  serviceAreaId: string;
  pickupPointId: string;
  cutoffAt: dayjs.Dayjs;
  dispatchAt: dayjs.Dayjs;
  estimatedArrivalStartAt?: dayjs.Dayjs;
  estimatedArrivalEndAt?: dayjs.Dayjs;
  minTotalQuantity: number;
  failureAction: "CANCEL_AND_REFUND" | "POSTPONE";
  items: Array<{
    catalogSkuId: string;
    expectedQuantity: number;
    retailPriceYuan: string;
    sellableQuantity: number;
  }>;
};

const failureActionText = (value: CampaignDraftValues["failureAction"]) =>
  value === "CANCEL_AND_REFUND" ? "取消并原路退款" : "顺延并通知消费者";

export function Campaigns({
  values,
  areas,
  points,
  skus,
  reload,
  onSaved,
}: {
  values: Campaign[];
  areas: ServiceArea[];
  points: PickupPoint[];
  skus: CatalogSku[];
  reload: () => Promise<void>;
  onSaved: (campaign: Campaign) => void;
}) {
  const [query,setQuery] = useState("");
  const [filterStatus,setFilterStatus] = useState("ALL");
  const can = useCan();
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupEditing, setGroupEditing] = useState<{ id: string; version: number } | null>(null);
  const [editing, setEditing] = useState<Campaign | null>(null);
  const [deleteReview, setDeleteReview] = useState<Campaign | null>(null);
  const [reviewNow, setReviewNow] = useState(Date.now());
  const [createReview, setCreateReview] = useState<CampaignDraftValues | null>(
    null,
  );
  const [openReview, setOpenReview] = useState<Campaign | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [labelCampaign, setLabelCampaign] = useState<Campaign | null>(null);
  const [labels, setLabels] = useState<PackingLabel[]>([]);
  const [labelsLoading, setLabelsLoading] = useState(false);
  const [labelsError, setLabelsError] = useState<string | null>(null);
  const [postponeCampaign, setPostponeCampaign] = useState<Campaign | null>(
    null,
  );
  const [closeReview, setCloseReview] = useState<Campaign | null>(null);
  const [cancelReview, setCancelReview] = useState<{
    campaign: Campaign;
    impact: {
      pendingPaymentOrderCount: number;
      paidOrderCount: number;
      estimatedRefundCents: number;
    };
  } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [postponeForm] = Form.useForm();
  const [groupPostponeForm] = Form.useForm();
  const [form] = Form.useForm();
  const [groupForm] = Form.useForm();
  const groupPoints = (Form.useWatch("points", groupForm) ?? []) as Array<{ pickupPointId?: string }>;
  const areaId = Form.useWatch("serviceAreaId", form);
  useEffect(() => {
    if (!openReview) return;
    setReviewNow(Date.now());
    const timer = window.setInterval(() => setReviewNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [openReview]);
  const openExpired = !!openReview && Date.parse(openReview.cutoffAt) <= reviewNow;
  const campaignError = (error: unknown) => {
    if (error instanceof AdminApiError) {
      const texts: Record<string, string> = {
        CAMPAIGN_CLOSED: "截单时间已过，不能开售。请编辑草稿，将截单及后续时间调整后重新复核。",
        CAMPAIGN_NOT_DRAFT: "团期已不再是草稿，不能编辑或删除。请刷新查看当前状态。",
        CAMPAIGN_VERSION_CONFLICT: "团期已被其他操作修改，请刷新后重新编辑。",
        CAMPAIGN_TRANSPORT_CONFLICT: "计划发车时间晚于已登记运输的预计到达时间。请先在发货与运输中调整运输安排，再修改草稿。",
        CAMPAIGN_HAS_REFERENCES: "团期已有订单、批次或运输登记，不能删除；已登记运输的草稿编辑时须保留原区域和自提点。",
        DELIVERY_SITE_NOT_CONFIRMED: "固定自提点尚不可用，请编辑草稿选择可用区域和自提点后开售。",
      };
      if (error.code && texts[error.code]) return texts[error.code];
    }
    return mutationErrorText(error);
  };
  const editDraft = (campaign: Campaign) => {
    setOpenReview(null);
    setEditing(campaign);
    form.setFieldsValue({
      ...campaign,
      pickupPointId: campaign.deliveryPlan?.pickupPointId,
      cutoffAt: dayjs(campaign.cutoffAt), dispatchAt: dayjs(campaign.dispatchAt),
        ...(campaign.estimatedArrivalStartAt ? { estimatedArrivalStartAt: dayjs(campaign.estimatedArrivalStartAt) } : {}),
        ...(campaign.estimatedArrivalEndAt ? { estimatedArrivalEndAt: dayjs(campaign.estimatedArrivalEndAt) } : {}),
      items: campaign.items.map(item => ({catalogSkuId:item.skuId,retailPriceYuan:(item.unitPriceCents/100).toFixed(2),sellableQuantity:item.stock})),
    });
    setOpen(true);
  };
  const editCampaignGroup = (campaign: Campaign) => {
    if (!campaign.campaignGroupId || campaign.campaignGroupVersion == null) return;
    const members = values.filter((member) => member.campaignGroupId === campaign.campaignGroupId);
    const firstBySku = new Map<string, Campaign["items"][number]>();
    for (const member of members) for (const item of member.items) if (!firstBySku.has(item.skuId)) firstBySku.set(item.skuId, item);
    groupForm.setFieldsValue({
      title: campaign.title,
      cutoffAt: dayjs(campaign.cutoffAt),
      groupingMode: campaign.groupingMode ?? "PER_POINT",
      minTotalQuantity: campaign.minTotalQuantity,
      failureAction: campaign.failureAction,
      points: members.map((member) => ({
        pickupPointId: member.deliveryPlan?.pickupPointId,
        dispatchAt: dayjs(member.dispatchAt),
        ...(member.estimatedArrivalStartAt ? { estimatedArrivalStartAt: dayjs(member.estimatedArrivalStartAt) } : {}),
        ...(member.estimatedArrivalEndAt ? { estimatedArrivalEndAt: dayjs(member.estimatedArrivalEndAt) } : {}),
      })),
      items: [...firstBySku.values()].map((item) => ({
        catalogSkuId: item.skuId,
        retailPriceYuan: (item.unitPriceCents / 100).toFixed(2),
        stockByPoint: members.map((member) => ({ sellableQuantity: member.items.find((candidate) => candidate.skuId === item.skuId)?.stock ?? 0 })),
      })),
    });
    setGroupEditing({ id: campaign.campaignGroupId, version: campaign.campaignGroupVersion });
    setGroupOpen(true);
  };
  const removeDraft = async () => {
    if (!deleteReview || submitting) return;
    setSubmitting(true);
    try {
      await api.deleteCampaign(deleteReview.id, deleteReview.version);
      setDeleteReview(null);
      await refreshAfterMutation(reload, message, "草稿团期已删除");
    } catch(error) { void message.error(adminErrorNotice(error, campaignError(error))); }
    finally { setSubmitting(false); }
  };
  const create = async () => {
    if (!createReview) return;
    setSubmitting(true);
    try {
      const { items, ...campaign } = createReview;
      const body = {
        ...campaign,
        cutoffAt: campaign.cutoffAt.toISOString(),
        dispatchAt: campaign.dispatchAt.toISOString(),
        estimatedArrivalStartAt: campaign.estimatedArrivalStartAt?.toISOString() ?? null,
        estimatedArrivalEndAt: campaign.estimatedArrivalEndAt?.toISOString() ?? null,
        items: items.map(({ retailPriceYuan, ...item }) => ({
          ...item,
          retailPriceCents: yuanToCents(retailPriceYuan),
        })),
      };
      const saved = editing
        ? await api.updateCampaign(editing.id, {...body,version:editing.version})
        : await api.createCampaign(body);
      setOpen(false);
      setCreateReview(null);
      form.resetFields();
      onSaved(saved);
      message.success(editing ? "草稿已更新，开售前请再次复核" : "团期已创建，开售前请再次复核");
    } catch (error) {
      // Keep the draft/review open so the operator can fix the exact field
      // rejected by the API instead of losing all entered values.
      void message.error(adminErrorNotice(error, campaignError(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const createGroup = async () => {
    if (submitting) return;
    try {
      const value = await groupForm.validateFields();
      const pointRows = value.points as Array<{ pickupPointId: string; dispatchAt: dayjs.Dayjs; estimatedArrivalStartAt?: dayjs.Dayjs | null; estimatedArrivalEndAt?: dayjs.Dayjs | null }>;
      const itemRows = value.items as Array<{ catalogSkuId: string; retailPriceYuan: string; stockByPoint: Array<{ sellableQuantity: number }> }>;
      setSubmitting(true);
      const payload = {
        title: value.title,
        cutoffAt: (value.cutoffAt as dayjs.Dayjs).toISOString(),
        groupingMode: value.groupingMode,
        minTotalQuantity: value.minTotalQuantity,
        failureAction: value.failureAction,
        points: pointRows.map((point) => ({
          pickupPointId: point.pickupPointId,
          dispatchAt: point.dispatchAt.toISOString(),
          estimatedArrivalStartAt: point.estimatedArrivalStartAt?.toISOString() ?? null,
          estimatedArrivalEndAt: point.estimatedArrivalEndAt?.toISOString() ?? null,
        })),
        items: itemRows.map((item) => ({
          catalogSkuId: item.catalogSkuId,
          retailPriceCents: yuanToCents(item.retailPriceYuan),
          stockByPoint: pointRows.map((point, index) => ({
            pickupPointId: point.pickupPointId,
            sellableQuantity: item.stockByPoint?.[index]?.sellableQuantity ?? 0,
          })),
        })),
      };
      if (groupEditing) await api.updateCampaignGroup(groupEditing.id, groupEditing.version, payload);
      else await api.createCampaignGroup(payload);
      setGroupOpen(false);
      setGroupEditing(null);
      groupForm.resetFields();
      await refreshAfterMutation(reload, message, groupEditing ? "多点活动草稿已更新" : "多点活动已创建；请逐项核对各点设置并整体开售");
    } catch (error) {
      if (!(error instanceof Error && "errorFields" in error))
        void message.error(adminErrorNotice(error, campaignError(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const action = async (id: string, name: "open" | "close" | "cancel") => {
    if (submitting) return;
    if (name === "cancel") {
      const campaign = values.find((value) => value.id === id);
      if (!campaign) return;
      try {
        setCancelReview({
          campaign,
          impact: await api.campaignCancelImpact(id),
        });
        setCancelReason("");
      } catch (error) {
        void message.error(adminErrorNotice(error, campaignError(error)));
      }
      return;
    }
    if (name === "close") {
      const campaign = values.find((value) => value.id === id);
      if (campaign) setCloseReview(campaign);
      return;
    }
    if (name === "open") {
      const campaign = values.find(value => value.id === id);
      if (campaign && Date.parse(campaign.cutoffAt) <= Date.now()) {
        void message.error("截单时间已过，请编辑草稿调整时间后再开售");
        setReviewNow(Date.now());
        return;
      }
    }
    try {
      setSubmitting(true);
      await api.campaignAction(id, name);
      await refreshAfterMutation(reload, message, name === "open" ? "团期已开售" : "团期操作已完成");
      if (name === "open") setOpenReview(null);
    } catch (error) {
      void message.error(adminErrorNotice(error, campaignError(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const confirmClose = async () => {
    if (!closeReview) return;
    setSubmitting(true);
    try {
      const result = await api.campaignAction(closeReview.id, "close", {
        reason: "运营后台手动截单",
      });
      setCloseReview(null);
      const successText =
        result.status === "LOCKED"
          ? "已截单并成团，已付款订单进入履约"
          : result.status === "POSTPONED"
            ? "本次未成团，团期已顺延一次"
            : result.status === "CANCELLED"
              ? "本次未成团，团期已取消并进入退款处理"
              : "团期截单结果已更新";
      await refreshAfterMutation(reload, message, successText);
    } catch (error) {
      void message.error(adminErrorNotice(error, campaignError(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const confirmCancel = async () => {
    if (!cancelReview || cancelReason.trim().length < 2) return;
    setSubmitting(true);
    try {
      await api.campaignAction(cancelReview.campaign.id, "cancel", {
        reason: cancelReason.trim(),
      });
      setCancelReview(null);
      await refreshAfterMutation(reload, message, "团期已取消，待付款订单已释放，已付款订单已进入退款义务");
    } catch (error) {
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const postpone = async (value: {
    cutoffAt: dayjs.Dayjs;
    dispatchAt: dayjs.Dayjs;
    estimatedArrivalStartAt?: dayjs.Dayjs;
    estimatedArrivalEndAt?: dayjs.Dayjs;
  }) => {
    if (!postponeCampaign) return;
    setSubmitting(true);
    try {
      await api.postponeCampaign(postponeCampaign.id, {
        cutoffAt: value.cutoffAt.toISOString(),
        dispatchAt: value.dispatchAt.toISOString(),
        estimatedArrivalStartAt: value.estimatedArrivalStartAt?.toISOString() ?? null,
        estimatedArrivalEndAt: value.estimatedArrivalEndAt?.toISOString() ?? null,
      });
      setPostponeCampaign(null);
      postponeForm.resetFields();
      await refreshAfterMutation(reload, message, "团期已顺延并重新进入开售；通知已进入既有队列");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const postponeGroup = async (value: {
    cutoffAt: dayjs.Dayjs;
    points: Array<{ campaignId: string; dispatchAt: dayjs.Dayjs; estimatedArrivalStartAt?: dayjs.Dayjs | null; estimatedArrivalEndAt?: dayjs.Dayjs | null }>;
  }) => {
    if (!postponeCampaign?.campaignGroupId) return;
    setSubmitting(true);
    try {
      await api.postponeCampaignGroup(postponeCampaign.campaignGroupId, {
        cutoffAt: value.cutoffAt.toISOString(),
        points: value.points.map((point) => ({
          campaignId: point.campaignId,
          dispatchAt: point.dispatchAt.toISOString(),
          estimatedArrivalStartAt: point.estimatedArrivalStartAt?.toISOString() ?? null,
          estimatedArrivalEndAt: point.estimatedArrivalEndAt?.toISOString() ?? null,
        })),
      });
      setPostponeCampaign(null);
      groupPostponeForm.resetFields();
      await refreshAfterMutation(reload, message, "未成团点位已重新开售；已成团点位继续履约");
    } catch (error) {
      void message.error(adminErrorNotice(error, campaignError(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const openLabels = async (campaign: Campaign) => {
    setLabelCampaign(campaign);
    setLabels([]);
    setLabelsError(null);
    setLabelsLoading(true);
    try {
      setLabels(await api.packingLabels(campaign.id));
    } catch (caught) {
      setLabelsError(
        mutationErrorText(caught),
      );
    } finally {
      setLabelsLoading(false);
    }
  };
  const labelsText = () =>
    labels
      .map((label, index) =>
        [
          `标签 ${index + 1}`,
          `订单号：${label.orderNo}`,
          label.fulfillmentMethod === "HOME" ? "履约：配送到家" : `自提点：${label.pickupPointName ?? label.pickupPointId}`,
          ...label.items.map((item) => `${item.name} × ${item.quantity}`),
        ].join("\n"),
      )
      .join("\n\n");
  const exportLabels = () => {
    const blob = new Blob([labelsText()], { type: "text/plain;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${labelCampaign?.title ?? "community"}-packing-labels.txt`;
    anchor.click();
    URL.revokeObjectURL(href);
  };
  const printLabels = () => {
    const popup = window.open("", "_blank");
    if (!popup) {
      void message.error("浏览器阻止了打印窗口，请允许弹出窗口后重试");
      return;
    }
    popup.document.write(
      `<pre style="font:16px/1.6 sans-serif;white-space:pre-wrap">${labelsText().replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</pre>`,
    );
    popup.document.close();
    popup.focus();
    popup.print();
  };
  return (
    <>
      <PageTitle
        title="团期管理"
        subtitle="支持单点团期与统一截单的多点活动；各点库存、发车和领取时间分别管理"
        action={
          <Space>
            <Button permission="campaigns.create" onClick={() => {
              setGroupEditing(null);
              groupForm.resetFields();
              groupForm.setFieldsValue({ groupingMode: "PER_POINT", minTotalQuantity: 1, failureAction: "CANCEL_AND_REFUND", points: [{}, {}], items: [{ retailPriceYuan: "0.01", stockByPoint: [] }] });
              setGroupOpen(true);
            }}>创建多点活动</Button>
            <Button permission="campaigns.create"
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
              const area =
                areas.find(
                  (value) => value.orderEnabled && value.regionCode === "000000",
                ) ?? areas.find((value) => value.orderEnabled);
              const point = area
                ? (points.find(
                    (value) =>
                      value.status === "ACTIVE" &&
                      value.serviceAreaId === area.id &&
                      value.id === "point-national-default",
                  ) ??
                  points.find(
                    (value) =>
                      value.status === "ACTIVE" &&
                      value.serviceAreaId === area.id,
                  ))
                : undefined;
              setEditing(null);
              form.resetFields();
              form.setFieldsValue({
                serviceAreaId: area?.id,
                pickupPointId: point?.id,
              });
              setOpen(true);
              }}
            >创建团期</Button>
          </Space>
        }
      />
      <Modal width={920} open={groupOpen} title={groupEditing ? "编辑多点活动草稿" : "创建多点活动"} okText={groupEditing ? "保存修改" : "创建活动"} cancelText="取消" confirmLoading={submitting} onOk={() => void createGroup()} onCancel={() => { if (!submitting) { setGroupOpen(false); setGroupEditing(null); groupForm.resetFields(); } }} destroyOnHidden>
        <Alert type="info" showIcon style={{ marginBottom: 16 }} message="所有自提点共用一个截单时间；各点分别扣减库存和履约。" description="各点独立模式要求每个点分别达到件数门槛；所有点合计模式只把组内已支付且未成功退款的商品件数计算一次。" />
        <Form form={groupForm} layout="vertical">
          <div className="form-grid">
            <Form.Item name="title" label="活动名称" rules={[{ required: true, min: 2, max: 80 }]}><Input /></Form.Item>
            <Form.Item name="groupingMode" label="成团口径" rules={[{ required: true }]}><Select options={[{ value: "PER_POINT", label: "各点独立成团" }, { value: "ALL_POINTS", label: "所有点合计成团" }]} /></Form.Item>
            <Form.Item name="cutoffAt" label="统一截单时间" rules={[{ required: true }]}><DatePicker showTime style={{ width: "100%" }} /></Form.Item>
            <Form.Item name="minTotalQuantity" label="最小成团件数" rules={[{ required: true, type: "number", min: 1 }]}><InputNumber min={1} max={1000000} style={{ width: "100%" }} /></Form.Item>
            <Form.Item name="failureAction" label="未成团处理" rules={[{ required: true }]}><Select options={[{ value: "CANCEL_AND_REFUND", label: "取消并原路退款" }, { value: "POSTPONE", label: "允许运营顺延一次" }]} /></Form.Item>
          </div>
          <Typography.Title level={5}>参与自提点与履约时间</Typography.Title>
          <Form.List name="points">
            {(fields, { add, remove }) => <Space direction="vertical" style={{ width: "100%" }}>
              {fields.map((field, index) => <Card key={field.key} size="small" title={`自提点 ${index + 1}`} extra={fields.length > 2 && <Button danger type="link" onClick={() => remove(field.name)}>移除</Button>}>
                <div className="form-grid">
                  <Form.Item name={[field.name, "pickupPointId"]} label="自提点" rules={[{ required: true }]}><Select showSearch optionFilterProp="label" options={points.filter((point) => point.status === "ACTIVE").map((point) => ({ value: point.id, label: `${point.name} · ${point.address}` }))} /></Form.Item>
                  <Form.Item name={[field.name, "dispatchAt"]} label="计划发车" rules={[{ required: true }]}><DatePicker showTime style={{ width: "100%" }} /></Form.Item>
                  <Form.Item name={[field.name, "estimatedArrivalStartAt"]} label="预计到货开始"><DatePicker showTime style={{ width: "100%" }} /></Form.Item>
                  <Form.Item name={[field.name, "estimatedArrivalEndAt"]} label="预计到货结束"><DatePicker showTime style={{ width: "100%" }} /></Form.Item>
                </div>
              </Card>)}
              {fields.length < 100 && <Button onClick={() => add({})}>添加自提点</Button>}
            </Space>}
          </Form.List>
          <Typography.Title level={5} style={{ marginTop: 20 }}>商品、售价与分点库存</Typography.Title>
          <Form.List name="items">
            {(fields, { add, remove }) => <Space direction="vertical" style={{ width: "100%" }}>
              {fields.map((field, index) => <Card key={field.key} size="small" title={`商品 ${index + 1}`} extra={fields.length > 1 && <Button danger type="link" onClick={() => remove(field.name)}>移除</Button>}>
                <div className="form-grid">
                  <Form.Item name={[field.name, "catalogSkuId"]} label="商品规格" rules={[{ required: true }]}><Select showSearch optionFilterProp="label" options={skus.filter((sku) => sku.status === "ACTIVE").map((sku) => ({ value: sku.id, label: `${sku.product.title} · ${sku.name}` }))} /></Form.Item>
                  <Form.Item name={[field.name, "retailPriceYuan"]} label="团购价（元）" rules={[{ required: true }]}><Input inputMode="decimal" /></Form.Item>
                </div>
                <div className="form-grid">
                  {groupPoints.map((point, pointIndex) => <Form.Item key={`${point.pickupPointId ?? pointIndex}-${field.key}`} name={[field.name, "stockByPoint", pointIndex, "sellableQuantity"]} label={`${points.find((value) => value.id === point.pickupPointId)?.name ?? `自提点 ${pointIndex + 1}`} 库存`} rules={[{ required: true, type: "number", min: 0 }]}><InputNumber min={0} max={1000000} style={{ width: "100%" }} /></Form.Item>)}
                </div>
              </Card>)}
              {fields.length < 500 && <Button onClick={() => add({ retailPriceYuan: "0.01", stockByPoint: [] })}>添加商品</Button>}
            </Space>}
          </Form.List>
        </Form>
      </Modal>
      <Modal open={!!deleteReview} title="删除草稿团期" okText="确认删除" okButtonProps={{danger:true}} confirmLoading={submitting} onOk={() => void removeDraft()} onCancel={() => setDeleteReview(null)}>
        <p>确认删除“{deleteReview?.title}”？仅允许删除没有订单或运输履约记录的草稿，同时移除其自动生成的配送计划。删除后不能恢复，审计记录保留。</p>
      </Modal>
      <ListFilters label="团期" query={query} onQuery={setQuery} status={filterStatus} onStatus={setFilterStatus} statuses={["DRAFT","OPEN","CLOSING","LOCKED","FULFILLING","POSTPONED","COMPLETED","CANCELLED"].map(value=>({value,label:displayLabel(value)}))} />
      <Table
        rowKey="id"
        dataSource={newestFirst(values).filter(v => (filterStatus === "ALL" || v.status === filterStatus) && matchesKeyword(query,...[v.title,v.deliveryPlan?.siteName]))}
        locale={{ emptyText: "暂无团期，请先配置商品、区域和自提点" }}
        columns={[
          {
            title: "团期",
            render: (_, v) => (
              <>
                <b>{v.title}</b>
                <div>{v.items.length} 个商品</div>
                {v.campaignGroupId && <Typography.Text type="secondary">多点 · {v.groupingMode === "ALL_POINTS" ? "所有点合计成团" : "各点独立成团"}</Typography.Text>}
              </>
            ),
          },
          {
            title: "截单时间",
            render: (_, v) => dateTime(v.cutoffAt),
          },
          {
            title: "预计到货",
            render: (_, v) =>
              v.estimatedArrivalStartAt && v.estimatedArrivalEndAt
                ? `${dateTime(v.estimatedArrivalStartAt)} 至 ${dateTime(v.estimatedArrivalEndAt)}`
                : "到货时间待确认",
          },
          {
            title: "固定自提点",
            render: (_, v) => v.deliveryPlan?.siteName ?? "—",
          },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "操作",
            width: 220,
            render: (_, v) => (
              <Space size="small" wrap={false}>
                {v.status === "DRAFT" && (
                  <Button permission="campaigns.open" type="primary" loading={submitting} disabled={submitting} onClick={() => setOpenReview(v)}>
                    开售
                  </Button>
                )}
                {v.status === "OPEN" && (
                  <Button permission="campaigns.close" type="primary" loading={submitting} disabled={submitting} onClick={() => void action(v.id, "close")}>
                    截单
                  </Button>
                )}
                {v.status === "POSTPONED" && (
                  <Button permission="campaigns.edit"
                    type="primary"
                    disabled={submitting}
                    onClick={() => {
                      setPostponeCampaign(v);
                      if (v.campaignGroupId) {
                        const members = values.filter((member) => member.campaignGroupId === v.campaignGroupId && member.status === "POSTPONED");
                        groupPostponeForm.setFieldsValue({
                          cutoffAt: dayjs(v.cutoffAt),
                          points: members.map((member) => ({
                            campaignId: member.id,
                            dispatchAt: dayjs(member.dispatchAt),
                            ...(member.estimatedArrivalStartAt ? { estimatedArrivalStartAt: dayjs(member.estimatedArrivalStartAt) } : {}),
                            ...(member.estimatedArrivalEndAt ? { estimatedArrivalEndAt: dayjs(member.estimatedArrivalEndAt) } : {}),
                          })),
                        });
                      } else postponeForm.setFieldsValue({
                          cutoffAt: dayjs(v.cutoffAt),
                          dispatchAt: dayjs(v.dispatchAt),
                          ...(v.estimatedArrivalStartAt ? { estimatedArrivalStartAt: dayjs(v.estimatedArrivalStartAt) } : {}),
                          ...(v.estimatedArrivalEndAt ? { estimatedArrivalEndAt: dayjs(v.estimatedArrivalEndAt) } : {}),
                        });
                    }}
                  >
                    调整团期
                  </Button>
                )}
                {v.status === "DRAFT" && v.campaignGroupId && values.findIndex((member) => member.campaignGroupId === v.campaignGroupId) === values.findIndex((member) => member.id === v.id) && can("campaigns.edit") && (
                  <Button permission="campaigns.edit" disabled={submitting} onClick={() => editCampaignGroup(v)}>编辑多点草稿</Button>
                )}
                {v.status === "DRAFT" && !v.campaignGroupId && (can("campaigns.edit") || can("campaigns.delete")) && (
                  <Dropdown
                    trigger={["click"]}
                    menu={{
                      items: [
                        ...(can("campaigns.edit") ? [{ key: "edit", label: "编辑草稿" }] : []),
                        ...(can("campaigns.delete") ? [{ key: "delete", label: "删除草稿", danger: true }] : []),
                      ],
                      onClick: ({ key }) => {
                        if (key === "edit") editDraft(v);
                        if (key === "delete") setDeleteReview(v);
                      },
                    }}
                  >
                    <Button disabled={submitting}>更多 <DownOutlined /></Button>
                  </Dropdown>
                )}
                {["OPEN", "POSTPONED"].includes(v.status) && can("campaigns.cancel") && (
                  <Dropdown
                    trigger={["click"]}
                    menu={{
                      items: [{ key: "cancel", label: "取消团期", danger: true }],
                      onClick: ({ key }) => {
                        if (key === "cancel") void action(v.id, "cancel");
                      },
                    }}
                  >
                    <Button disabled={submitting}>更多 <DownOutlined /></Button>
                  </Dropdown>
                )}
                {["LOCKED", "FULFILLING", "COMPLETED"].includes(v.status) && (
                  <Button permission="campaigns.labels" onClick={() => void openLabels(v)}>
                    生成装袋标签
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Modal
        width={760}
        open={open}
        title={editing ? "编辑草稿团期" : "创建社区团期"}
        footer={null}
        onCancel={() => setOpen(false)}
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            minTotalQuantity: 1,
            failureAction: "CANCEL_AND_REFUND",
            items: [{}],
          }}
          onFinish={(v: CampaignDraftValues) => setCreateReview(v)}
        >
          {editing?.deliveryPlan?.status === "VEHICLE_BOOKED" && <Alert style={{marginBottom:16}} type="info" message="已登记运输：保留原区域、自提点及车辆信息。修改发车时间不得晚于已登记的预计到达时间。" />}
          <Form.Item
            name="title"
            label="团期名称"
            rules={[{ required: true, min: 2 }]}
          >
            <Input />
          </Form.Item>
          <div className="form-grid">
            <Form.Item
              name="serviceAreaId"
              label="服务区域"
              rules={[{ required: true }]}
            >
              <Select
                disabled={editing?.deliveryPlan?.status === "VEHICLE_BOOKED"}
                options={areas
                  .filter((v) => v.orderEnabled)
                  .map((v) => ({ value: v.id, label: v.name }))}
              />
            </Form.Item>
            <Form.Item
              name="pickupPointId"
              label="固定自提点"
              rules={[{ required: true }]}
            >
              <Select
                disabled={editing?.deliveryPlan?.status === "VEHICLE_BOOKED"}
                options={points
                  .filter(
                    (v) => v.status === "ACTIVE" && v.serviceAreaId === areaId,
                  )
                  .map((v) => ({ value: v.id, label: v.name }))}
              />
            </Form.Item>
          </div>
          <div className="form-grid">
            <Form.Item
              name="cutoffAt"
              label="截单时间"
              rules={[{ required: true }]}
            >
              <DatePicker showTime />
            </Form.Item>
            <Form.Item
              name="dispatchAt"
              label="计划发车时间"
              dependencies={["cutoffAt"]}
              rules={[
                { required: true },
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const cutoffAt = getFieldValue("cutoffAt") as
                      | dayjs.Dayjs
                      | undefined;
                    const error = campaignScheduleError("dispatchAt", value, {
                      cutoffAt,
                    });
                    return error
                      ? Promise.reject(new Error(error))
                      : Promise.resolve();
                  },
                }),
              ]}
            >
              <DatePicker showTime />
            </Form.Item>
          </div>
          <div className="form-grid">
            <Form.Item
              name="estimatedArrivalStartAt"
              label="预计到货时段（可选）· 开始"
              dependencies={["dispatchAt"]}
              rules={[
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const endAt = getFieldValue("estimatedArrivalEndAt") as dayjs.Dayjs | undefined;
                    if (Boolean(value) !== Boolean(endAt)) return Promise.reject(new Error("预计到货开始和结束必须同时填写或同时留空"));
                    const dispatchAt = getFieldValue("dispatchAt") as
                      | dayjs.Dayjs
                      | undefined;
                    const error = campaignScheduleError(
                      "estimatedArrivalStartAt",
                      value,
                      { dispatchAt },
                    );
                    return error
                      ? Promise.reject(new Error(error))
                      : Promise.resolve();
                  },
                }),
              ]}
            >
              <DatePicker showTime />
            </Form.Item>
            <Form.Item
              name="estimatedArrivalEndAt"
              label="预计到货时段（可选）· 结束"
              dependencies={["estimatedArrivalStartAt"]}
              rules={[
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const startAt = getFieldValue(
                      "estimatedArrivalStartAt",
                    ) as dayjs.Dayjs | undefined;
                    const error = campaignScheduleError(
                      "estimatedArrivalEndAt",
                      value,
                      { estimatedArrivalStartAt: startAt },
                    );
                    if (Boolean(value) !== Boolean(startAt)) return Promise.reject(new Error("预计到货开始和结束必须同时填写或同时留空"));
                    return error
                      ? Promise.reject(new Error(error))
                      : Promise.resolve();
                  },
                }),
              ]}
            >
              <DatePicker showTime />
            </Form.Item>
          </div>
          <div className="form-grid">
            <Form.Item name="minTotalQuantity" label="最小成团件数">
              <InputNumber min={1} max={1_000_000} />
            </Form.Item>
            <Form.Item name="failureAction" label="未成团处理">
              <Select
                options={[
                  { value: "CANCEL_AND_REFUND", label: "取消并退款" },
                  { value: "POSTPONE", label: "顺延" },
                ]}
              />
            </Form.Item>
          </div>
          <Typography.Paragraph type="secondary">
            选择商品后自动带入商品默认售价，本期可单独调整。
          </Typography.Paragraph>
          <Form.List name="items">
            {(fields, { add, remove }) => {
              const selectedSkuIds = (form.getFieldValue("items") ?? [])
                .map((item: { catalogSkuId?: string }) => item?.catalogSkuId)
                .filter((id: string | undefined): id is string => Boolean(id));
              return (
              <>
                {fields.map((field) => (
                  <Card
                    key={field.key}
                    size="small"
                    style={{ marginBottom: 12 }}
                  >
                    <Space align="start" wrap>
                      <Form.Item
                        name={[field.name, "catalogSkuId"]}
                        label="商品"
                        rules={[{ required: true }]}
                      >
                        <Select
                          style={{ width: 240 }}
                          options={skus
                            .filter(
                              (v) =>
                                v.status === "ACTIVE" &&
                                (v.id === form.getFieldValue(["items", field.name, "catalogSkuId"]) ||
                                  !selectedSkuIds.includes(v.id)),
                            )
                            .map((v) => ({
                              value: v.id,
                              label: `${v.product.title} · ${v.name} · 产地：${v.product.origin}`,
                            }))}
                          onChange={(catalogSkuId: string) => {
                            const sku = skus.find((value) => value.id === catalogSkuId);
                            if (!sku) return;
                            form.setFieldValue(
                              ["items", field.name, "retailPriceYuan"],
                              centsToYuan(sku.retailPriceCents),
                            );
                            form.setFieldValue(
                              ["items", field.name, "sellableQuantity"],
                              sku.defaultSellableQuantity,
                            );
                          }}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[field.name, "retailPriceYuan"]}
                        label="本团售价（元）"
                        rules={[priceRule]}
                      >
                        <Input
                          inputMode="decimal"
                          placeholder="例如 19.90"
                          autoComplete="off"
                        />
                      </Form.Item>
                      <Form.Item
                        name={[field.name, "sellableQuantity"]}
                        label="可售量"
                        rules={[
                          { required: true },
                          { type: "number", min: 1, message: "可售量至少 1" },
                        ]}
                      >
                        <InputNumber min={1} max={1_000_000} />
                      </Form.Item>
                      <Form.Item label={<span aria-hidden="true">&nbsp;</span>} colon={false}>
                        <Button danger onClick={() => remove(field.name)}>
                          移除
                        </Button>
                      </Form.Item>
                    </Space>
                  </Card>
                ))}
                <Button onClick={() => add()}>添加商品</Button>
              </>
              );
            }}
          </Form.List>
          <div style={{ marginTop: 24 }}>
            <Button type="primary" htmlType="submit">
              下一步：发布复核
            </Button>
          </div>
        </Form>
      </Modal>
      <Modal
        open={Boolean(postponeCampaign)}
        title={postponeCampaign?.campaignGroupId ? "顺延多点活动" : "顺延团期"}
        footer={null}
        destroyOnHidden
        onCancel={() => !submitting && setPostponeCampaign(null)}
      >
        {postponeCampaign?.campaignGroupId ? <>
          <Alert type="info" showIcon message="统一调整截单时间，并逐点确认履约时间" description="只有本轮未成团的点位会重新开售；已成团点位继续履约。活动最多顺延一次。" style={{ marginBottom: 16 }} />
          <Form form={groupPostponeForm} layout="vertical" onFinish={(value) => void postponeGroup(value)}>
            <Form.Item name="cutoffAt" label="新的统一截单时间" rules={[{ required: true }]}><DatePicker showTime disabled={submitting} /></Form.Item>
            <Form.List name="points">
              {(fields) => <Space direction="vertical" style={{ width: "100%" }}>
                {fields.map((field) => {
                  const campaignId = groupPostponeForm.getFieldValue(["points", field.name, "campaignId"]) as string;
                  const campaign = values.find((member) => member.id === campaignId);
                  return <Card key={field.key} size="small" title={campaign?.deliveryPlan?.siteName ?? "自提点"}>
                    <Form.Item name={[field.name, "campaignId"]} hidden><Input /></Form.Item>
                    <div className="form-grid">
                      <Form.Item name={[field.name, "dispatchAt"]} label="新计划发车" rules={[{ required: true }]}><DatePicker showTime disabled={submitting} /></Form.Item>
                      <Form.Item name={[field.name, "estimatedArrivalStartAt"]} label="预计到货开始"><DatePicker showTime disabled={submitting} /></Form.Item>
                      <Form.Item name={[field.name, "estimatedArrivalEndAt"]} label="预计到货结束"><DatePicker showTime disabled={submitting} /></Form.Item>
                    </div>
                  </Card>;
                })}
              </Space>}
            </Form.List>
            <Button type="primary" htmlType="submit" loading={submitting}>重新开售失败点位</Button>
          </Form>
        </> : <>
        <Alert
          type="info"
          showIcon
          message="请填写新的完整时间窗口"
          description="所有时间必须晚于当前时间，并满足截单早于发车、预计到货不早于发车。"
          style={{ marginBottom: 16 }}
        />
        <Form form={postponeForm} layout="vertical" onFinish={(value) => void postpone(value)}>
          <div className="form-grid">
            <Form.Item
              name="cutoffAt"
              label="新截单时间"
              rules={[{ required: true, message: "请选择新的截单时间" }]}
            >
              <DatePicker showTime disabled={submitting} />
            </Form.Item>
            <Form.Item
              name="dispatchAt"
              label="新发车时间"
              dependencies={["cutoffAt"]}
              rules={[
                { required: true, message: "请选择新的发车时间" },
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const cutoffAt = getFieldValue("cutoffAt") as dayjs.Dayjs | undefined;
                    return !value || !cutoffAt || value.isAfter(cutoffAt)
                      ? Promise.resolve()
                      : Promise.reject(new Error("发车时间必须晚于截单时间"));
                  },
                }),
              ]}
            >
              <DatePicker showTime disabled={submitting} />
            </Form.Item>
          </div>
          <div className="form-grid">
            <Form.Item
              name="estimatedArrivalStartAt"
              label="新预计到货时段（可选）· 开始"
              dependencies={["dispatchAt"]}
              rules={[
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const end = getFieldValue("estimatedArrivalEndAt") as dayjs.Dayjs | undefined;
                    if (Boolean(value) !== Boolean(end)) return Promise.reject(new Error("预计到货开始和结束必须同时填写或同时留空"));
                    const dispatchAt = getFieldValue("dispatchAt") as dayjs.Dayjs | undefined;
                    return !value || !dispatchAt || !value.isBefore(dispatchAt)
                      ? Promise.resolve()
                      : Promise.reject(new Error("预计到货不能早于发车"));
                  },
                }),
              ]}
            >
              <DatePicker showTime disabled={submitting} />
            </Form.Item>
            <Form.Item
              name="estimatedArrivalEndAt"
              label="新预计到货时段（可选）· 结束"
              dependencies={["estimatedArrivalStartAt"]}
              rules={[
                ({ getFieldValue }) => ({
                  validator: (_, value: dayjs.Dayjs | undefined) => {
                    const start = getFieldValue("estimatedArrivalStartAt") as dayjs.Dayjs | undefined;
                    if (Boolean(value) !== Boolean(start)) return Promise.reject(new Error("预计到货开始和结束必须同时填写或同时留空"));
                    return !value || !start || !value.isBefore(start)
                      ? Promise.resolve()
                      : Promise.reject(new Error("预计到货结束不能早于开始"));
                  },
                }),
              ]}
            >
              <DatePicker showTime disabled={submitting} />
            </Form.Item>
          </div>
          <Button type="primary" htmlType="submit" loading={submitting}>
            确认顺延
          </Button>
        </Form>
        </>}
      </Modal>
      <Modal
        width={760}
        open={!!createReview}
        title={editing ? "保存草稿前复核" : "创建前发布复核"}
        okText={editing ? "确认保存草稿" : "确认创建团期"}
        cancelText="返回修改"
        confirmLoading={submitting}
        onOk={() => void create()}
        onCancel={() => setCreateReview(null)}
      >
        {createReview && (
          <CampaignReview
            title={createReview.title}
            point={points.find((v) => v.id === createReview.pickupPointId)}
            cutoffAt={createReview.cutoffAt}
            dispatchAt={createReview.dispatchAt}
            {...(createReview.estimatedArrivalStartAt
              ? { estimatedArrivalStartAt: createReview.estimatedArrivalStartAt }
              : {})}
            {...(createReview.estimatedArrivalEndAt
              ? { estimatedArrivalEndAt: createReview.estimatedArrivalEndAt }
              : {})}
            minTotalQuantity={createReview.minTotalQuantity}
            failureAction={failureActionText(createReview.failureAction)}
            items={createReview.items.map((item) => ({
              id: item.catalogSkuId,
              title:
                skus.find((v) => v.id === item.catalogSkuId)
                  ? `${skus.find((v) => v.id === item.catalogSkuId)!.product.title} · ${skus.find((v) => v.id === item.catalogSkuId)!.name} · 产地：${skus.find((v) => v.id === item.catalogSkuId)!.product.origin}`
                  : item.catalogSkuId,
              price: money(yuanToCents(item.retailPriceYuan)),
              sellableQuantity: item.sellableQuantity,
            }))}
          />
        )}
      </Modal>
      <Modal
        width={760}
        open={!!openReview}
        title="开售前二次确认"
        confirmLoading={submitting}
        okButtonProps={{disabled: openExpired || submitting}}
        okText="已复核，确认开售"
        cancelText="暂不开售"
        onOk={() => openReview && void action(openReview.id, "open")}
        onCancel={() => setOpenReview(null)}
      >
        {openReview && <Alert style={{marginBottom:16}} type={openExpired ? "error" : "info"}
          message={openExpired ? "截单时间已过，不能开售" : "请确认时间与商品信息后开售"}
          description={openExpired ? "请编辑草稿，调整截单、发车及到货时间后重新复核。" : "开售后商品价格与固定自提点将锁定。"}
          action={<Button onClick={() => editDraft(openReview)}>编辑草稿</Button>} />}
        {openReview && (
          <CampaignReview
            title={openReview.title}
            point={points.find(
              (v) => v.id === openReview.deliveryPlan?.pickupPointId,
            )}
            cutoffAt={openReview.cutoffAt}
            dispatchAt={openReview.dispatchAt}
            estimatedArrivalStartAt={openReview.estimatedArrivalStartAt}
            estimatedArrivalEndAt={openReview.estimatedArrivalEndAt}
            minTotalQuantity={openReview.minTotalQuantity}
            failureAction={failureActionText(openReview.failureAction)}
            items={openReview.items.map((item) => ({
              id: item.skuId,
              title: `${item.title} · ${item.skuName} · 产地：${item.origin ?? "—"}`,
              price: money(item.unitPriceCents),
              sellableQuantity: item.stock,
            }))}
          />
        )}
      </Modal>
      <Modal
        width={720}
        open={!!labelCampaign}
        title={labelCampaign ? `${labelCampaign.title} · 装袋标签` : "装袋标签"}
        onCancel={() => setLabelCampaign(null)}
        footer={
          <Space>
            <Button
              onClick={() => labelCampaign && void openLabels(labelCampaign)}
              loading={labelsLoading}
            >
              重试加载
            </Button>
            <Button disabled={!labels.length} onClick={printLabels}>
              打印标签
            </Button>
            <Button type="primary" disabled={!labels.length} onClick={exportLabels}>
              导出标签
            </Button>
          </Space>
        }
      >
        {labelsLoading ? (
          <Card loading />
        ) : labelsError ? (
          <Alert
            type="error"
            showIcon
            message="装袋标签加载失败"
            description={labelsError}
            action={
              <Button
                size="small"
                onClick={() => labelCampaign && void openLabels(labelCampaign)}
              >
                重试
              </Button>
            }
          />
        ) : labels.length === 0 ? (
          <Empty description="该已截单团期暂无合格已付款订单，无需生成装袋标签" />
        ) : (
          <Table
            rowKey="orderId"
            pagination={false}
            dataSource={labels}
            columns={[
              { title: "订单号", dataIndex: "orderNo" },
              {
                title: "自提点",
                render: (_, label) => label.pickupPointName ?? label.pickupPointId,
              },
              {
                title: "逐商品",
                render: (_, label) =>
                  label.items.map((item) => `${item.name} × ${item.quantity}`).join("；"),
              },
            ]}
          />
        )}
      </Modal>
      <Modal
        open={!!closeReview}
        title="确认立即截单"
        okText="立即截单"
        cancelText="返回"
        confirmLoading={submitting}
        onOk={() => void confirmClose()}
        onCancel={() => !submitting && setCloseReview(null)}
        destroyOnHidden
      >
        {closeReview && (
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            <Alert
              type="warning"
              showIcon
              message={`${closeReview.title} 将立即停止收单`}
              description={
                (closeReview.paidQuantity ?? closeReview.items.reduce((sum, item) => sum + (item.paidQuantity ?? 0), 0)) < closeReview.minTotalQuantity
                  ? `当前未达到 ${closeReview.minTotalQuantity} 件成团门槛；截单后将按“${closeReview.failureAction === "POSTPONE" && (closeReview.postponementCount ?? 0) < 1 ? "顺延一次" : "取消并退款"}”处理。`
                  : "已达到成团门槛；截单后待付款订单将关闭，已付款订单进入履约。"
              }
            />
            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label="原计划截单">
                {dateTime(closeReview.cutoffAt)}
              </Descriptions.Item>
              <Descriptions.Item label="当前成团进度">
                已支付 {closeReview.paidQuantity ?? closeReview.items.reduce((sum, item) => sum + (item.paidQuantity ?? 0), 0)} / {closeReview.minTotalQuantity} 件
              </Descriptions.Item>
              <Descriptions.Item label="预计到货">
                {closeReview.estimatedArrivalStartAt && closeReview.estimatedArrivalEndAt
                  ? `${dateTime(closeReview.estimatedArrivalStartAt)} 至 ${dateTime(closeReview.estimatedArrivalEndAt)}`
                  : "到货时间待确认"}
              </Descriptions.Item>
            </Descriptions>
          </Space>
        )}
      </Modal>
      <Modal
        open={!!cancelReview}
        title="取消团期前二次确认"
        okText="确认取消并创建退款义务"
        cancelText="返回"
        confirmLoading={submitting}
        okButtonProps={{ danger: true, disabled: cancelReason.trim().length < 2 }}
        onOk={() => void confirmCancel()}
        onCancel={() => {
          if (!submitting) {
            setCancelReview(null);
            setCancelReason("");
          }
        }}
        destroyOnHidden
      >
        {cancelReview && (
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            <Alert
              type="error"
              showIcon
              message="取消后不可重新开售"
              description="待付款订单会释放库存；已付款订单会创建唯一、可恢复的退款义务，并按既有通知队列处理。"
            />
            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label="待付款订单">
                {cancelReview.impact.pendingPaymentOrderCount} 单
              </Descriptions.Item>
              <Descriptions.Item label="已付款订单">
                {cancelReview.impact.paidOrderCount} 单
              </Descriptions.Item>
              <Descriptions.Item label="预计退款金额">
                {money(cancelReview.impact.estimatedRefundCents)}
              </Descriptions.Item>
            </Descriptions>
            <Input.TextArea
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="请填写取消原因（至少 2 个字符）"
              rows={3}
              disabled={submitting}
              aria-label="取消原因"
            />
          </Space>
        )}
      </Modal>
    </>
  );
}

function CampaignReview({
  title,
  point,
  cutoffAt,
  dispatchAt,
  estimatedArrivalStartAt,
  estimatedArrivalEndAt,
  minTotalQuantity,
  failureAction,
  items,
}: {
  title: string;
  point: PickupPoint | undefined;
  cutoffAt: string | dayjs.Dayjs;
  dispatchAt: string | dayjs.Dayjs;
  estimatedArrivalStartAt?: string | dayjs.Dayjs | null;
  estimatedArrivalEndAt?: string | dayjs.Dayjs | null;
  minTotalQuantity: number;
  failureAction: string;
  items: Array<{
    id: string;
    title: string;
    price: string;
    sellableQuantity: number;
  }>;
}) {
  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Alert
        type="warning"
        showIcon
        message="开售后不可修改"
        description="固定自提点、截单时间、预计到货时段（如填写）、商品及售价、可售量、成团门槛和未成团处理将被锁定。"
      />
      <Descriptions bordered size="small" column={1}>
        <Descriptions.Item label="团期">{title}</Descriptions.Item>
        <Descriptions.Item label="固定自提点">
          {point ? `${point.name}（${point.address}）` : "未找到自提点"}
        </Descriptions.Item>
        <Descriptions.Item label="截单时间">
          {dateTime(cutoffAt)}
        </Descriptions.Item>
        <Descriptions.Item label="计划发车时间">
          {dateTime(dispatchAt)}
        </Descriptions.Item>
        <Descriptions.Item label="预计到货窗口">
          {estimatedArrivalStartAt && estimatedArrivalEndAt
            ? `${dateTime(estimatedArrivalStartAt)} 至 ${dateTime(estimatedArrivalEndAt)}`
            : "到货时间待确认"}
        </Descriptions.Item>
        <Descriptions.Item label="最小成团件数">
          {minTotalQuantity} 件
        </Descriptions.Item>
        <Descriptions.Item label="未成团处理">
          {failureAction}
        </Descriptions.Item>
      </Descriptions>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={items}
        columns={[
          { title: "商品", dataIndex: "title" },
          { title: "售价", dataIndex: "price" },
          { title: "可售量", dataIndex: "sellableQuantity" },
        ]}
      />
    </Space>
  );
}
