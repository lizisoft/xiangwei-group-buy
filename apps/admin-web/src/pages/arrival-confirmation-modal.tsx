import { mutationErrorText } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { useEffect, useState } from "react";
import { Alert, App as AntApp, Card, Form, Input, InputNumber, Modal, Space } from "antd";
import { api, type CommunityArrivalRequest, type CommunityDelivery } from "../api.ts";

export type ArrivalFormValues = {
  receivedBy: string;
  confirmationNote?: string;
  emergencyReason?: string;
  items: Array<{
    catalogSkuId: string;
    expectedQuantity: number;
    receivedQuantity: number;
    rejectedQuantity: number;
    shortQuantity: number;
    damagedQuantity: number;
    evidenceNote?: string;
  }>;
};

export function buildCommunityArrivalRequest(
  value: ArrivalFormValues,
  emergencyReason?: string,
): CommunityArrivalRequest {
  const items = value.items.map((item) => {
    const abnormal =
      item.rejectedQuantity + item.shortQuantity + item.damagedQuantity;
    if (item.receivedQuantity + abnormal !== item.expectedQuantity)
      throw new Error("数量之和必须等于应到数量（每个商品分别核对实到、拒收、短少和破损）");
    if (abnormal > 0 && !item.evidenceNote?.trim())
      throw new Error("存在短少、破损或拒收时必须填写差异说明");
    return {
      catalogSkuId: item.catalogSkuId,
      receivedQuantity: item.receivedQuantity,
      rejectedQuantity: item.rejectedQuantity,
      shortQuantity: item.shortQuantity,
      damagedQuantity: item.damagedQuantity,
      reason:
        item.rejectedQuantity > 0
          ? "PICKUP_POINT_REJECTED" as const
          : item.shortQuantity > 0
            ? "SHORT_RECEIPT" as const
            : item.damagedQuantity > 0
              ? "TRANSIT_DAMAGE" as const
              : null,
      evidenceNote: abnormal > 0 ? item.evidenceNote?.trim() || null : null,
    };
  });
  const request: CommunityArrivalRequest = {
    receivedBy: value.receivedBy.trim(),
    confirmationNote: value.confirmationNote?.trim() || null,
    items,
  };
  return emergencyReason?.trim()
    ? { ...request, emergencyReason: emergencyReason.trim() }
    : request;
}

export function ArrivalConfirmationModal({
  arrival,
  emergencyProxy,
  onClose,
  onConfirmed,
  onSuccess,
}: {
  arrival: CommunityDelivery | null;
  emergencyProxy: boolean;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
  onSuccess?: () => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<ArrivalFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    form.resetFields();
    if (arrival)
      form.setFieldsValue({
        items: arrival.expectedItems.map((item) => ({
          catalogSkuId: item.catalogSkuId,
          expectedQuantity: item.expectedQuantity,
          receivedQuantity: item.expectedQuantity,
          rejectedQuantity: 0,
          shortQuantity: 0,
          damagedQuantity: 0,
        })),
      });
  }, [arrival, form]);
  const submit = async (value: ArrivalFormValues) => {
    if (!arrival?.dispatchBatchId) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.confirmArrival(
        arrival.dispatchBatchId,
        buildCommunityArrivalRequest(
          value,
          emergencyProxy ? value.emergencyReason : undefined,
        ),
      );
      onClose();
      await onConfirmed();
      onSuccess?.();
    } catch (caught) {
      const detail = mutationErrorText(caught);
      setError(detail);
      void message.error(detail);
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <Modal
      width={760}
      open={!!arrival}
      title={emergencyProxy ? "紧急代办：逐商品确认到货" : "逐商品确认到货"}
      footer={null}
      onCancel={onClose}
      destroyOnHidden
    >
      {emergencyProxy && (
        <Alert
          type="warning"
          showIcon
          message="紧急代办将写入审计记录，请填写原因。"
          style={{ marginBottom: 16 }}
        />
      )}
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          style={{ marginBottom: 16 }}
        />
      )}
      <Form form={form} layout="vertical" onFinish={(value) => void submit(value)}>
        <Form.Item
          name="receivedBy"
          label="现场接收人"
          rules={[{ required: true, min: 2, message: "请填写现场接收人" }]}
        >
          <Input disabled={submitting} />
        </Form.Item>
        {emergencyProxy && (
          <Form.Item
            name="emergencyReason"
            label="紧急代办原因"
            rules={[{ required: true, min: 2, message: "紧急代办必须填写原因" }]}
          >
            <Input disabled={submitting} />
          </Form.Item>
        )}
        <Form.Item name="confirmationNote" label="现场备注">
          <Input disabled={submitting} />
        </Form.Item>
        <Form.List name="items">
          {(fields) =>
            fields.map((field, index) => (
              <Card key={field.key} size="small" style={{ marginBottom: 8 }}>
                <b>
                  {arrival?.expectedItems[index]?.title} · {arrival?.expectedItems[index]?.skuName}
                </b>
                <Form.Item name={[field.name, "catalogSkuId"]} hidden>
                  <Input />
                </Form.Item>
                <Form.Item name={[field.name, "expectedQuantity"]} hidden>
                  <InputNumber />
                </Form.Item>
                <Space wrap>
                  <Form.Item name={[field.name, "receivedQuantity"]} label="实到" rules={[{ required: true }]}>
                    <InputNumber min={0} disabled={submitting} />
                  </Form.Item>
                  <Form.Item name={[field.name, "rejectedQuantity"]} label="拒收" rules={[{ required: true }]}>
                    <InputNumber min={0} disabled={submitting} />
                  </Form.Item>
                  <Form.Item name={[field.name, "shortQuantity"]} label="短少" rules={[{ required: true }]}>
                    <InputNumber min={0} disabled={submitting} />
                  </Form.Item>
                  <Form.Item name={[field.name, "damagedQuantity"]} label="破损" rules={[{ required: true }]}>
                    <InputNumber min={0} disabled={submitting} />
                  </Form.Item>
                  <Form.Item name={[field.name, "evidenceNote"]} label="差异说明">
                    <Input disabled={submitting} />
                  </Form.Item>
                </Space>
              </Card>
            ))
          }
        </Form.List>
        <Button type="primary" htmlType="submit" loading={submitting} disabled={!arrival?.dispatchBatchId}>
          提交到货确认
        </Button>
      </Form>
    </Modal>
  );
}
