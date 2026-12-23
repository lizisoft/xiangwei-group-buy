import { mutationErrorText } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { getEntryBranding } from "../entry-branding.ts";
import { useState, type ComponentProps } from "react";
import { Alert, App as AntApp, Avatar, Dropdown, Form, Input, Modal, Space, Typography } from "antd";
import { EyeInvisibleOutlined, EyeOutlined, BranchesOutlined, LockOutlined, UserOutlined, DownOutlined } from "@ant-design/icons";
import { api } from "../api.ts";
import { displayLabel } from "../labels.ts";

function AccessiblePasswordInput({
  fieldLabel,
  ...props
}: Omit<ComponentProps<typeof Input>, "type" | "suffix"> & {
  fieldLabel: string;
}) {
  const [visible, setVisible] = useState(false);
  const accessibleField = fieldLabel.replace("密码", "凭据");
  return (
    <Input
      {...props}
      type={visible ? "text" : "password"}
      suffix={
        <button
          type="button"
          className="password-visibility-button"
          aria-label={`${visible ? "隐藏" : "显示"}${accessibleField}内容`}
          aria-pressed={visible}
          disabled={props.disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}
        </button>
      }
    />
  );
}

const entryLocation = typeof window === "undefined" ? undefined : window.location;
const entryBranding = getEntryBranding(entryLocation?.hostname ?? "", entryLocation?.pathname ?? "/");

export function Login({
  done,
  notice,
}: {
  done: () => void;
  notice?: string | null;
}) {
  const { message } = AntApp.useApp();
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [passwordChange, setPasswordChange] = useState<{
    token: string;
    username: string;
  } | null>(null);
  const [loginForm] = Form.useForm();
  const [passwordChangeForm] = Form.useForm();
  const submit = async (value: { username: string; password: string }) => {
    if (loading) return;
    setLoading(true);
    setErrorText(null);
    try {
      const result = await api.login(value.username, value.password);
      if (result.nextAction === "CHANGE_PASSWORD") {
        setPasswordChange({ token: result.passwordChangeToken, username: value.username });
        passwordChangeForm.resetFields();
      } else {
        done();
      }
    } catch (error) {
      setErrorText(mutationErrorText(error));
      loginForm.setFieldValue("password", "");
    } finally {
      setLoading(false);
    }
  };
  const completePasswordChange = async (value: { newPassword: string }) => {
    if (!passwordChange || loading) return;
    setLoading(true);
    setErrorText(null);
    try {
      await api.completePasswordChange(
        passwordChange.token,
        value.newPassword,
        passwordChange.username,
      );
      void message.success("密码已设置，请继续使用");
      done();
    } catch (error) {
      setErrorText(mutationErrorText(error));
    } finally {
      setLoading(false);
    }
  };
  return (
    <main className="login-page">
      <section className="login-story" aria-label={entryBranding.storyTitle}>
        <div className="login-brand">
          <span className="login-brand__mark" aria-hidden="true">
            <BranchesOutlined />
          </span>
          <strong>{entryBranding.loginBrand}</strong>
          <span>{entryBranding.loginSection}</span>
        </div>
        <div className="login-story__copy">
          <span className="login-story__rule" aria-hidden="true" />
          <Typography.Title level={1}>{entryBranding.storyTitle}</Typography.Title>
          <Typography.Paragraph className="login-story__description">
            {entryBranding.description}
          </Typography.Paragraph>
        </div>
      </section>
      <section className="login-panel" aria-label="登录表单">
        <div className="login-card">
          <Typography.Title level={2}>
            {passwordChange ? "请先设置新密码" : entryBranding.loginTitle}
          </Typography.Title>
          <Typography.Paragraph className="login-card__intro">
            {passwordChange
              ? entryBranding.passwordDescription
              : entryBranding.description}
          </Typography.Paragraph>
          {notice ? (
            <Alert
              className="login-notice"
              type="info"
              showIcon
              role="status"
              message={notice}
            />
          ) : null}
          {errorText ? (
            <Alert
              className="login-error"
              type="error"
              showIcon
              role="alert"
              aria-live="polite"
              message={errorText}
            />
          ) : null}
          {passwordChange ? (
            <Form
              className="login-form"
              form={passwordChangeForm}
              layout="vertical"
              onFinish={(value) => void completePasswordChange(value)}
            >
              <Form.Item label="账号">
                <Input prefix={<UserOutlined />} value={passwordChange.username} disabled />
              </Form.Item>
              <Form.Item
                name="newPassword"
                label="新密码"
                rules={[
                  { required: true, message: "请输入新密码" },
                  { min: 8, max: 128, message: "密码长度为 8–128 位" },
                ]}
              >
                <AccessiblePasswordInput
                  fieldLabel="新密码"
                  prefix={<LockOutlined />}
                  autoComplete="new-password"
                  disabled={loading}
                />
              </Form.Item>
              <Form.Item
                name="confirmPassword"
                label="确认新密码"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "请再次输入新密码" },
                  ({ getFieldValue }) => ({
                    validator(_, value) {
                      if (!value || value === getFieldValue("newPassword"))
                        return Promise.resolve();
                      return Promise.reject(new Error("两次输入的密码不一致"));
                    },
                  }),
                ]}
              >
                <AccessiblePasswordInput
                  fieldLabel="确认新密码"
                  prefix={<LockOutlined />}
                  autoComplete="new-password"
                  disabled={loading}
                />
              </Form.Item>
              <Space direction="vertical" className="login-actions">
                <Button type="primary" htmlType="submit" block loading={loading}>
                  {loading ? "保存中…" : "保存新密码"}
                </Button>
                <Button
                  block
                  disabled={loading}
                  onClick={() => {
                    setErrorText(null);
                    setPasswordChange(null);
                  }}
                >
                  退出并返回登录
                </Button>
              </Space>
            </Form>
          ) : (
            <Form
              className="login-form"
              form={loginForm}
              layout="vertical"
              onFinish={(value) => void submit(value)}
            >
              <Form.Item
                name="username"
                label="账号"
                rules={[
                  { required: true, message: "请输入账号" },
                  { min: 3, max: 64, message: "账号长度为 3–64 位" },
                ]}
              >
                <Input
                  prefix={<UserOutlined />}
                  placeholder="请输入账号"
                  autoComplete="username"
                  disabled={loading}
                />
              </Form.Item>
              <Form.Item
                name="password"
                label="密码"
                rules={[
                  { required: true, message: "请输入密码" },
                  { min: 8, max: 128, message: "密码长度为 8–128 位" },
                ]}
              >
                <AccessiblePasswordInput
                  fieldLabel="密码"
                  prefix={<LockOutlined />}
                  placeholder="请输入密码"
                  autoComplete="current-password"
                  disabled={loading}
                />
              </Form.Item>
              <Button
                type="primary"
                htmlType="submit"
                block
                loading={loading}
              >
                {loading ? "登录中…" : "登录"}
              </Button>
              <Button
                type="link"
                className="login-help-link"
                disabled={loading}
                onClick={() => setHelpOpen(true)}
              >
                忘记密码？请联系超级管理员重置
              </Button>
            </Form>
          )}
        </div>
      </section>
      <Modal
        open={helpOpen}
        title="密码重置说明"
        okText="返回登录"
        cancelButtonProps={{ style: { display: "none" } }}
        onOk={() => setHelpOpen(false)}
        onCancel={() => setHelpOpen(false)}
      >
        <Typography.Paragraph>
          当前页面不能自助找回密码，请联系超级管理员重置临时密码后再登录。
        </Typography.Paragraph>
      </Modal>
    </main>
  );
}

export function ChangeOwnPasswordButton() {
  const { message } = AntApp.useApp();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [form] = Form.useForm();
  const close = () => {
    if (submitting) return;
    setOpen(false);
    setErrorText(null);
    form.resetFields();
  };
  const submit = async (value: {
    currentPassword: string;
    newPassword: string;
  }) => {
    if (submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      await api.changeOwnPassword(value.currentPassword, value.newPassword);
      setOpen(false);
      form.resetFields();
      void message.success("密码已修改，其他旧会话已失效");
    } catch (error) {
      setErrorText(mutationErrorText(error));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <>
      <Button type="link" onClick={() => setOpen(true)}>修改我的密码</Button>
      <Modal
        open={open}
        title="修改密码"
        footer={null}
        destroyOnHidden
        maskClosable={!submitting}
        closable={!submitting}
        onCancel={close}
      >
        <Typography.Paragraph type="secondary">
          修改成功后，其他设备和浏览器中的旧会话会立即失效。
        </Typography.Paragraph>
        {errorText ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            message={errorText}
          />
        ) : null}
        <Form
          form={form}
          layout="vertical"
          onFinish={(value) => void submit(value)}
        >
          <Form.Item
            name="currentPassword"
            label="当前密码"
            rules={[
              { required: true, message: "请输入当前密码" },
              { min: 8, max: 128, message: "密码长度为 8–128 位" },
            ]}
          >
            <AccessiblePasswordInput
              fieldLabel="当前密码"
              autoComplete="current-password"
              disabled={submitting}
            />
          </Form.Item>
          <Form.Item
            name="newPassword"
            label="新密码"
            rules={[
              { required: true, message: "请输入新密码" },
              { min: 8, max: 128, message: "密码长度为 8–128 位" },
            ]}
          >
            <AccessiblePasswordInput
              fieldLabel="新密码"
              autoComplete="new-password"
              disabled={submitting}
            />
          </Form.Item>
          <Form.Item
            name="confirmPassword"
            label="确认新密码"
            dependencies={["newPassword"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || value === getFieldValue("newPassword"))
                    return Promise.resolve();
                  return Promise.reject(new Error("两次输入的密码不一致"));
                },
              }),
            ]}
          >
            <AccessiblePasswordInput
              fieldLabel="确认新密码"
              autoComplete="new-password"
              disabled={submitting}
            />
          </Form.Item>
          <Space>
            <Button onClick={close} disabled={submitting}>
              取消
            </Button>
            <Button type="primary" htmlType="submit" loading={submitting}>
              {submitting ? "保存中…" : "保存新密码"}
            </Button>
          </Space>
        </Form>
      </Modal>
    </>
  );
}

export function AccountMenu({
  displayName,
  username,
  role,
  onLogout,
  className,
  placement = "topLeft",
}: {
  displayName?: string | undefined;
  username?: string | null;
  role?: string | undefined;
  onLogout: () => void;
  className?: string;
  placement?: "topLeft" | "topCenter" | "topRight" | "bottomLeft" | "bottomCenter" | "bottomRight";
}) {
  const label = displayName || username || "当前账号";
  return (
    <Dropdown
      trigger={["click"]}
      overlayClassName="account-dropdown"
      placement={placement}
      {...(className ? { className } : {})}
      menu={{
        items: [
          {
            key: "identity",
            label: (
              <div className="account-dropdown__identity" aria-label="当前账号信息">
                <strong>{label}</strong>
                <span>{displayLabel(role)}</span>
              </div>
            ),
            disabled: true,
          },
          { type: "divider" },
          { key: "change-password", label: <ChangeOwnPasswordButton /> },
          { key: "logout", label: "退出登录", danger: true, onClick: onLogout },
        ],
      }}
    >
      <Button type="text" className="account-trigger" aria-label="打开账号菜单">
        <Avatar size={34} icon={<UserOutlined />} />
        <span className="account-trigger__copy">
          <strong>{label}</strong>
          <small>{displayLabel(role)}</small>
        </span>
        <DownOutlined className="account-trigger__chevron" />
      </Button>
    </Dropdown>
  );
}
