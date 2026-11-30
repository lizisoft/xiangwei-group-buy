import { PageTitle, ListFilters, Status, matchesKeyword, mutationErrorText, refreshAfterMutation } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { adminErrorNotice } from "../request-error.tsx";
import { ProductImageField, ProductPicture } from "../ProductImageField.tsx";
import { useEffect, useRef, useState } from "react";
import { Alert, App as AntApp, Form, Input, InputNumber, Modal, Radio, Select, Space, Tag, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { api, type PickupPoint, type RegionDirectoryEntry, type ServiceArea } from "../api.ts";
import type { AdminPage } from "../navigation.ts";
import { isPickupLocationSubmissionBlocked, PickupLocationPicker, type PickupLocationVerificationState } from "../pickup-location-picker.tsx";

const normalizePickupLocationText = (value: string) =>
  value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s\u3000]+/gu, " ")
    .replace(/[，,。.;；:：]+/gu, ",")
    .replace(/^,+|,+$/gu, "")
    .trim()
    .replace(/^,+|,+$/gu, "");
const roundedPickupCoordinate = (value: number) => Number(value.toFixed(6));
const pickupLocationChangeRequiresConfirmation = (
  before: PickupPoint | null,
  values: {
    address?: string;
    latitude?: number;
    longitude?: number;
    status?: PickupPoint["status"];
  },
) => {
  if (!before) return true;
  return (
    (values.address !== undefined &&
      normalizePickupLocationText(values.address) !==
        normalizePickupLocationText(before.address)) ||
    (values.latitude !== undefined &&
      roundedPickupCoordinate(values.latitude) !==
        roundedPickupCoordinate(before.latitude)) ||
    (values.longitude !== undefined &&
      roundedPickupCoordinate(values.longitude) !==
        roundedPickupCoordinate(before.longitude)) ||
    (before.status === "INACTIVE" && values.status === "ACTIVE")
  );
};

export function Areas({
  view,
  areas,
  points,
  reload,
}: {
  view: AdminPage;
  areas: ServiceArea[];
  points: PickupPoint[];
  reload: () => Promise<void>;
}) {
  const [areaQuery,setAreaQuery] = useState("");
  const [areaStatus,setAreaStatus] = useState("ALL");
  const [pointQuery,setPointQuery] = useState("");
  const [pointStatus,setPointStatus] = useState("ALL");
  const { message } = AntApp.useApp();
  const [areaOpen, setAreaOpen] = useState(false);
  const [pointOpen, setPointOpen] = useState(false);
  const [editingPoint, setEditingPoint] = useState<PickupPoint | null>(null);
  const [regions, setRegions] = useState<RegionDirectoryEntry[]>([]);
  const [regionLoadError, setRegionLoadError] = useState<string | null>(null);
  const [locationChangeRequired, setLocationChangeRequired] = useState(true);
  const [locationVerification, setLocationVerification] =
    useState<PickupLocationVerificationState>("UNCONFIRMED");
  const [submitting, setSubmitting] = useState(false);
  const [pointForm] = Form.useForm();
  const [pointImageBusy, setPointImageBusy] = useState(false);
  const pointImageBusyRef = useRef(false);
  const updatePointImageBusy = (busy: boolean) => { pointImageBusyRef.current = busy; setPointImageBusy(busy); };
  const pointLatitude = Form.useWatch("latitude", pointForm);
  const pointLongitude = Form.useWatch("longitude", pointForm);
  const selectedServiceAreaId = Form.useWatch("serviceAreaId", pointForm) as
    | string
    | undefined;
  const selectedServiceArea = areas.find(
    (area) => area.id === selectedServiceAreaId,
  );
  const selectedRegion = regions.find(
    (region) => region.regionCode === selectedServiceArea?.regionCode,
  );
  useEffect(() => {
    void api
      .regions()
      .then((value) => {
        setRegions(value);
        setRegionLoadError(null);
      })
      .catch(() => {
        setRegions([]);
        setRegionLoadError("行政目录暂时不可用，请重试后再配置位置");
      });
  }, []);
  const startCreatePoint = () => {
    setEditingPoint(null);
    setLocationChangeRequired(true);
    setLocationVerification("UNCONFIRMED");
    updatePointImageBusy(false);
    pointForm.resetFields();
    pointForm.setFieldsValue({
      businessHours: "每日 09:00–20:00",
      pickupInstructions: "到店出示领取码",
    });
    setPointOpen(true);
  };
  const editablePointFields = (point: PickupPoint) => ({
    photoUrl: point.photoUrl ?? null,
    serviceAreaId: point.serviceAreaId,
    name: point.name,
    address: point.address,
    businessHours: point.businessHours,
    pickupInstructions: point.pickupInstructions,
    latitude: point.latitude,
    longitude: point.longitude,
    capacityPerDay: point.capacityPerDay,
    status: point.status,
  });
  const startEditPoint = (point: PickupPoint) => {
    setEditingPoint(point);
    updatePointImageBusy(false);
    setLocationChangeRequired(false);
    setLocationVerification("CONFIRMED");
    pointForm.setFieldsValue(editablePointFields(point));
    setPointOpen(true);
  };
  return (
    <>
      <PageTitle
        title={view === "areas" ? "区域管理" : "自提点管理"}
        subtitle={view === "areas" ? "管理服务覆盖范围与区域接单状态" : "管理领取地址、营业时间和点位状态"}
        action={
          <Space>
            {view === "areas"
              ? <Button permission="areas.manage" type="primary" onClick={() => setAreaOpen(true)}>开通服务区域</Button>
              : <Button permission="pickup-points.create" type="primary" onClick={startCreatePoint}>新增自提点</Button>}
          </Space>
        }
      />
      {view === "areas" && <>
      <ListFilters label="区域" query={areaQuery} onQuery={setAreaQuery} status={areaStatus} onStatus={setAreaStatus} statuses={[{value:"ENABLED",label:"接单中"},{value:"DISABLED",label:"已暂停接单"}]} />
      <Table
        rowKey="id"
        dataSource={areas.filter(v=>(areaStatus === "ALL" || (v.orderEnabled ? "ENABLED" : "DISABLED") === areaStatus) && matchesKeyword(areaQuery,v.name,v.regionCode))}
        locale={{ emptyText: "暂无服务区域，请从行政目录开通" }}
        columns={[
          { title: "区域", dataIndex: "name" },
          {
            title: "行政目录",
            render: (_, value) =>
              regions.find((region) => region.regionCode === value.regionCode)?.path ??
              value.name,
          },
          {
            title: "接单",
            render: (_, v) => (
              <Button permission="areas.manage"
                loading={submitting}
                disabled={submitting}
                onClick={() => {
                  const nextEnabled = !v.orderEnabled;
                  Modal.confirm({
                    title: nextEnabled ? "确认恢复接单？" : "确认暂停区域接单？",
                    content: nextEnabled
                      ? "恢复后新团期可以继续使用该区域。"
                      : "暂停只影响后续新团期，进行中的团期和未完成订单不受影响；请确认已知晓影响范围。",
                    okText: nextEnabled ? "确认开启" : "确认暂停",
                    cancelText: "返回",
                    onOk: async () => {
                      if (submitting) return;
                      setSubmitting(true);
                      try {
                        await api.setArea(v.id, nextEnabled);
                        await refreshAfterMutation(
                          reload,
                          message,
                          nextEnabled ? "区域已开启接单" : "区域已暂停接单",
                        );
                      } catch (error) {
                        message.error(adminErrorNotice(error, mutationErrorText(error)));
                      } finally {
                        setSubmitting(false);
                      }
                    },
                  });
                }}
              >
                {v.orderEnabled ? "暂停" : "开启"}
              </Button>
            ),
          },
        ]}
      />
      </>}
      {view !== "areas" && <>
      <ListFilters label="自提点" query={pointQuery} onQuery={setPointQuery} status={pointStatus} onStatus={setPointStatus} statuses={[{value:"ACTIVE",label:"启用"},{value:"INACTIVE",label:"停用"},{value:"ARCHIVED",label:"已删除"}]} />
      <Table
        rowKey="id"
        dataSource={points.filter(v=>(pointStatus === "ALL" || (v.archivedAt ? "ARCHIVED" : v.status) === pointStatus) && matchesKeyword(pointQuery,v.name,v.address,v.contactName,areas.find(area=>area.id===v.serviceAreaId)?.name))}
        locale={{ emptyText: "暂无自提点，请先选择服务区域并新增" }}
        columns={[
          { title: "名称", render: (_, point) => <Space><ProductPicture src={point.photoUrl ?? null} label="自提点照片" /><span>{point.name}</span></Space> },
          { title: "地址", dataIndex: "address" },
          { title: "营业时间", dataIndex: "businessHours", width: 170 },
          {
            title: "负责人",
            width: 150,
            render: (_, v) =>
              v.managerNames !== undefined
                ? v.managerNames.length
                  ? <>{v.managerNames.join("、")}{v.managerConflict ? <Tag color="red">关联冲突</Tag> : null}</>
                  : "未关联负责人"
                : v.contactName || v.contactPhone
                  ? `${v.contactName} ${v.contactPhone}`.trim()
                : "未关联负责人",
          },
          { title: "状态", width: 100, render: (_, v) => v.archivedAt ? <Tag color="default">已删除</Tag> : <Status value={v.status} /> },
          {
            title: "操作",
            width: 168,
            align: "right",
            className: "table-actions",
            render: (_, v) => v.archivedAt ? <Typography.Text type="secondary">历史保留</Typography.Text> : (
              <Space wrap={false}>
                <Button permission="pickup-points.edit" onClick={() => startEditPoint(v)}>编辑</Button>

                <Button permission="pickup-points.delete"
                  danger
                  onClick={() => {
                    Modal.confirm({
                      title: "确认删除自提点？",
                      content: "仅无进行中团期、待履约流程和未完成订单的自提点可以删除；已结束订单历史会保留。删除后关联负责人会解除该点位授权并需要重新登录。",
                      okText: "确认删除",
                      okButtonProps: { danger: true },
                      cancelText: "取消",
                      onOk: async () => {
                        if (submitting) return;
                        setSubmitting(true);
                        try {
                          await api.deletePoint(v.id);
                          await refreshAfterMutation(reload, message, "自提点已删除，关联负责人授权已释放");
                        } catch (error) {
                          message.error(adminErrorNotice(error, mutationErrorText(error)));
                          throw error;
                        } finally {
                          setSubmitting(false);
                        }
                      },
                    });
                  }}
                >
                  删除
                </Button>
              </Space>
            ),
          },
        ]}
      />
      </>}
      <Modal
        open={areaOpen}
        title="开通服务区域"
        footer={null}
        onCancel={() => setAreaOpen(false)}
      >
        {regionLoadError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message="行政目录加载失败"
            description={regionLoadError}
            action={
              <Button
                size="small"
                onClick={() =>
                  void api
                    .regions()
                    .then((value) => {
                      setRegions(value);
                      setRegionLoadError(null);
                    })
                    .catch(() =>
                      setRegionLoadError("行政目录暂时不可用，请重试后再配置区域"),
                    )
                }
              >
                重试
              </Button>
            }
          />
        )}
        <Form
          layout="vertical"
          onFinish={async (v) => {
            if (submitting) return;
            setSubmitting(true);
            try {
              await api.openArea(v.regionCode);
              setAreaOpen(false);
              await refreshAfterMutation(reload, message, "服务区域已开通");
            } catch (e) {
              message.error(adminErrorNotice(e, mutationErrorText(e)));
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <Form.Item
            name="regionCode"
            label="服务区域"
            rules={[{ required: true, message: "请选择行政目录中的服务区域" }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder={regionLoadError ? "行政目录加载失败，请重试" : "从行政目录选择服务区域"}
              loading={!regions.length && !regionLoadError}
              options={regions.map((region) => ({
                value: region.regionCode,
                label: `${region.path}（${region.regionCode}）`,
              }))}
              notFoundContent={regionLoadError ? "行政目录暂时不可用" : "暂无可选区域"}
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting} disabled={submitting}>
            开通
          </Button>
        </Form>
      </Modal>
      <Modal
        centered
        width={800}
        className="pickup-point-modal"
        open={pointOpen}
        title={editingPoint ? "编辑自提点" : "新增自提点"}
        footer={
          <div className="pickup-point-modal__footer">
            <Button onClick={() => setPointOpen(false)}>取消</Button>
            <Button type="primary" htmlType="submit" form="pickup-point-form"
              loading={submitting}
              disabled={submitting || pointImageBusy || isPickupLocationSubmissionBlocked(locationChangeRequired, locationVerification)}>
              保存
            </Button>
          </div>
        }
        destroyOnHidden
        onCancel={() => {
          setPointOpen(false);
          setEditingPoint(null);
          setLocationChangeRequired(true);
          setLocationVerification("UNCONFIRMED");
        }}
      >
        <Typography.Paragraph type="secondary" className="modal-note">
            选择服务区域，搜索地址并确认实际位置。
        </Typography.Paragraph>
        {regionLoadError && (
          <Alert
            type="error"
            showIcon
            message={regionLoadError}
            action={
              <Button
                size="small"
                onClick={() =>
                  void api
                    .regions()
                    .then((value) => {
                      setRegions(value);
                      setRegionLoadError(null);
                    })
                    .catch(() => undefined)
                }
              >
                重试
              </Button>
            }
          />
        )}
        <Form
          id="pickup-point-form"
          form={pointForm}
          layout="vertical"
          onValuesChange={(changedValues, values) => {
            const requiresConfirmation =
              pickupLocationChangeRequiresConfirmation(editingPoint, values);
            setLocationChangeRequired(requiresConfirmation);
            // Address and coordinates are updated by the picker only after it
            // has started a new verification.  Do not let those programmatic
            // form writes race the picker's final CONFIRMED notification.
            // Service-area and reactivation changes have no picker event, so
            // they must explicitly require a fresh verification here.
            const changedLocationScope = ["serviceAreaId", "status"].some(
              (field) => field in changedValues,
            );
            if (requiresConfirmation && changedLocationScope)
              setLocationVerification("UNCONFIRMED");
          }}
          onFinish={(v) => {
            if (pointImageBusyRef.current || submitting) return;
            if (
              isPickupLocationSubmissionBlocked(
                locationChangeRequired,
                locationVerification,
              )
            ) {
              message.error("请先通过地点选择或地图图钉完成位置核验，再保存");
              return;
            }
            const {
              serviceAreaId,
              status,
              name,
              ...details
            } = v;
            const payload = {
              ...details,
              name: (name?.trim() || details.address.trim()).slice(0, 120),
              address: details.address.trim(),
              capacityPerDay: details.capacityPerDay ?? null,
              pickupInstructions:
                details.pickupInstructions?.trim() || "到店出示领取码",
              businessHours: details.businessHours?.trim() || "每日 09:00–20:00",
              ...(editingPoint ? {} : { contactName: "", contactPhone: "" }),
            };
            const savePoint = async (confirmDuplicate = false) => {
              if (submitting) return;
              setSubmitting(true);
              const request = editingPoint
                ? api.updatePoint(
                    editingPoint.id,
                    {
                      ...payload,
                      ...(status ? { status } : {}),
                      ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
                    } as Parameters<typeof api.updatePoint>[1],
                  )
                : api.createPoint(
                    {
                      ...payload,
                      serviceAreaId,
                      ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
                    } as Parameters<typeof api.createPoint>[0],
                  );
              try {
                await request;
                setPointOpen(false);
                setEditingPoint(null);
                pointForm.resetFields();
                await refreshAfterMutation(reload, message, editingPoint ? "自提点已更新" : "自提点已创建");
              } catch (error) {
                const code = (error as { code?: string }).code;
                const candidates = (
                  error as { details?: { candidates?: unknown[] } }
                ).details?.candidates;
                if (
                  !confirmDuplicate &&
                  code === "POSSIBLE_DUPLICATE_PICKUP_LOCATION"
                ) {
                  const candidateSummary = Array.isArray(candidates)
                    ? candidates
                        .slice(0, 3)
                        .map((candidate) => {
                          const value = candidate as {
                            name?: string;
                            address?: string;
                            distanceMeters?: number;
                          };
                          return `${value.name ?? "已有点位"}（${value.address ?? "地址未知"}，约 ${value.distanceMeters ?? "?"} 米）`;
                        })
                        .join("；")
                    : "已有点位";
                  Modal.confirm({
                    title: "发现疑似重复自提点",
                    content: `同一服务区域内已存在：${candidateSummary}。请确认不是同一领取地点后再继续保存。`,
                    okText: "确认不同，仍保存",
                    cancelText: "返回修改",
                    onOk: () => savePoint(true),
                  });
                  return;
                }
                message.error(adminErrorNotice(error, mutationErrorText(error)));
              } finally {
                setSubmitting(false);
              }
            };
            void savePoint();
          }}
        >
          <Form.Item name="photoUrl" label="自提点照片" rules={editingPoint ? [] : [{ required: true, message: "请上传真实自提点照片" }]} extra="上传真实门头或领取位置，帮助用户找准地点">
            <ProductImageField disabled={submitting} purpose="自提点照片" required={!editingPoint} onBusyChange={updatePointImageBusy} value={pointForm.getFieldValue("photoUrl") ?? null} onChange={url => pointForm.setFieldValue("photoUrl", url)} />
          </Form.Item>
          {pointImageBusy && <Typography.Paragraph type="secondary">照片正在上传，请稍候再保存。</Typography.Paragraph>}
          {areas.length > 1 ? (
            <Form.Item
              name="serviceAreaId"
              label="服务区域"
              rules={[{ required: true }]}
            >
              <Select
                options={areas.map((v) => ({ value: v.id, label: v.name }))}
                disabled={!!editingPoint}
              />
            </Form.Item>
          ) : (
            <Form.Item
              name="serviceAreaId"
              label="服务区域"
              rules={[{ required: true, message: "请选择服务区域" }]}
            >
              <Select
                options={areas.map((v) => ({ value: v.id, label: v.name }))}
                disabled={!!editingPoint}
                placeholder="请选择服务区域"
              />
            </Form.Item>
          )}
          <div className="pickup-region-summary" aria-label="行政目录">
            <span>行政归属</span>
            <strong>{selectedServiceArea ? selectedRegion?.path ?? "该服务区域尚未映射到行政目录" : "选择服务区域后显示"}</strong>
            <details>
              <summary>位置核验说明</summary>
              <p>行政目录由服务区域唯一派生，仅核验本次坐标的行政路径相容性，不代表实际配送范围、门牌或可达性已确认。</p>
            </details>
          </div>
          {!selectedServiceArea && (
            <Alert
              type="info"
              showIcon
              message="请先选择服务区域，再输入详细地址或在地图上确认位置。"
            />
          )}
          <Form.Item name="name" label="自提点名称" rules={[{ required: true, min: 2 }]}>
            <Input placeholder="如：朝阳大悦城提货点" />
          </Form.Item>
          <Form.Item
            name="address"
            label="详细地址或地点名称"
            extra="请选择地点或在地图上确认图钉；地址文字不决定行政归属"
            rules={[
              { required: true, min: 5, message: "请填写详细地址，或在地图上点选" },
              {
                validator: async () => {
                  if (pointForm.getFieldValue("latitude") == null || pointForm.getFieldValue("longitude") == null)
                    throw new Error("请选择搜索候选或地图图钉，完成位置核验");
                },
              },
            ]}
          >
            <PickupLocationPicker
              active={pointOpen}
              disabled={!selectedServiceArea || Boolean(regionLoadError)}
              latitude={pointLatitude}
              longitude={pointLongitude}
              searchBias={selectedRegion?.path.replace(/\s*\/\s*/g, "") ?? ""}
              onVerificationStateChange={(state) => {
                if (state === "VERIFYING") setLocationChangeRequired(true);
                setLocationVerification(state);
              }}
              onLocated={(place) => {
                pointForm.setFieldsValue({
                  latitude: place.latitude,
                  longitude: place.longitude,
                  ...(place.replaceAddress && place.address
                    ? { address: place.address }
                    : {}),
                  ...(place.title && !pointForm.getFieldValue("name")
                    ? { name: place.title }
                    : {}),
                });
                void pointForm.validateFields(["address"]).catch(() => undefined);
              }}
            />
          </Form.Item>
          <Typography.Paragraph type="secondary" aria-live="polite">
            地图图钉坐标（只读确认）：
            {pointLatitude != null && pointLongitude != null
              ? `${Number(pointLatitude).toFixed(6)}, ${Number(pointLongitude).toFixed(6)}`
              : "尚未确认"}
            {locationChangeRequired &&
              locationVerification !== "CONFIRMED" &&
              "。位置尚未核验，不能保存。"}
          </Typography.Paragraph>
          <Form.Item name="longitude" hidden rules={[{ required: true }]}>
            <Input type="hidden" />
          </Form.Item>
          <Form.Item name="latitude" hidden rules={[{ required: true }]}>
            <Input type="hidden" />
          </Form.Item>
          <div className="form-grid">
            <Form.Item name="businessHours" label="营业时间">
              <Input placeholder="每日 09:00–20:00" />
            </Form.Item>
            <Form.Item name="pickupInstructions" label="领取提示">
              <Input placeholder="到店出示领取码" />
            </Form.Item>
          </div>
          {editingPoint && (
            <Form.Item name="capacityPerDay" label="日容量（可选）">
              <InputNumber min={1} />
            </Form.Item>
          )}
          {editingPoint && (
            <Form.Item name="status" label="点位状态" rules={[{ required: true }]}>
              <Radio.Group
                options={[
                  { value: "ACTIVE", label: "启用" },
                  { value: "INACTIVE", label: "停用" },
                ]}
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </>
  );
}
