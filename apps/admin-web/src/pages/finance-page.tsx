import { PageTitle, Status, money, mutationErrorText, refreshAfterMutation } from "../admin-page-support.tsx";
import { PermissionButton as Button, useCan } from "../access-context.tsx";
import { OperationsQueueTable } from "../operations-queue-table.tsx";
import { adminErrorNotice } from "../request-error.tsx";
import { useCallback, useEffect, useState } from "react";
import { Alert, App as AntApp, Card, Descriptions, Form, Input, Modal, Select, Space, Spin, Tabs, Tag, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { api, type FulfillmentException, type PickupWindow, type QueueQuery } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { displayLabel } from "../labels.ts";
import { adminLoadErrorText } from "../logistics-ui.ts";
import { dateTime, refundAmountText, safeRefundAmount } from "../admin-page-support.tsx";

export function refundReferenceFromUrl(): string {
  return new URLSearchParams(window.location.search).get("refundReference")?.trim() ?? "";
}

export function Finance({
  view,
  refunds,
  ledger,
  quality,
  cancellations,
  exceptions,
  pickupWindows,
  reload,
  onQualityRefunded,
  onCancellationRefunded,
  loading,
  error,
}: {
  view: AdminPage;
  refunds: Awaited<ReturnType<typeof api.finance>> | null;
  ledger: Awaited<ReturnType<typeof api.ledger>>;
  quality: Awaited<ReturnType<typeof api.quality>>;
  cancellations: Awaited<ReturnType<typeof api.cancellations>>;
  exceptions: FulfillmentException[];
  pickupWindows: PickupWindow[];
  roles: string[];
  reload: () => Promise<void>;
  onQualityRefunded: (
    result: Pick<
      Awaited<ReturnType<typeof api.quality>>[number],
      "id" | "status" | "financeRefundStatus" | "financeRefundStatuses"
    >,
  ) => void;
  onCancellationRefunded: (
    result: Pick<
      Awaited<ReturnType<typeof api.cancellations>>[number],
      "id" | "orderId" | "status"
    >,
  ) => void;
  loading: boolean;
  error: string | null;
}) {
  const { message } = AntApp.useApp();
  const can = useCan();
  const canExecuteRefund = can("finance.refund");
  const initialRefundReference = view === "finance-records" ? refundReferenceFromUrl() : "";
  const [refundPage, setRefundPage] = useState(refunds);
  const [ledgerPage, setLedgerPage] = useState(ledger);
  const [refundOrderId, setRefundOrderId] = useState(initialRefundReference);
  const [refundStatus, setRefundStatus] = useState("");
  const [ledgerReferenceId, setLedgerReferenceId] = useState("");
  const [refundCursors, setRefundCursors] = useState<string[]>([]);
  const [ledgerCursors, setLedgerCursors] = useState<string[]>([]);
  const [financePageLoading, setFinancePageLoading] = useState(false);
  useEffect(() => { setRefundOrderId(initialRefundReference); setRefundStatus(""); }, [initialRefundReference]);
  useEffect(() => { setRefundPage(refunds); setRefundCursors([]); }, [refunds]);
  useEffect(() => { setLedgerPage(ledger); setLedgerCursors([]); }, [ledger]);
  const loadRefundHistory = async (cursor?: string) => {
    setFinancePageLoading(true);
    try { const page = await api.finance({ pageSize: 25, ...(cursor ? { cursor } : {}), ...(refundOrderId.trim() ? { reference: refundOrderId.trim() } : {}), ...(refundStatus ? { status: refundStatus } : {}) }); setRefundPage(page); }
    catch (error) { void message.error(adminLoadErrorText(error)); }
    finally { setFinancePageLoading(false); }
  };
  const loadLedgerPage = async (cursor?: string) => {
    setFinancePageLoading(true);
    try { setLedgerPage(await api.ledger({ pageSize: 25, ...(cursor ? { cursor } : {}), ...(ledgerReferenceId.trim() ? { referenceId: ledgerReferenceId.trim() } : {}) })); }
    catch (error) { void message.error(adminLoadErrorText(error)); }
    finally { setFinancePageLoading(false); }
  };
  const [refundTarget, setRefundTarget] = useState<FulfillmentException | null>(null);
  const [refundDraft, setRefundDraft] = useState<{
    exception: FulfillmentException;
    note: string;
  } | null>(null);
  const [pickupRefundTarget, setPickupRefundTarget] = useState<PickupWindow | null>(null);
  const [qualityRefundTarget, setQualityRefundTarget] = useState<{
    value: Awaited<ReturnType<typeof api.quality>>[number];
    mode: "EXECUTE" | "CONFIRM_SETTLED";
  } | null>(null);
  const [cancellationRefundTarget, setCancellationRefundTarget] = useState<
    Awaited<ReturnType<typeof api.cancellations>>[number] | null
  >(null);
  const [submitting, setSubmitting] = useState(false);
  const [activeRefundTab, setActiveRefundTab] = useState("quality");
  const [financeDetail, setFinanceDetail] = useState<{title: string; rows: Array<{label: string; value: string}>} | null>(null);
  const openFinanceDetail = (title: string, rows: Array<{label: string; value: string}>) => setFinanceDetail({title, rows});
  const loadArrivalExceptions = useCallback(async (query: QueueQuery) => {
    const page = await api.exceptionsPage({...query, sourceStage: "PICKUP_ARRIVAL"});
    return {...page, data: page.data.map(value => ({...value,
      refundAmountCents: value.financeRefundFacts?.refundAmountCents ?? null,
      financialFactsError: value.financialFactsError || value.financeRefundFacts?.financialFactsError || (value.financeRefundFacts ? null : "退款金额待核查，请刷新后重试"),
      refundAmountKind: value.financeRefundFacts?.refundAmountKind ?? null,
      refundStatus: value.financeRefundFacts?.refundStatus ?? null,
    }))};
  }, []);
  const qualityRefundExecutionLabel = (status: string) => {
    if (status === "SUCCEEDED") return "退款已完成";
    if (status === "MANUAL_HOLD") return "退款已挂起，等待人工处理";
    if (status === "RETRYABLE_FAILURE") return "退款恢复中";
    if (status === "SUBMISSION_UNKNOWN") return "退款结果核验中";
    return "退款处理中";
  };
  const executeExceptionRefund = async () => {
    if (!refundDraft || refundDraft.exception.financialFactsError || safeRefundAmount(refundDraft.exception) === null) return;
    setSubmitting(true);
    try {
      await api.refundException(refundDraft.exception.id, refundDraft.note);
      setRefundDraft(null);
      setRefundTarget(null);
      await refreshAfterMutation(reload, message, "差异退款已提交，已刷新退款与账本状态");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const executePickupRefund = async () => {
    if (!pickupRefundTarget) return;
    setSubmitting(true);
    try {
      await api.executePickupRefund(pickupRefundTarget.orderId);
      setPickupRefundTarget(null);
      await refreshAfterMutation(reload, message, "逾期领取退款已提交，已刷新退款与账本状态");
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const executeQualityRefund = async () => {
    if (!qualityRefundTarget) return;
    setSubmitting(true);
    try {
      const result = await api.refundQuality(qualityRefundTarget.value.id);
      // The mutation is authoritative.  Keep its terminal fact in the visible
      // queue before the follow-up read starts, so a transient or delayed read
      // cannot leave a stale financial action available for the same case.
      onQualityRefunded(result);
      setQualityRefundTarget(null);
      await refreshAfterMutation(
        reload,
        message,
        qualityRefundTarget.mode === "CONFIRM_SETTLED"
          ? "退款结清已确认，未再次提交退款"
          : result.status === "RESOLVED"
          ? "品质退款已完成，退款与账本状态已收敛"
          : "品质退款已提交，系统正在同步退款与账本状态",
      );
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  const executeCancellationRefund = async () => {
    if (!cancellationRefundTarget) return;
    setSubmitting(true);
    try {
      const result = await api.refundCancellation(
        cancellationRefundTarget.orderId,
      );
      onCancellationRefunded(result);
      setCancellationRefundTarget(null);
      await refreshAfterMutation(
        reload,
        message,
        result.status === "REFUNDED"
          ? "取消退款已完成，退款与账本状态已收敛"
          : "取消退款已提交，系统正在同步退款与账本状态",
      );
    } catch (caught) {
      void message.error(adminErrorNotice(caught, mutationErrorText(caught)));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <>
      <PageTitle title={view === "finance-records" ? "退款记录" : view === "finance-ledger" ? "账务流水" : "退款待办"} subtitle={view === "finance" ? "选择退款类型，核对金额后处理；商品与审核说明可在详情中查看" : "查看退款进度与账务明细"} />
      {loading && <div className="neutral-loading-strip" role="status" aria-label="正在刷新财务数据"><Spin size="small" /></div>}
      {error && (
        <Alert
          type="error"
          showIcon
          message="财务数据加载失败"
          description={error}
          action={<Button size="small" onClick={() => void reload().catch(() => undefined)}>重试</Button>}
        />
      )}
      {view === "finance-records" && <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input aria-label="退款检索" placeholder="按订单号 / 退款单号筛选" value={refundOrderId} onChange={e => setRefundOrderId(e.target.value)} onPressEnter={() => { setRefundCursors([]); void loadRefundHistory(); }} />
        <Select aria-label="退款状态筛选" allowClear placeholder="全部状态" value={refundStatus || undefined} onChange={value => { setRefundStatus(value ?? ""); setRefundCursors([]); }} options={["CREATED","SUBMISSION_UNKNOWN","PROCESSING","RETRYABLE_FAILURE","FAILED","MANUAL_HOLD","SUCCEEDED"].map(value => ({value,label:displayLabel(value)}))} />
        <Button onClick={() => { setRefundCursors([]); void loadRefundHistory(); }}>筛选</Button>
        <span>共 {refundPage?.total ?? 0} 条</span>
        <Button disabled={!refundCursors.length || financePageLoading} onClick={() => { const stack=refundCursors.slice(0,-1); setRefundCursors(stack); void loadRefundHistory(stack.at(-1)); }}>上一页</Button>
        <Button disabled={!refundPage?.nextCursor || financePageLoading} onClick={() => { const next=refundPage?.nextCursor; if(next){setRefundCursors(v=>[...v,next]); void loadRefundHistory(next);} }}>下一页</Button>
      </Space>
      <Table
        rowKey="id"
        loading={financePageLoading}
        pagination={false}
        dataSource={refundPage?.items ?? []}
        columns={[
          { title: "退款单", dataIndex: "providerRefundNo" },
          { title: "退款类型", render: (_, v) => v.refundType === "FULL" ? "整单退款" : "部分退款" },
          { title: "退款时间", render: (_, v) => dateTime(v.createdAt) },
          { title: "订单", dataIndex: "orderId" },
          { title: "金额", render: (_, v) => money(v.amountCents) },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          { title: "机构核查", render: (_, v) => v.manualProviderStatus ?? "—" },
          { title: "核查说明", render: (_, v) => <Space direction="vertical" size={0}><span>{v.manualHoldReason ?? v.lastError ?? "—"}</span>{v.manualProviderStatus === "ABNORMAL" && <Typography.Text type="warning">请在微信支付商户平台“交易中心”人工审核退款</Typography.Text>}</Space> },
          { title: "操作", render: (_, v) => v.status === "MANUAL_HOLD" && canExecuteRefund ? <Space>
            <Button disabled={financePageLoading} onClick={async () => { setFinancePageLoading(true); try { await api.checkManualRefund(v.refundType, v.id); await loadRefundHistory(refundCursors.at(-1)); void message.success("已查询原退款号的机构状态"); } catch (error) { void message.error(adminErrorNotice(error)); } finally { setFinancePageLoading(false); } }}>查询机构</Button>
            { v.manualProviderStatus === "NOT_FOUND" && (v.manualRetryAttempts ?? 0) < 1 && <Button type="primary" disabled={financePageLoading} onClick={() => Modal.confirm({title: "确认恢复原退款义务", content: `机构确认原退款号 ${v.providerRefundNo} 不存在。系统将沿用原退款号和参数提交，不会新建退款单；人工恢复最多一次。`, okText: "确认恢复", cancelText: "取消", onOk: async () => { setFinancePageLoading(true); try { await api.retryManualRefund(v.refundType, v.id); await loadRefundHistory(refundCursors.at(-1)); void message.success("已按原退款号提交恢复"); } catch (error) { void message.error(adminErrorNotice(error)); throw error; } finally { setFinancePageLoading(false); } } })}>恢复原退款</Button> }
            { (v.manualRetryAttempts ?? 0) >= 1 && <Typography.Text type="warning">人工恢复次数已用完，请按退款机构指引继续处理</Typography.Text> }
          </Space> : "—" },
        ]}
      />
      </>}
      {view === "finance" && <>
      <Tabs
        activeKey={activeRefundTab}
        onChange={setActiveRefundTab}
        items={[
          {key: "quality", label: "品质退款"},
          {key: "cancellations", label: "取消退款"},
          {key: "arrival", label: "到货差异"},
          {key: "overdue", label: "逾期领取"},
        ]}
      />
      <Card size="small" aria-label="退款待办分类">
      {activeRefundTab === "quality" && <section aria-label="品质售后退款">
        <Typography.Title level={4}>品质售后退款</Typography.Title>
        <OperationsQueueTable
          rowKey="id"
          loadPage={api.qualityPage} refreshToken={quality} fixedStatus="REFUNDING"
          locale={{ emptyText: "暂无待执行的品质退款" }}
          columns={[
            { title: "订单", render: (_, value) => value.orderNo ?? value.orderId },
            { title: "退款金额", render: (_, value) => refundAmountText(value) },
            { title: "状态", render: (_, value) => value.financeRefundStatus || value.refundStatus ? qualityRefundExecutionLabel(value.financeRefundStatus || value.refundStatus!) : "待执行" },
            {
              title: "操作",
              render: (_, value) => <Space>
                {canExecuteRefund && value.status === "REFUNDING" && !value.financeRefundStatus && value.refundAmountKind !== "RECORDED" ? (
                  <Button type="primary" disabled={Boolean(value.financialFactsError) || safeRefundAmount(value) === null} title={value.financialFactsError ?? undefined} onClick={() => setQualityRefundTarget({ value, mode: "EXECUTE" })}>执行退款</Button>
                ) : null}
                {canExecuteRefund && value.status === "REFUNDING" && (value.financeRefundStatuses ?? []).length > 0 && (value.financeRefundStatuses ?? []).every(status => status === "SUCCEEDED") ? (
                  <Button type="primary" onClick={() => setQualityRefundTarget({ value, mode: "CONFIRM_SETTLED" })}>确认退款已结清</Button>
                ) : null}
                <Button type="link" onClick={() => openFinanceDetail(`品质退款 · ${value.orderNo ?? value.orderId}`, [{label: "商品与数量", value: value.items.map(item => `${item.name} × ${item.quantity}：${item.description}`).join("；") || "—"}, {label: "决定说明", value: value.decisionNote ?? "—"}, {label: "退款金额", value: refundAmountText(value)}])}>查看详情</Button>
              </Space>,
            },
          ]}
        />
      </section>}
      {activeRefundTab === "cancellations" && <section aria-label="截单后取消退款">
        <Typography.Title level={4}>截单后取消退款</Typography.Title>
        <OperationsQueueTable
          rowKey="id"
          loadPage={api.cancellationsPage} refreshToken={cancellations} fixedStatus="APPROVED_WAITING_FINANCE"
          locale={{ emptyText: "暂无待执行的截单后取消退款" }}
          columns={[
            { title: "订单", render: (_, value) => value.orderNo ?? value.orderId },
            { title: "退款金额", render: (_, value) => refundAmountText(value) },
            { title: "状态", render: (_, value) => value.refundStatus ? qualityRefundExecutionLabel(value.refundStatus) : <Status value={value.status} /> },
            {
              title: "操作",
              render: (_, value) => <Space>
                {canExecuteRefund && value.status === "APPROVED_WAITING_FINANCE" && value.refundAmountKind !== "RECORDED" ? <Button type="primary" disabled={Boolean(value.financialFactsError) || safeRefundAmount(value) === null} title={value.financialFactsError ?? undefined} onClick={() => setCancellationRefundTarget(value)}>执行退款</Button> : null}
                <Button type="link" onClick={() => openFinanceDetail(`取消退款 · ${value.orderNo ?? value.orderId}`, [{label: "取消原因", value: value.reason}, {label: "运营审核理由", value: value.reviewNote ?? "—"}, {label: "订单商品", value: value.items.map(item => `${item.name} × ${item.quantity}`).join("；") || "—"}, {label: "退款金额", value: refundAmountText(value)}])}>查看详情</Button>
              </Space>,
            },
          ]}
        />
      </section>}
      {activeRefundTab === "arrival" && <section aria-label="到货差异退款">
        <Typography.Title level={4}>到货差异退款</Typography.Title>
        <OperationsQueueTable
          rowKey="id"
          loadPage={loadArrivalExceptions} refreshToken={exceptions} statuses={["REFUND_CONFIRMED", "REFUND_PROCESSING", "RESOLVED"]} defaultStatus="REFUND_CONFIRMED" allowAllStatuses={false}
          locale={{ emptyText: "暂无履约差异退款" }}
          columns={[
          { title: "订单", render: (_, value) => value.orderNo ?? value.orderId ?? "—" },
          { title: "自提点", render: (_, value) => value.pickupPointName ?? value.pickupPointId ?? "—" },
          { title: "退款金额", render: (_, value) => refundAmountText(value) },
          { title: "状态", render: (_, value) => value.refundStatus ? qualityRefundExecutionLabel(value.refundStatus) : <Status value={value.status} /> },
          {
            title: "操作",
            render: (_, value) => <Space>
              {canExecuteRefund && value.status === "REFUND_CONFIRMED" && value.refundAmountKind !== "RECORDED" ? <Button type="primary" disabled={Boolean(value.financialFactsError) || safeRefundAmount(value) === null} title={value.financialFactsError ?? undefined} onClick={() => setRefundTarget(value)}>执行退款</Button> : null}
              <Button type="link" onClick={() => openFinanceDetail(`到货差异 · ${value.orderNo ?? value.orderId ?? "未知订单"}`, [{label: "自提点", value: value.pickupPointName ?? value.pickupPointId ?? "—"}, {label: "异常类型", value: value.items.map(item => displayLabel(item.reason)).join("、") || "—"}, {label: "商品与数量", value: value.items.map(item => `${item.name} × ${item.affectedQuantity}：${item.description}`).join("；") || "—"}, {label: "运营确认说明", value: value.resolutionNote ?? "—"}, {label: "金额事实", value: refundAmountText(value)}])}>查看详情</Button>
            </Space>,
          },
          ]}
        />
      </section>}
      {activeRefundTab === "overdue" && <section aria-label="逾期领取退款">
        <Typography.Title level={4}>逾期领取退款</Typography.Title>
        <OperationsQueueTable
          rowKey="orderId"
          loadPage={api.pickupWindowsPage} refreshToken={pickupWindows} fixedStatus="REFUND_PENDING"
          locale={{ emptyText: "暂无待执行的逾期领取退款" }}
          columns={[
          { title: "订单/自提点", render: (_, value) => `${value.orderNo ?? value.orderId} · ${value.pickupPointName ?? value.pickupPointId ?? "—"}` },
          { title: "截止时间", render: (_, value) => dateTime(value.deadlineAt) },
          { title: "状态", render: (_, value) => value.refundStatus ? qualityRefundExecutionLabel(value.refundStatus) : <Status value={value.status} /> },
          { title: "退款金额", render: (_, value) => refundAmountText(value) },
          {
            title: "操作",
            render: (_, value) => <Space>
              {canExecuteRefund && value.status === "REFUND_PENDING" && value.refundStatus !== "SUCCEEDED" && value.refundAmountKind !== "RECORDED" ? <Button type="primary" disabled={Boolean(value.financialFactsError) || safeRefundAmount(value) === null} title={value.financialFactsError ?? undefined} onClick={() => setPickupRefundTarget(value)}>执行退款</Button> : null}
              <Button type="link" onClick={() => openFinanceDetail(`逾期领取退款 · ${value.orderNo ?? value.orderId}`, [{label: "截止时间", value: dateTime(value.deadlineAt)}, {label: "处理说明", value: value.dispositionNote ?? "—"}, {label: "退款金额", value: refundAmountText(value)}])}>查看详情</Button>
            </Space>,
          },
          ]}
        />
      </section>}
      </Card>
      </>}
      {view === "finance-ledger" && <section aria-label="财务流水">
        <Typography.Title level={4}>财务流水</Typography.Title>
        <Space wrap style={{ marginBottom: 12 }}>
          <Input aria-label="关联单据筛选" placeholder="订单号、订单 ID 或关联单据 ID" value={ledgerReferenceId} onChange={e => setLedgerReferenceId(e.target.value)} onPressEnter={() => {setLedgerCursors([]);void loadLedgerPage();}} />
          <Button onClick={() => {setLedgerCursors([]);void loadLedgerPage();}}>筛选</Button>
          <span>共 {ledgerPage.total} 条</span>
          <Button disabled={!ledgerCursors.length || financePageLoading} onClick={() => {const stack=ledgerCursors.slice(0,-1);setLedgerCursors(stack);void loadLedgerPage(stack.at(-1));}}>上一页</Button>
          <Button disabled={!ledgerPage.nextCursor || financePageLoading} onClick={() => {const next=ledgerPage.nextCursor;if(next){setLedgerCursors(v=>[...v,next]);void loadLedgerPage(next);}}}>下一页</Button>
        </Space>
        <Table
          loading={financePageLoading}
          pagination={false}
          rowKey="id"
          dataSource={ledgerPage.items}
          columns={[
          { title: "事件", render: (_, value) => displayLabel(value.eventType) },
          { title: "关联单据", render: (_, value) => (
            <Space direction="vertical" size={0}>
              {value.orderNo && (
                <span>订单 {value.orderId && can("orders.view") ? (
                  <a href={`?${new URLSearchParams({ page: "orders", orderId: value.orderId })}`} target="_blank" rel="noopener noreferrer">{value.orderNo}</a>
                ) : value.orderNo}</span>
              )}
              {value.refundNo && (
                <span>退款单 {can("finance-records.view") ? (
                  <a href={`?${new URLSearchParams({ page: "finance-records", refundReference: value.refundNo })}`} target="_blank" rel="noopener noreferrer">{value.refundNo}</a>
                ) : value.refundNo}</span>
              )}
              {!value.orderNo && !value.refundNo && <span>{value.referenceId}</span>}
            </Space>
          ) },
          {
            title: "借/贷明细",
            render: (_, value) =>
              value.lines.map((line) => `${line.direction === "DEBIT" ? "借" : "贷"} ${displayLabel(line.accountCode)} ${money(line.amountCents)}`).join("；"),
          },
          { title: "借方合计", render: (_, value) => money(value.debitCents) },
          { title: "贷方合计", render: (_, value) => money(value.creditCents) },
          {
            title: "平衡",
            render: (_, value) =>
              value.isBalanced ? (
                <Tag color="green">已平衡</Tag>
              ) : (
                <Alert type="error" showIcon message="借贷不平衡" />
              ),
          },
          { title: "时间", render: (_, value) => dateTime(value.createdAt) },
          ]}
        />
      </section>}
      <Modal
        open={!!refundTarget && !refundDraft}
        title="填写差异退款确认说明"
        footer={null}
        onCancel={() => setRefundTarget(null)}
        destroyOnHidden
      >
        <Form
          layout="vertical"
          onFinish={(value: { confirmationNote: string }) =>
            refundTarget &&
            setRefundDraft({ exception: refundTarget, note: value.confirmationNote.trim() })
          }
        >
          <Form.Item
            name="confirmationNote"
            label="退款确认说明"
            rules={[{ required: true, min: 2, message: "必须填写退款确认说明" }]}
          >
            <Input.TextArea rows={3} />
          </Form.Item>
          <Button type="primary" htmlType="submit">继续复核</Button>
        </Form>
      </Modal>
      <Modal
        open={!!refundDraft}
        title="二次确认执行差异退款"
        okText="确认执行退款"
        cancelText="返回修改"
        confirmLoading={submitting}
        onOk={() => void executeExceptionRefund()}
        onCancel={() => !submitting && setRefundDraft(null)}
      >
        <Typography.Paragraph>
          将对订单 {refundDraft?.exception.orderNo ?? refundDraft?.exception.orderId} 执行
          {refundDraft ? refundAmountText(refundDraft.exception) : "金额待核查"} 的差异退款。
        </Typography.Paragraph>
        <Typography.Paragraph>确认说明：{refundDraft?.note}</Typography.Paragraph>
      </Modal>
      <Modal
        open={!!pickupRefundTarget}
        title="二次确认执行逾期领取退款"
        okText="确认执行退款"
        cancelText="取消"
        confirmLoading={submitting}
        onOk={() => void executePickupRefund()}
        onCancel={() => !submitting && setPickupRefundTarget(null)}
      >
        确认对订单 {pickupRefundTarget?.orderNo ?? pickupRefundTarget?.orderId} 执行已登记的逾期退款？
        <Typography.Paragraph>退款金额：{pickupRefundTarget ? refundAmountText(pickupRefundTarget) : "金额待核查"}</Typography.Paragraph>
      </Modal>
      <Modal
        open={Boolean(qualityRefundTarget)}
        title={qualityRefundTarget?.mode === "CONFIRM_SETTLED" ? "二次确认品质退款结清" : "二次确认执行品质退款"}
        okText={qualityRefundTarget?.mode === "CONFIRM_SETTLED" ? "确认结清" : "确认执行退款"}
        cancelText="取消"
        confirmLoading={submitting}
        onOk={() => void executeQualityRefund()}
        onCancel={() => !submitting && setQualityRefundTarget(null)}
      >
        {qualityRefundTarget?.mode === "CONFIRM_SETTLED" ? (
          <>
            支付渠道已确认该品质单的所有退款义务成功。此操作只记录财务结清确认，不会再次向支付渠道提交退款。
            <Typography.Paragraph>订单：{qualityRefundTarget.value.orderNo ?? qualityRefundTarget.value.orderId}</Typography.Paragraph>
            <Typography.Paragraph>退款金额：{refundAmountText(qualityRefundTarget.value)}</Typography.Paragraph>
          </>
        ) : (
          <>
            确认对订单 {qualityRefundTarget?.value.orderNo ?? qualityRefundTarget?.value.orderId} 执行已批准的品质退款？
            <Typography.Paragraph>退款金额：{qualityRefundTarget ? refundAmountText(qualityRefundTarget.value) : "金额待核查"}</Typography.Paragraph>
          </>
        )}
      </Modal>
      <Modal
        open={Boolean(cancellationRefundTarget)}
        title="二次确认执行取消退款"
        okText="确认执行退款"
        cancelText="取消"
        confirmLoading={submitting}
        onOk={() => void executeCancellationRefund()}
        onCancel={() => !submitting && setCancellationRefundTarget(null)}
      >
        确认对订单 {cancellationRefundTarget?.orderNo ?? cancellationRefundTarget?.orderId} 执行运营已批准的取消退款？
        <Typography.Paragraph>退款金额：{cancellationRefundTarget ? refundAmountText(cancellationRefundTarget) : "金额待核查"}</Typography.Paragraph>
      </Modal>
      <Modal
        centered
        open={Boolean(financeDetail)}
        title={financeDetail?.title}
        onCancel={() => setFinanceDetail(null)}
        footer={<Button onClick={() => setFinanceDetail(null)}>关闭</Button>}
        width={640}
      >
        <Descriptions bordered size="small" column={1}>
          {financeDetail?.rows.map((row) => <Descriptions.Item key={row.label} label={row.label}>{row.value}</Descriptions.Item>)}
        </Descriptions>
      </Modal>
    </>
  );
}
