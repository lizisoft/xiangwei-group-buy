import { PageTitle, Status, mutationErrorText, refreshAfterMutation } from "../admin-page-support.tsx";
import { PermissionButton as Button, useCan } from "../access-context.tsx";
import { newestFirst } from "../list-order.ts";
import { adminErrorNotice } from "../request-error.tsx";
import { useEffect, useState } from "react";
import { Alert, App as AntApp, Card, Descriptions, Empty, Form, Input, Modal, Select, Space, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { api, type Campaign, type CommunityDelivery, type DeliveryPlan, type PackingLabel } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { displayLabel } from "../labels.ts";
import { getDeliveryActionLabels, getDeliveryNextStep, dispatchBlockReason, dispatchFailureText, getLogisticsViewState } from "../logistics-ui.ts";
import { ArrivalConfirmationModal } from "./arrival-confirmation-modal.tsx";

export function Logistics({
  view,
  plans,
  deliveries,
  batches,
  campaigns,
  roles,
  loading,
  error,
  reload,
  onNavigate,
}: {
  view: AdminPage;
  plans: DeliveryPlan[];
  deliveries: CommunityDelivery[];
  batches: Array<{ id: string; campaignId: string; status: string }>;
  campaigns: Campaign[];
  roles: string[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  onNavigate: (page: AdminPage) => void;
}) {
  const { message } = AntApp.useApp();
  const [vehicle, setVehicle] = useState<DeliveryPlan | null>(null);
  const [transportType, setTransportType] = useState<"PLATFORM_SELF" | "THIRD_PARTY">("THIRD_PARTY");
  const [vehicleEmergency, setVehicleEmergency] = useState(false);
  const [vehicleForm] = Form.useForm();
  const [arrival, setArrival] = useState<CommunityDelivery | null>(null);
  const [allocationSubmitting, setAllocationSubmitting] = useState(false);
  const [dispatchReview, setDispatchReview] = useState<DeliveryPlan | null>(
    null,
  );
  const [dispatchLabels, setDispatchLabels] = useState<PackingLabel[] | null>(null);
  const [dispatchLoadError, setDispatchLoadError] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [reviewReload, setReviewReload] = useState(0);
  const reviewCampaign = campaigns.find((value) => value.id === dispatchReview?.campaignId);
  const reviewBatch = batches.find((value) => value.campaignId === dispatchReview?.campaignId);
  const reviewBlock = dispatchReview ? dispatchBlockReason({
    ...(reviewCampaign ? { campaignStatus: reviewCampaign.status } : {}),
    planStatus: dispatchReview.status,
    ...(reviewBatch ? { batchStatus: reviewBatch.status } : {}),
  }) : null;
  useEffect(() => {
    let cancelled = false;
    setDispatchLabels(null);
    setDispatchLoadError(null);
    setDispatchError(null);
    if (dispatchReview && !reviewBlock) {
      void api.packingLabels(dispatchReview.campaignId).then((values) => {
        if (!cancelled) setDispatchLabels(values.filter((label) => label.fulfillmentMethod !== "HOME"));
      }).catch((error: unknown) => {
        if (!cancelled) setDispatchLoadError(`无法核实本团待发货订单：${dispatchFailureText(error, mutationErrorText(error))}`);
      });
    }
    return () => { cancelled = true; };
  }, [dispatchReview, reviewBlock, reviewReload]);
  const dispatchQuantity = dispatchLabels?.flatMap((value) => value.items).reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const cannotDispatch = reviewBlock ?? dispatchLoadError ??
    (dispatchLabels === null ? "正在核实本团已付款待发货订单，请稍候" :
      dispatchLabels.length === 0 || dispatchQuantity === 0 ? "本团没有可发货的已付款订单，请先到订单管理核实付款与订单状态" : null);
  const [dispatchSubmitting, setDispatchSubmitting] = useState(false);
  const [vehicleSubmitting, setVehicleSubmitting] = useState(false);
  const can = useCan();
  const canOperate = can("logistics.edit") || can("logistics.dispatch") || can("arrival-exceptions.confirm");
  const emergencyProxy = roles.includes("SUPER_ADMIN");
  const viewState = getLogisticsViewState({
    loading,
    error,
    planCount: plans.length,
  });
  const openVehicle = (plan: DeliveryPlan, emergency = false) => {
    setVehicleEmergency(emergency);
    setVehicle(plan);
    setTransportType(plan.logisticsPlatform === "平台自送" ? "PLATFORM_SELF" : "THIRD_PARTY");
    vehicleForm.setFieldsValue({
      logisticsPlatform: plan.logisticsPlatform ?? undefined,
      vehicleOrderNo: plan.vehicleOrderNo ?? undefined,
      driverName: plan.driverName ?? undefined,
      driverPhone: plan.driverPhone ?? undefined,
      vehiclePlate: plan.vehiclePlate ?? undefined,
      reason: undefined,
    });
  };
  const dispatch = async () => {
    if (!dispatchReview || cannotDispatch || dispatchSubmitting) return;
    const campaignId = dispatchReview.campaignId;
    const existing = batches.find((value) => value.campaignId === campaignId);
    setDispatchSubmitting(true);
    setDispatchError(null);
    let createdBatch = existing;
    try {
      const batch = existing ?? (await api.createBatch(campaignId));
      createdBatch = batch;
      if (batch.status !== "DRAFT") {
        setDispatchError("该批次已不处于待发车状态，请刷新查看最新运输状态");
        return;
      }
      await api.dispatch(batch.id);
      setDispatchReview(null);
      await refreshAfterMutation(reload, message, "批次已发车");
    } catch (error) {
      const reason = dispatchFailureText(error, mutationErrorText(error));
      setDispatchError(createdBatch
        ? `发车未完成：${reason}。已创建的批次保留，可在条件满足后重试发车。`
        : `批次创建未确认：${reason}。请刷新核实后重试。`);
    } finally {
      setDispatchSubmitting(false);
    }
  };
  const saveVehicle = async (value: {
    logisticsPlatform: string;
    vehicleOrderNo?: string;
    driverName?: string;
    driverPhone?: string;
    vehiclePlate?: string;
    reason?: string;
  }) => {
    if (!vehicle || vehicleSubmitting) return;
    setVehicleSubmitting(true);
    try {
      const body = {
        logisticsPlatform: transportType === "PLATFORM_SELF" ? "平台自送" : value.logisticsPlatform,
        vehicleOrderNo:
          transportType === "PLATFORM_SELF"
            ? (vehicle.vehicleOrderNo ?? null)
            : (value.vehicleOrderNo?.trim() || null),
        driverName: value.driverName ?? null,
        driverPhone: value.driverPhone ?? null,
        vehiclePlate: value.vehiclePlate ?? null,
        estimatedArrivalAt: vehicle.estimatedArrivalAt ?? null,
      };
      if (vehicleEmergency)
        await api.correctVehicle(vehicle.id, {
          ...body,
          reason: value.reason?.trim() ?? "",
        });
      else await api.bookVehicle(vehicle.id, body);
      setVehicle(null);
      await refreshAfterMutation(reload, message, "运输信息已保存");
    } catch (error) {
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setVehicleSubmitting(false);
    }
  };
  const confirmAllocation = async (communityDeliveryId: string) => {
    if (allocationSubmitting) return;
    setAllocationSubmitting(true);
    try {
      await api.confirmAllocation(communityDeliveryId);
      await refreshAfterMutation(reload, message, "到货异常范围已确认");
    } catch (error) {
      void message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setAllocationSubmitting(false);
    }
  };
  return (
    <>
      <PageTitle
        title={view === "arrival-exceptions" ? "到货异常处理" : "发货与运输"}
        subtitle="管理已成团订单的运输信息和发车进度；发车后由对应自提点确认到货"
      />
      {view !== "arrival-exceptions" && <>
      {viewState === "error" ? (
        <Alert
          type="error"
          showIcon
          message="发货数据加载失败"
          description={error}
          action={
            <Button aria-label="重试" onClick={() => void reload().catch(() => undefined)}>
              重试
            </Button>
          }
        />
      ) : viewState === "empty" ? (
        <Card title="发货任务">
          <Empty description="暂无可发货团期，请先创建商品和团期">
            <Typography.Paragraph type="secondary">
              创建团期并绑定自提点后，运营可在此登记运输信息；登记后仍可在发车前编辑。
            </Typography.Paragraph>
            <Button type="primary" onClick={() => onNavigate("campaigns")}>
              去创建团期
            </Button>
          </Empty>
        </Card>
      ) : (
        <Table
          rowKey="id"
          loading={loading}
          dataSource={newestFirst(plans)}
          columns={[
          {
            title: "团期与车辆",
            render: (_, v) => (
              <Space direction="vertical" size={2}>
                <Typography.Text strong>
                  {campaigns.find((c) => c.id === v.campaignId)?.title ?? v.campaignId}
                </Typography.Text>
                <Typography.Text type="secondary">
                  {v.vehicleOrderNo ? `运输单 ${v.vehicleOrderNo}` : "运输信息未登记"}
                </Typography.Text>
              </Space>
            ),
          },
          { title: "履约状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "下一步",
            render: (_, v) => {
              const batch = batches.find((value) => value.campaignId === v.campaignId);
              const campaign = campaigns.find((value) => value.id === v.campaignId);
              return getDeliveryNextStep({
                status: v.status,
                ...(campaign ? { campaignStatus: campaign.status } : {}),
                ...(batch ? { batchStatus: batch.status } : {}),
              });
            },
          },
          { title: "送达自提点", dataIndex: "siteName" },
          {
            title: "操作",
            render: (_, v) => {
              const batch = batches.find(
                (value) => value.campaignId === v.campaignId,
              );
              const campaign = campaigns.find((value) => value.id === v.campaignId);
              const actionLabels = getDeliveryActionLabels({
                status: v.status,
                canOperate,
                emergencyProxy,
                ...(campaign ? { campaignStatus: campaign.status } : {}),
                ...(batch ? { batchStatus: batch.status } : {}),
              });
              return (
                <Space wrap>
                  {actionLabels.includes("登记运输信息") && (
                    <Button permission="logistics.edit" onClick={() => openVehicle(v)}>
                      登记运输信息
                    </Button>
                  )}
                  {actionLabels.includes("编辑运输信息") && (
                    <>
                      <Button permission="logistics.edit" onClick={() => openVehicle(v)}>
                        编辑运输信息
                      </Button>
                      {actionLabels.includes("确认发车") ||
                      actionLabels.includes("创建批次并发车") ? (
                        <Button permission="logistics.dispatch"
                          type="primary"
                          onClick={() => setDispatchReview(v)}
                        >
                          {actionLabels.includes("确认发车")
                            ? "确认发车"
                            : "创建批次并发车"}
                        </Button>
                      ) : null}
                    </>
                  )}
                  {actionLabels.includes("紧急纠正运输信息") && (
                      <Button danger onClick={() => openVehicle(v, true)}>
                        紧急纠正运输信息
                      </Button>
                  )}
                  {batch?.status === "DRAFT" && !canOperate && (
                    <Typography.Text type="secondary">
                      批次已创建，等待运营确认发车
                    </Typography.Text>
                  )}
                </Space>
              );
            },
          },
        ]}
        />
      )}
      </>}
      {view === "arrival-exceptions" && <>
      {error && <Alert type="error" showIcon message="到货数据加载失败" description={error} action={<Button onClick={() => void reload().catch(() => undefined)}>重试</Button>} />}
      <Typography.Title level={4}>到货与异常</Typography.Title>
      {viewState === "error" ? null : deliveries.length === 0 && !loading ? (
        <Card title="到货与异常">
          <Empty description="暂无点位到货记录">
            <Typography.Paragraph type="secondary">
              团期发车后，由授权点位负责人逐商品确认到货；如有短少或破损，由运营确认受影响订单后交财务处理。
            </Typography.Paragraph>
          </Empty>
        </Card>
      ) : (
        <Table
          rowKey="id"
          loading={loading}
          dataSource={newestFirst(deliveries, value => value.arrivalConfirmedAt ?? value.createdAt)}
          columns={[
          { title: "团期", dataIndex: "campaignTitle" },
          { title: "自提点", dataIndex: "siteName" },
          { title: "到货状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "异常处理",
            render: (_, v) =>
              v.allocationDraftStatus
                ? displayLabel(v.allocationDraftStatus)
                : "—",
          },
          {
            title: "操作",
            render: (_, v) => (
              <Space wrap>
                {emergencyProxy && v.dispatchBatchId && !v.arrivalConfirmed && (
                  <Button danger onClick={() => setArrival(v)}>
                    紧急代办到货
                  </Button>
                )}
                {canOperate &&
                  v.communityDeliveryId &&
                  v.allocationDraftStatus ===
                    "PENDING_OPERATOR_CONFIRMATION" && (
                    <Button permission="arrival-exceptions.confirm"
                      type="primary"
                      loading={allocationSubmitting}
                      disabled={allocationSubmitting}
                      onClick={() => void confirmAllocation(v.communityDeliveryId!)}
                    >
                      确认异常范围
                    </Button>
                  )}
                {!v.arrivalConfirmed && !v.dispatchBatchId && (
                  <Typography.Text type="secondary">
                    等待运营发车
                  </Typography.Text>
                )}
                {!v.arrivalConfirmed &&
                  v.dispatchBatchId &&
                  v.status === "IN_TRANSIT" &&
                  !emergencyProxy && (
                    <Typography.Text type="secondary">
                      等待点位负责人确认到货
                    </Typography.Text>
                  )}
                {v.arrivalConfirmed &&
                  v.allocationDraftStatus ===
                    "PENDING_OPERATOR_CONFIRMATION" && (
                    <Typography.Text type="warning">
                      待运营确认异常范围
                    </Typography.Text>
                  )}
                {v.arrivalConfirmed &&
                  v.allocationDraftStatus !==
                    "PENDING_OPERATOR_CONFIRMATION" && (
                    <Typography.Text type="secondary">
                      到货已确认
                    </Typography.Text>
                  )}
              </Space>
            ),
          },
        ]}
        />
      )}
      </>}
      <Modal
        open={!!vehicle}
        title={
          vehicleEmergency
            ? "紧急纠正运输信息"
            : vehicle?.status === "SITE_CONFIRMED"
              ? "登记运输信息"
              : "编辑运输信息"
        }
        footer={null}
        onCancel={() => {
          setVehicle(null);
          setVehicleEmergency(false);
          vehicleForm.resetFields();
        }}
      >
        {vehicleEmergency && (
          <Alert
            type="warning"
            showIcon
            message="发车后普通编辑已锁定，仅超级管理员可紧急纠正；操作会写入审计。"
            style={{ marginBottom: 16 }}
          />
        )}
        <Form
          form={vehicleForm}
          layout="vertical"
          onFinish={(v) => void saveVehicle(v)}
        >
          <Form.Item label="运输方式" required>
            <Select
              value={transportType}
              onChange={(value: "PLATFORM_SELF" | "THIRD_PARTY") => {
                setTransportType(value);
                if (value === "PLATFORM_SELF") vehicleForm.setFieldValue("logisticsPlatform", "平台自送");
                else if (vehicleForm.getFieldValue("logisticsPlatform") === "平台自送") vehicleForm.setFieldValue("logisticsPlatform", undefined);
              }}
              options={[{ value: "PLATFORM_SELF", label: "平台自送" }, { value: "THIRD_PARTY", label: "第三方承运" }]}
              disabled={vehicleSubmitting}
            />
          </Form.Item>
          {transportType === "THIRD_PARTY" && (
            <>
              <Form.Item
                name="logisticsPlatform"
                label="承运方"
                rules={[{ required: true, message: "请填写第三方承运方" }]}
              >
                <Input placeholder="例如：第三方物流或合作车队" />
              </Form.Item>
              <Form.Item
                name="vehicleOrderNo"
                label="运单号（可选）"
                extra="第三方承运提供的货物查询编号，没有可留空"
              >
                <Input placeholder="有运单号时填写" />
              </Form.Item>
            </>
          )}
          <div className="form-grid">
            <Form.Item name="driverName" label="司机">
              <Input />
            </Form.Item>
            <Form.Item name="driverPhone" label="电话">
              <Input />
            </Form.Item>
          </div>
          <Form.Item name="vehiclePlate" label="车牌">
            <Input />
          </Form.Item>
          {vehicleEmergency && (
            <Form.Item
              name="reason"
              label="紧急纠正原因"
              rules={[{ required: true, min: 2, message: "请填写纠正原因" }]}
            >
              <Input.TextArea rows={3} />
            </Form.Item>
          )}
          <Button
            type="primary"
            htmlType="submit"
            loading={vehicleSubmitting}
            disabled={vehicleSubmitting}
          >
            保存
          </Button>
        </Form>
      </Modal>
      <Modal
        open={!!dispatchReview}
        title="发车前复核"
        confirmLoading={dispatchSubmitting}
        okButtonProps={{ disabled: Boolean(cannotDispatch) }}
        okText="确认发车"
        cancelText="返回修改"
        onCancel={() => setDispatchReview(null)}
        onOk={() => void dispatch()}
      >
        {dispatchReview && (
          <>
          {cannotDispatch && <Alert type={dispatchLabels === null && !reviewBlock && !dispatchLoadError ? "info" : "warning"} showIcon message={cannotDispatch} style={{ marginBottom: 16 }}
            action={dispatchLoadError ? <Button size="small" onClick={() => setReviewReload((value) => value + 1)}>重试核实</Button> : undefined} />}
          {dispatchError && <Alert type="error" showIcon message={dispatchError} style={{ marginBottom: 16 }} />}
          <Descriptions column={1} bordered size="small">
            <Descriptions.Item label="团期">
              {campaigns.find((value) => value.id === dispatchReview.campaignId)?.title ??
                dispatchReview.campaignId}
            </Descriptions.Item>
            <Descriptions.Item label="团期状态">
              {reviewCampaign ? <Status value={reviewCampaign.status} /> : "尚未加载"}
            </Descriptions.Item>
            <Descriptions.Item label="自提点">
              {dispatchReview.siteName}
            </Descriptions.Item>
            <Descriptions.Item label="承运方">
              {dispatchReview.logisticsPlatform ?? "—"}
            </Descriptions.Item>
            <Descriptions.Item label="运输单号">
              {dispatchReview.vehicleOrderNo ?? "—"}
            </Descriptions.Item>
            <Descriptions.Item label="司机 / 车牌">
              {[dispatchReview.driverName, dispatchReview.vehiclePlate]
                .filter(Boolean)
                .join(" / ") || "—"}
            </Descriptions.Item>
            <Descriptions.Item label="已付款发货订单 / 商品数量">
              {dispatchLabels === null ? "待核实" : `${dispatchLabels.length} 单 / ${dispatchQuantity} 件`}
            </Descriptions.Item>
          </Descriptions>
          </>
        )}
      </Modal>
      <ArrivalConfirmationModal
        arrival={arrival}
        emergencyProxy={emergencyProxy}
        onClose={() => setArrival(null)}
        onConfirmed={reload}
      />
    </>
  );
}
