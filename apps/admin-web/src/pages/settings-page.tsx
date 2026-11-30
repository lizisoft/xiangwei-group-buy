import { PageTitle, ListFilters, Status, matchesKeyword, mutationErrorText, refreshAfterMutation } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { StaffRoleField } from "../access-management.tsx";
import { adminErrorNotice } from "../request-error.tsx";
import { useEffect, useState } from "react";
import { Alert, App as AntApp, Form, Input, Modal, Select, Space, Tag, Typography } from "antd";
import { AdminTable as Table } from "../admin-table.tsx";
import { api, adminErrorText, type InternalStaff, type PickupPoint } from "../api.ts";
import { displayLabel } from "../labels.ts";

export function Settings({
  staff,
  points,
  reload,
  currentUserId,
}: {
  staff: InternalStaff[];
  points: PickupPoint[];
  reload: () => Promise<void>;
  currentUserId: string | null;
}) {
  const [accessRoles,setAccessRoles] = useState<Awaited<ReturnType<typeof api.accessRoles>>>([]);
  useEffect(()=>{void api.accessRoles().then(setAccessRoles).catch(error=>message.error(adminErrorText(error)));},[]);
  const [query,setQuery] = useState("");
  const [filterStatus,setFilterStatus] = useState("ALL");
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<InternalStaff | null>(null);
  const [sensitive, setSensitive] = useState<{
    staff: InternalStaff;
    kind: "suspend" | "restore" | "reset" | "archive";
  } | null>(null);
  const [credential, setCredential] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const create = async (value: {
    displayName: string;
    username: string;
    phone: string;
    role: InternalStaff["role"];
    accessRoleId?: string;
    pickupPointIds?: string[];
  }) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await api.createStaff({
        ...value,
        pickupPointIds: value.pickupPointIds ?? [],
      });
      setOpen(false);
      setCredential(result.temporaryPassword);
      await refreshAfterMutation(reload, message, "员工已创建，临时密码仅显示一次");
    } catch (error) {
      message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const update = async (value: {
    displayName: string;
    phone?: string;
    role: InternalStaff["role"];
    accessRoleId?: string;
    pickupPointIds?: string[];
    reason?: string;
  }) => {
    if (!editing) return;
    if (submitting) return;
    const currentPointIds = [...editing.pickupPointIds].sort();
    const nextPointIds = [
      ...(value.role === "PICKUP_MANAGER" ? value.pickupPointIds ?? [] : []),
    ].sort();
    const scopeChanged =
      JSON.stringify(currentPointIds) !== JSON.stringify(nextPointIds);
    const patch: {
      displayName?: string;
      phone?: string;
      role?: InternalStaff["role"];
      accessRoleId?: string;
      pickupPointIds?: string[];
      reason?: string;
    } = {};
    if (value.displayName.trim() !== editing.displayName) {
      patch.displayName = value.displayName.trim();
    }
    if (value.phone?.trim() && value.phone.trim() !== editing.phone) {
      patch.phone = value.phone.trim();
    }
    if (value.accessRoleId && value.accessRoleId !== (editing.accessRoleId ?? editing.role)) patch.accessRoleId = value.accessRoleId;
    if (value.role !== editing.role) patch.role = value.role;
    if (scopeChanged) patch.pickupPointIds = nextPointIds;
    if ((patch.role || patch.accessRoleId || patch.pickupPointIds) && !value.reason?.trim()) {
      message.error("角色或授权点位变更必须填写原因");
      return;
    }
    if ((patch.role || patch.accessRoleId || patch.pickupPointIds) && value.reason?.trim()) {
      patch.reason = value.reason.trim();
    }
    if (!Object.keys(patch).length) {
      setEditing(null);
      return;
    }
    setSubmitting(true);
    try {
      await api.updateStaff(editing.userId, patch);
      setEditing(null);
      await refreshAfterMutation(reload, message, "员工权限已更新");
    } catch (error) {
      message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const runSensitive = async (value: { reason: string }) => {
    if (!sensitive) return;
    if (sensitive.staff.userId === currentUserId) {
      message.error("不能停用自己或给自己发放临时密码");
      setSensitive(null);
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    try {
      if (sensitive.kind === "reset") {
        const result = await api.resetStaffCredential(
          sensitive.staff.userId,
          value.reason,
        );
        setCredential(result.temporaryPassword);
        setEditing(null);
      } else if (sensitive.kind === "archive") {
        await api.archiveStaff(sensitive.staff.userId, value.reason);
        if (editing?.userId === sensitive.staff.userId) setEditing(null);
      } else {
        await api.updateStaff(sensitive.staff.userId, {
          status: sensitive.kind === "suspend" ? "SUSPENDED" : "ACTIVE",
          reason: value.reason,
        });
      }
      setSensitive(null);
      await refreshAfterMutation(
        reload,
        message,
        sensitive.kind === "reset"
          ? "临时密码已重置"
          : sensitive.kind === "archive"
            ? "员工已删除，点位已释放"
          : sensitive.kind === "suspend"
            ? "员工已停用"
            : "员工已恢复",
      );
    } catch (error) {
      message.error(adminErrorNotice(error, mutationErrorText(error)));
    } finally {
      setSubmitting(false);
    }
  };
  const pointOptions = points
    .filter((v) => v.status === "ACTIVE")
    .map((v) => ({ value: v.id, label: v.managerNames?.length ? `${v.name}（已关联：${v.managerNames.join("、")}）` : v.name, disabled: Boolean(v.managerNames?.length) }));
  const editingPointOptions = editing
    ? [
        ...pointOptions.map((option) => editing.pickupPointIds.includes(option.value) ? { ...option, disabled: false } : option),
        ...editing.pickupPointIds
          .filter((id) => !pointOptions.some((option) => option.value === id))
          .map((id) => ({ value: id, label: `已失效点位（${id}，请选择移除）` })),
      ]
    : pointOptions;
  return (
    <>
      <PageTitle
        title="员工管理"
        subtitle="管理员工账号、岗位和点位分配"
        action={
          <Button type="primary" onClick={() => setOpen(true)}>
            新增员工
          </Button>
        }
      />
      <ListFilters label="员工" query={query} onQuery={setQuery} status={filterStatus} onStatus={setFilterStatus} statuses={["ACTIVE","SUSPENDED","PASSWORD_SETUP_REQUIRED"].map(value=>({value,label:displayLabel(value)}))} />
      <Table
        rowKey="userId"
        dataSource={staff.filter(v => (filterStatus === "ALL" || v.status === filterStatus) && matchesKeyword(query,...[v.displayName,v.staffNo,v.phone]))}
        columns={[
          {
            title: "员工",
            render: (_, v) => (
              <>
                <b>{v.displayName}</b>
                <div>员工编号：{v.staffNo}</div>
                {v.userId === currentUserId ? <Tag color="blue">当前账号</Tag> : null}
              </>
            ),
          },
          { title: "电话", dataIndex: "phone" },
          { title: "角色", render: (_, v) => accessRoles.find(role => role.id === (v.accessRoleId ?? v.role))?.name ?? displayLabel(v.role) },
          {
            title: "管理自提点",
            render: (_, v) => v.role === "SUPER_ADMIN" ? "全部" : v.role === "PICKUP_MANAGER" ? v.pickupPointIds.length ? `${v.pickupPointIds.length}个` : "未分配自提点" : "不适用",
          },
          { title: "状态", render: (_, v) => <Status value={v.status} /> },
          {
            title: "操作",
            render: (_, value: InternalStaff) => (
              <Space wrap>
                <Button type="link" onClick={() => setEditing(value)}>
                  编辑
                </Button>
                {value.status === "SUSPENDED" ? (
                  <Button
                    type="link"
                    onClick={() => setSensitive({ staff: value, kind: "restore" })}
                  >
                    恢复
                  </Button>
                ) : value.userId !== currentUserId ? (
                  <Button
                    danger
                    type="link"
                    onClick={() => setSensitive({ staff: value, kind: "suspend" })}
                  >
                    停用
                  </Button>
                ) : null}
                {value.status === "SUSPENDED" && value.userId !== currentUserId ? <Button danger type="link" onClick={() => setSensitive({ staff: value, kind: "archive" })}>删除</Button> : null}
              </Space>
            ),
          },
        ]}
      />
      <Modal
        open={open}
        title="新增内部员工"
        footer={null}
        onCancel={() => setOpen(false)}
      >
        <Form layout="vertical" onFinish={(v) => void create(v)}>
          <Form.Item
            name="displayName"
            label="姓名"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="username"
            label="登录账号"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="phone"
            label="手机号"
            rules={[{ required: true, pattern: /^1[3-9]\d{9}$/ }]}
          >
            <Input />
          </Form.Item>
          <StaffRoleField roles={accessRoles} />
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) =>
              getFieldValue("role") === "PICKUP_MANAGER" ? (
                <Form.Item
                  name="pickupPointIds"
                  label="授权自提点"
                  extra="授权后，该负责人的姓名和手机号会作为自提点联系方式，供消费者拨打"
                  rules={[{ required: true }]}
                >
                  <Select
                    mode="multiple"
                    getPopupContainer={(node) => node.parentElement ?? document.body}
                    optionFilterProp="label"
                  options={pointOptions}
                  />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting}>
            创建账号
          </Button>
        </Form>
      </Modal>
      <Modal
        open={Boolean(editing)}
        title="编辑员工权限"
        footer={null}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          message="角色或点位调整需要填写原因，保存后生效。"
        />
        {editing && editing.userId !== currentUserId ? <Button style={{ marginTop: 12, marginBottom: 8 }} onClick={() => setSensitive({ staff: editing, kind: "reset" })}>重置密码</Button> : null}
        <Form
          layout="vertical"
          initialValues={editing ? { ...editing, accessRoleId: editing.accessRoleId ?? editing.role, phone: "" } : {}}
          onFinish={(value) => void update(value)}
        >
          <Form.Item name="displayName" label="姓名" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="phone" label="更新手机号（留空不变）" rules={[{ pattern: /^$|^1[3-9]\d{9}$/ }]}>
            <Input placeholder="输入新的大陆手机号" />
          </Form.Item>
          <StaffRoleField roles={accessRoles} />
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => getFieldValue("role") === "PICKUP_MANAGER" ? (
              <Form.Item
                name="pickupPointIds"
                label="授权自提点"
                  extra="一个点位只能关联一名负责人；停用后关联保留，归档后释放。"
                rules={!editing ? [{ required: true, message: "请选择至少一个启用自提点" }] : []}
              >
                <Select
                  mode="multiple"
                  getPopupContainer={(node) => node.parentElement ?? document.body}
                  optionFilterProp="label"
                  options={editingPointOptions}
                />
              </Form.Item>
            ) : null}
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => {
              const roleChanged = getFieldValue("accessRoleId") !== (editing?.accessRoleId ?? editing?.role);
              const nextPointIds = [...(getFieldValue("pickupPointIds") ?? [])].sort();
              const currentPointIds = [...(editing?.pickupPointIds ?? [])].sort();
              const scopeChanged = JSON.stringify(nextPointIds) !== JSON.stringify(currentPointIds);
              const required = Boolean(editing && (roleChanged || scopeChanged));
              return (
                <Form.Item
                  name="reason"
                  label="变更原因"
                  rules={required ? [{ required: true, min: 2, message: "角色或授权点位变更时必须填写原因" }] : [{ min: 2, message: "变更原因至少填写 2 个字" }]}
                >
                  <Input.TextArea rows={2} placeholder={required ? "本次变更必须填写原因" : "角色或点位变更时必填"} />
                </Form.Item>
              );
            }}
          </Form.Item>
          <Space style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button onClick={() => setEditing(null)}>取消</Button>
            <Button type="primary" htmlType="submit" loading={submitting}>保存</Button>
          </Space>
        </Form>
      </Modal>
      <Modal
        open={Boolean(sensitive)}
        title={sensitive?.kind === "reset" ? "重置密码" : sensitive?.kind === "suspend" ? "确认停用员工" : sensitive?.kind === "archive" ? "删除员工" : "确认恢复员工"}
        footer={null}
        onCancel={() => setSensitive(null)}
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          message="这是敏感操作"
          description={sensitive?.kind === "reset"
            ? `目标：${sensitive.staff.displayName}（${sensitive.staff.phone}）。旧密码和旧会话将立即失效，员工下次登录必须修改密码。请填写原因后确认。`
            : sensitive?.kind === "archive"
              ? `将删除已停用员工“${sensitive.staff.displayName}”，其登录凭据会失效，已关联点位将释放，历史记录保留。`
              : "请填写原因后确认。操作执行时将再次核验当前管理员权限，并立即撤销目标员工的旧会话。"}
        />
        <Form name="staff-sensitive" layout="vertical" onFinish={(value) => void runSensitive(value)}>
          <Form.Item name="reason" label="操作原因" rules={[{ required: true, min: 2 }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
          <Button danger={sensitive?.kind === "suspend" || sensitive?.kind === "archive"} type="primary" htmlType="submit" loading={submitting}>
            确认执行
          </Button>
        </Form>
      </Modal>
      <Modal
        open={Boolean(credential)}
        title="临时密码（仅显示一次）"
        footer={<Button type="primary" onClick={() => setCredential("")}>我已安全交付给员工</Button>}
        closable={false}
        maskClosable={false}
      >
        <Alert type="warning" showIcon message="关闭后无法再次查看，请使用“重置密码”重新生成。" />
        <Typography.Paragraph>
          <Typography.Text copyable code>{credential}</Typography.Text>
        </Typography.Paragraph>
      </Modal>
    </>
  );
}
