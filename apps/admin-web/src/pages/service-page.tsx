import { PageTitle, Status, mutationErrorText, refreshAfterMutation } from "../admin-page-support.tsx";
import { PermissionButton as Button, useCan } from "../access-context.tsx";
import { OperationsQueueTable } from "../operations-queue-table.tsx";
import { adminErrorNotice } from "../request-error.tsx";
import { useState } from "react";
import { Alert, App as AntApp, DatePicker, Form, Input, Modal, Space, Spin, Tabs, Typography } from "antd";
import type dayjs from "dayjs";
import { api, type FulfillmentException, type PickupWindow } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { displayLabel } from "../labels.ts";
import { dateTime, refundAmountText } from "../admin-page-support.tsx";

export function PickupWindowQueue({
  values,
  reload,
}: {
  values: PickupWindow[];
  roles: string[];
  reload: () => Promise<void>;
}) {
  const { message } = AntApp.useApp();
  const [action, setAction] = useState<{
    window: PickupWindow;
    type: "extend" | "refund" | "loss";
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<{
    deadlineAt?: dayjs.Dayjs;
    note: string;
  }>();
  const can = useCan();
  const canOperate = can("service.pickup");
  if (!can("service.pickup-view")) return null;
  const submit = async (value: { deadlineAt?: dayjs.Dayjs; note: string }) => {
    if (!action) return;
    setSubmitting(true);
    try {
      if (action.type === "extend") {
        if (!value.deadlineAt) return;
        await api.extendPickup(action.window.orderId, {
          deadlineAt: value.deadlineAt.toISOString(),
          note: value.note.trim(),
        });
      } else {
        await api.disposePickup(action.window.orderId, {
          action: action.type === "refund" ? "REFUND" : "LOSS",
          note: value.note.trim(),
        });
      }
      setAction(null);
      form.resetFields();
      await refreshAfterMutation(reload, message, "领取窗口已更新");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <>
      <Typography.Title level={4}>逾期领取处理</Typography.Title>
      <OperationsQueueTable
        rowKey="orderId"
        loadPage={api.pickupWindowsPage} refreshToken={values} statuses={["EXPIRED_PENDING", "REFUND_PENDING", "HELD", "ACTIVE", "EXTENDED", "LOSS_RECORDED", "CLOSED"]}
        locale={{ emptyText: "暂无需要运营处理的领取窗口" }}
        columns={[
          { title: "订单", render: (_, value) => value.orderNo ?? value.orderId },
          {
            title: "自提点",
            render: (_, value) => value.pickupPointName ?? value.pickupPointId ?? "—",
          },
          { title: "截止时间", render: (_, value) => dateTime(value.deadlineAt) },
          { title: "状态", render: (_, value) => <Status value={value.status} /> },
          {
            title: "下一责任",
            render: (_, value) =>
              value.nextResponsibility
                ? displayLabel(value.nextResponsibility)
                : "—",
          },
          {
            title: "操作",
            render: (_, value) =>
              value.status === "EXPIRED_PENDING" && canOperate ? (
                <Space wrap>
                  <Button onClick={() => setAction({ window: value, type: "extend" })}>
                    一次延期
                  </Button>
                  <Button onClick={() => setAction({ window: value, type: "refund" })}>
                    登记退款
                  </Button>
                  <Button danger onClick={() => setAction({ window: value, type: "loss" })}>
                    登记报损
                  </Button>
                </Space>
              ) : (
                "当前无需运营处理"
              ),
          },
        ]}
      />
      <Modal
        open={!!action}
        title={
          action?.type === "extend"
            ? "确认一次延期领取"
            : action?.type === "refund"
              ? "确认登记逾期退款"
              : "确认登记逾期报损"
        }
        footer={null}
        onCancel={() => !submitting && setAction(null)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(value) => void submit(value)}>
          {action?.type === "extend" && (
            <Form.Item
              name="deadlineAt"
              label="新的领取截止时间"
              rules={[{ required: true, message: "请选择新的领取截止时间" }]}
            >
              <DatePicker showTime disabled={submitting} />
            </Form.Item>
          )}
          <Form.Item
            name="note"
            label="处理原因"
            rules={[{ required: true, min: 2, message: "请填写处理原因" }]}
          >
            <Input.TextArea rows={3} disabled={submitting} />
          </Form.Item>
          <Button type="primary" danger={action?.type === "loss"} htmlType="submit" loading={submitting}>
            二次确认并提交
          </Button>
        </Form>
      </Modal>
    </>
  );
}

export function Service({
  view,
  quality,
  cancellations,
  exceptions,
  pickupWindows,
  roles,
  reload,
  loading,
  error,
}: {
  view: AdminPage;
  quality: Awaited<ReturnType<typeof api.quality>>;
  cancellations: Awaited<ReturnType<typeof api.cancellations>>;
  exceptions: FulfillmentException[];
  pickupWindows: PickupWindow[];
  roles: string[];
  reload: () => Promise<void>;
  loading: boolean;
  error: string | null;
}) {
  const { message } = AntApp.useApp();
  const can = useCan();
  const canAcceptQuality = can("service.accept");
  const canDecideQuality = can("service.decision");
  const canReviewCancellation = can("cancellations.review");
  const [serviceTab, setServiceTab] = useState("quality");
  const [qualityAction, setQualityAction] = useState<{
    value: Awaited<ReturnType<typeof api.quality>>[number];
    type: "accept" | "approve" | "reject";
    note?: string;
  } | null>(null);
  const [cancellationAction, setCancellationAction] = useState<{
    value: Awaited<ReturnType<typeof api.cancellations>>[number];
    approved: boolean;
    note?: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submitQuality = async () => {
    if (!qualityAction?.note) return;
    setSubmitting(true);
    try {
      if (qualityAction.type === "accept")
        await api.acceptQuality(qualityAction.value.id, qualityAction.note);
      else
        await api.decideQuality(
          qualityAction.value.id,
          qualityAction.type === "approve",
          qualityAction.note,
        );
      setQualityAction(null);
      await refreshAfterMutation(reload, message, "品质售后已更新");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const submitCancellation = async () => {
    if (!cancellationAction?.note) return;
    setSubmitting(true);
    try {
      await api.reviewCancellation(
        cancellationAction.value.orderId,
        cancellationAction.approved,
        cancellationAction.note,
      );
      setCancellationAction(null);
      await refreshAfterMutation(reload, message, "取消申请已更新");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const qualityActionLabel = (type: NonNullable<typeof qualityAction>["type"]) =>
    type === "accept" ? "受理" : type === "approve" ? "批准退款" : "拒绝申请";
  return (
    <>
      <PageTitle
        title={view === "cancellations" ? "取消申请" : "售后与异常"}
        subtitle={view === "cancellations" ? "审核客服登记的异常取消，跟进历史申请" : "按问题类型处理售后，退款执行请前往财务退款待办"}
      />
      {loading && <div className="neutral-loading-strip" role="status" aria-label="正在刷新售后队列"><Spin size="small" /></div>}
      {error && (
        <Alert
          type="error"
          showIcon
          message="售后队列加载失败"
          description={error}
          action={<Button size="small" onClick={() => void reload().catch(() => undefined)}>重试</Button>}
        />
      )}
      {view !== "cancellations" && <Tabs
        aria-label="售后问题类型"
        activeKey={serviceTab}
        onChange={setServiceTab}
        items={[
          { key: "quality", label: "品质售后" },
          { key: "differences", label: "履约差异" },
          ...(can("service.pickup-view") ? [{ key: "pickup", label: "逾期领取" }] : []),
        ]}
      />}
      {view !== "cancellations" && <section aria-label="品质售后列表" hidden={serviceTab !== "quality"}>
      <Typography.Paragraph type="secondary">受理商品质量问题，查看审核结果与退款进度。</Typography.Paragraph>
      <OperationsQueueTable
        rowKey="id"
        loadPage={api.qualityPage} refreshToken={quality} statuses={["REGISTERED", "ACCEPTED", "REFUNDING", "REJECTED", "RESOLVED"]}
        columns={[
          { title: "订单", render: (_, value) => <>{value.orderNo ?? value.orderId}
            {value.homeDeliveredAt && <div>配送到家 · {dateTime(value.homeDeliveredAt)} 送达</div>}</> },
          {
            title: "商品/数量/问题",
            render: (_, value) =>
              value.items
                .map(
                  (item) =>
                    `${item.name} × ${item.quantity}：${item.description}`,
                )
                .join("；"),
          },
          { title: "申报时间", render: (_, value) => dateTime(value.registeredAt) },
          { title: "受理说明", render: (_, value) => value.acceptanceNote ?? "—" },
          { title: "决定说明", render: (_, value) => value.decisionNote ?? "—" },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "操作",
            render: (_, v) => (
              <Space>
                {canAcceptQuality && v.status === "REGISTERED" && (
                  <Button
                    onClick={() => setQualityAction({ value: v, type: "accept" })}
                  >
                    受理
                  </Button>
                )}
                {canDecideQuality && v.status === "ACCEPTED" && (
                  <>
                    <Button
                      type="primary"
                      onClick={() => setQualityAction({ value: v, type: "approve" })}
                    >
                      批准退款
                    </Button>
                    <Button
                      danger
                      onClick={() => setQualityAction({ value: v, type: "reject" })}
                    >
                      拒绝
                    </Button>
                  </>
                )}
              </Space>
            ),
          },
        ]}
      />
      </section>}
      {view === "cancellations" && <>
      <Typography.Title level={4}>取消申请</Typography.Title>
      <OperationsQueueTable
        rowKey="id"
        loadPage={api.cancellationsPage} refreshToken={cancellations} statuses={["PENDING_REVIEW", "APPROVED_WAITING_FINANCE", "DIRECT_REFUNDING", "REFUNDING", "REFUNDED", "REJECTED"]}
        columns={[
          { title: "订单", render: (_, value) => value.orderNo ?? value.orderId },
          { title: "原因", dataIndex: "reason" },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "操作",
            render: (_, v) => (
              <Space>
                {canReviewCancellation && v.status === "PENDING_REVIEW" && (
                  <>
                    <Button
                      type="primary"
                      onClick={() => setCancellationAction({ value: v, approved: true })}
                    >
                      批准
                    </Button>
                    <Button
                      danger
                      onClick={() => setCancellationAction({ value: v, approved: false })}
                    >
                      拒绝
                    </Button>
                  </>
                )}
              </Space>
            ),
          },
        ]}
      />
      </>}
      {view !== "cancellations" && <section aria-label="履约差异列表" hidden={serviceTab !== "differences"}>
      <Typography.Paragraph type="secondary">查看少货、破损等到货差异及处理进度；登记和确认差异请前往“发货管理—到货异常处理”。</Typography.Paragraph>
      <OperationsQueueTable
        rowKey="id"
        loadPage={api.exceptionsPage} refreshToken={exceptions} statuses={["REGISTERED", "REFUND_CONFIRMED", "REFUND_PROCESSING", "RESOLVED"]}
        columns={[
          { title: "订单", render: (_, value) => value.orderNo ?? value.orderId ?? "—" },
          { title: "自提点", render: (_, value) => value.pickupPointName ?? value.pickupPointId ?? "—" },
          { title: "异常类型", render: (_, value) => value.items.map((item) => displayLabel(item.reason)).join("、") },
          {
            title: "逐商品数量",
            render: (_, value) =>
              value.items
                .map((item) => `${item.name} × ${item.affectedQuantity}`)
                .join("；"),
          },
          { title: "预计退款", render: (_, value) => refundAmountText(value) },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          { title: "运营确认说明", dataIndex: "resolutionNote" },
        ]}
      />
      </section>}
      {view !== "cancellations" && can("service.pickup-view") && <section aria-label="逾期领取列表" hidden={serviceTab !== "pickup"}>
        <PickupWindowQueue values={pickupWindows} roles={roles} reload={reload} />
      </section>}
      <Modal
        open={Boolean(qualityAction && !qualityAction.note)}
        title={qualityAction ? `填写${qualityActionLabel(qualityAction.type)}说明` : ""}
        footer={null}
        destroyOnHidden
        onCancel={() => !submitting && setQualityAction(null)}
      >
        <Form
          layout="vertical"
          onFinish={(value: { note: string }) =>
            qualityAction &&
            setQualityAction({ ...qualityAction, note: value.note.trim() })
          }
        >
          <Form.Item name="note" label="处理说明" rules={[{ required: true, min: 2, message: "必须填写处理说明" }]}>
            <Input.TextArea rows={3} disabled={submitting} />
          </Form.Item>
          <Button type="primary" htmlType="submit">继续复核</Button>
        </Form>
      </Modal>
      <Modal
        open={Boolean(qualityAction?.note)}
        title="二次确认品质售后处理"
        okText="确认提交"
        cancelText="返回修改"
        confirmLoading={submitting}
        onOk={() => void submitQuality()}
        onCancel={() => !submitting && setQualityAction(null)}
      >
        确认{qualityAction ? qualityActionLabel(qualityAction.type) : ""}该品质售后？
      </Modal>
      <Modal
        open={Boolean(cancellationAction && !cancellationAction.note)}
        title={cancellationAction?.approved ? "填写取消批准理由" : "填写取消拒绝理由"}
        footer={null}
        destroyOnHidden
        onCancel={() => !submitting && setCancellationAction(null)}
      >
        <Form
          layout="vertical"
          onFinish={(value: { note: string }) =>
            cancellationAction &&
            setCancellationAction({ ...cancellationAction, note: value.note.trim() })
          }
        >
          <Form.Item name="note" label="审核理由" extra="审核理由顾客可见，请勿填写内部备注或个人信息。" rules={[{ required: true, min: 2, message: "必须填写审核理由" }]}>
            <Input.TextArea rows={3} disabled={submitting} />
          </Form.Item>
          <Button type="primary" htmlType="submit">继续复核</Button>
        </Form>
      </Modal>
      <Modal
        open={Boolean(cancellationAction?.note)}
        title="二次确认取消申请审核"
        okText="确认提交"
        cancelText="返回修改"
        confirmLoading={submitting}
        onOk={() => void submitCancellation()}
        onCancel={() => !submitting && setCancellationAction(null)}
      >
        确认{cancellationAction?.approved ? "批准" : "拒绝"}该异常取消申请？
      </Modal>
    </>
  );
}
