import { Products } from "./products-page.tsx";
import { AccessContext, PermissionButton as Button } from "./access-context.tsx";
import { AccessManagement } from "./access-management.tsx";
import type { AccessSnapshot } from "./api.ts";
import { Consumers } from "./consumers-page.tsx";
import { getEntryBranding } from "./entry-branding.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App as AntApp, Breadcrumb, Layout, Menu, Space, Spin } from "antd";
import { AppstoreOutlined, CarOutlined, ReloadOutlined, SafetyCertificateOutlined, UsergroupAddOutlined } from "@ant-design/icons";
import { api, auth, adminErrorText, hasValidAdminSession, requiresLogin, type Campaign, type CatalogSku, type ProductCategory, type CommunityDelivery, type DeliveryPlan, type InternalStaff, type HomepageBanner, type PickupPoint, type ServiceArea } from "./api.ts";
import { getAdminNavigation, getAdminPageModule, getAdminNavigationPath, getDefaultAdminPage, isAllowedAdminPage, resolveAdminPageFromSearch, type AdminPage } from "./navigation.ts";
import { GovernancePage } from "./governance-page.tsx";
import { AuditPage } from "./audit-page.tsx";
import { HomepageBannersPage } from "./homepage-banners-page.tsx";
import { adminLoadErrorText } from "./logistics-ui.ts";
import { PageLoadError } from "./admin-page-support.tsx";
import { AccountMenu, Login } from "./pages/login-page.tsx";
import { Dashboard } from "./pages/dashboard-page.tsx";
import { Campaigns } from "./pages/campaigns-page.tsx";
import { Orders } from "./pages/orders-page.tsx";
import { Logistics } from "./pages/logistics-page.tsx";
import { Areas } from "./pages/areas-page.tsx";
import { PickupRecordsPage, PointWorkbench } from "./pages/point-workbench-page.tsx";
import { Service } from "./pages/service-page.tsx";
import { Finance, refundReferenceFromUrl } from "./pages/finance-page.tsx";
import { Settings } from "./pages/settings-page.tsx";
export { buildCommunityArrivalRequest } from "./pages/arrival-confirmation-modal.tsx";

const { Header, Sider, Content } = Layout;

const entryLocation = typeof window === "undefined" ? undefined : window.location;
const entryBranding = getEntryBranding(entryLocation?.hostname ?? "", entryLocation?.pathname ?? "/");

function navigationGroupIcon(groupKey: string) {
  if (["dashboard", "products", "campaigns", "orders"].includes(groupKey)) return <AppstoreOutlined aria-hidden="true" />;
  if (groupKey === "fulfillment") return <CarOutlined aria-hidden="true" />;
  if (["consumers", "service", "governance"].includes(groupKey)) return <UsergroupAddOutlined aria-hidden="true" />;
  return <SafetyCertificateOutlined aria-hidden="true" />;
}

export function App() {
  useEffect(() => {
    document.title = entryBranding.title;
  }, []);
  // Every login/logout receives a new epoch.  Responses started for a former
  // identity are ignored, so a new account cannot briefly render the former
  // employee's cached point, order, finance, or service facts.
  const identityEpoch = useRef(0);
  // Requests within one identity can still finish out of order. Every reload
  // therefore receives a strictly newer generation; only its own response may
  // commit page data, loading, or an error state.
  const reloadGeneration = useRef(0);
  const storedRoles = auth.roles();
  const [authenticated, setAuthenticated] = useState(() => {
    if (!requiresLogin) return true;
    const token = auth.token();
    const hasIdentity = hasValidAdminSession(
      requiresLogin,
      token,
      storedRoles,
      auth.userId(),
      auth.username(),
    );
    if (token && !hasIdentity) auth.clear();
    return hasIdentity;
  });
  const roles = requiresLogin
    ? storedRoles
    : storedRoles.length
      ? storedRoles
      : ["SUPER_ADMIN"];
  const [access,setAccess] = useState<AccessSnapshot|null>(null);
  const [accessError,setAccessError] = useState("");
  const permissions = access?.permissions ?? (requiresLogin ? [] : undefined);
  const hasAccess = !requiresLogin || access !== null;
  const defaultPage = getDefaultAdminPage(roles, permissions);
  const canAccess = (code:string) => !requiresLogin || Boolean(access?.isSuperAdmin || access?.permissions.includes(code));
  useEffect(()=>{if(!authenticated)return; let active=true; setAccessError(""); void api.access().then(value=>{if(active)setAccess(value);}).catch(error=>{if(active)setAccessError(adminErrorText(error));});return()=>{active=false;};},[authenticated,auth.token()]);
  const [page, setPage] = useState<AdminPage>(
    () => resolveAdminPageFromSearch(window.location.search, roles, undefined, defaultPage) ?? "settings",
  );
  const navigatePage = useCallback((nextPage: AdminPage) => {
    setPage(nextPage);
    const url = new URL(window.location.href);
    url.searchParams.set("page", nextPage);
    url.searchParams.delete("orderId");
    url.searchParams.delete("refundReference");
    url.searchParams.delete("billId");
    window.history.pushState({ adminPage: nextPage }, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [dashboard,setDashboard] = useState<Awaited<ReturnType<typeof api.dashboard>>|null>(null);
  const [areas, setAreas] = useState<ServiceArea[]>([]),
    [points, setPoints] = useState<PickupPoint[]>([]),
    [skus, setSkus] = useState<CatalogSku[]>([]),
    [categories, setCategories] = useState<ProductCategory[]>([]),
    [homepageBanners, setHomepageBanners] = useState<HomepageBanner[]>([]),
    [campaigns, setCampaigns] = useState<Campaign[]>([]),
    [plans, setPlans] = useState<DeliveryPlan[]>([]),
    [batches, setBatches] = useState<
      Array<{ id: string; campaignId: string; status: string }>
    >([]),
    [deliveries, setDeliveries] = useState<CommunityDelivery[]>([]),
    [staff, setStaff] = useState<InternalStaff[]>([]),
    [quality, setQuality] = useState<Awaited<ReturnType<typeof api.quality>>>(
      [],
    ),
    [cancellations, setCancellations] = useState<
      Awaited<ReturnType<typeof api.cancellations>>
    >([]),
    [exceptions, setExceptions] = useState<
      Awaited<ReturnType<typeof api.exceptions>>
    >([]),
    [pickupWindows, setPickupWindows] = useState<
      Awaited<ReturnType<typeof api.pickupWindows>>
    >([]),
    [refunds, setRefunds] = useState<
      Awaited<ReturnType<typeof api.finance>> | null
    >(null),
    [ledger, setLedger] = useState<Awaited<ReturnType<typeof api.ledger>>>(
      { items: [], total: 0, nextCursor: null, pageSize: 25 },
    ),
    [notifications, setNotifications] = useState<
      Awaited<ReturnType<typeof api.manualNotifications>>
    >([]),
    [audits, setAudits] = useState<Awaited<ReturnType<typeof api.audits>>>(
      [],
    );
  const navigation = useMemo(
    () => getAdminNavigation(roles, permissions),
    [roles.join(","), access],
  );
  const currentView: AdminPage = isAllowedAdminPage(roles, page, permissions)
    ? page
    : defaultPage ?? "settings";
  const currentPage = getAdminPageModule(currentView);
  useEffect(() => {
    const restorePage = () => {
      const nextPage = resolveAdminPageFromSearch(window.location.search, roles, permissions, defaultPage);
      if (nextPage) setPage(nextPage);
    };
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, [roles.join(","), permissions?.join(","), defaultPage]);
  useEffect(() => {
    if (!authenticated || !hasAccess) return;
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.get("page") !== currentView) {
      url.searchParams.set("page", currentView);
      changed = true;
    }
    if (currentView !== "orders" && url.searchParams.has("orderId")) {
      url.searchParams.delete("orderId");
      changed = true;
    }
    if (currentView !== "finance-records" && url.searchParams.has("refundReference")) {
      url.searchParams.delete("refundReference");
      changed = true;
    }
    if (url.searchParams.has("billId")) {
      url.searchParams.delete("billId");
      changed = true;
    }
    if (changed) window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [authenticated, hasAccess, currentView]);
  useEffect(() => {
    if (!authenticated) return;
    const frame = window.requestAnimationFrame(() => {
      const menu = document.querySelector<HTMLElement>(".app-sider > .ant-layout-sider-children > .ant-menu");
      const selected = menu?.querySelector<HTMLElement>(".ant-menu-item-selected");
      if (!menu || !selected) return;
      const bounds = menu.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.bottom > bounds.bottom) menu.scrollTop += Math.ceil(item.bottom - bounds.bottom);
      else if (item.top < bounds.top) menu.scrollTop -= Math.ceil(bounds.top - item.top);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [authenticated, currentView]);
  const clearWorkspace = useCallback((nextPage: AdminPage = "settings") => {
    identityEpoch.current += 1;
    reloadGeneration.current += 1;
    setAccess(null);
    setAccessError("");
    setDashboard(null);
    setAreas([]);
    setPoints([]);
    setSkus([]);
    setCategories([]);
    setHomepageBanners([]);
    setCampaigns([]);
    setPlans([]);
    setBatches([]);
    setDeliveries([]);
    setStaff([]);
    setQuality([]);
    setCancellations([]);
    setExceptions([]);
    setPickupWindows([]);
    setRefunds(null);
    setLedger({ items: [], total: 0, nextCursor: null, pageSize: 25 });
    setNotifications([]);
    setAudits([]);
    setLoadError(null);
    setLoginNotice(null);
    setLoading(false);
    setPage(nextPage);
  }, []);
  const establishSession = useCallback(() => {
    const nextRoles = auth.roles();
    const nextDefault = getDefaultAdminPage(nextRoles);
    if (requiresLogin && !nextDefault) {
      auth.clear();
      clearWorkspace();
      setAuthenticated(false);
      return;
    }
    clearWorkspace(nextDefault ?? "settings");
    setAuthenticated(true);
  }, [clearWorkspace]);
  const reload = async (initial = false) => {
    const epoch = identityEpoch.current;
    const generation = ++reloadGeneration.current;
    const isCurrentReload = () =>
      identityEpoch.current === epoch && reloadGeneration.current === generation;
    const commit = <T,>(setter: (value: T) => void) => (value: T) => {
      if (isCurrentReload()) setter(value);
    };
    if (isCurrentReload()) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const work: Array<Promise<unknown>> = [];
      if (currentPage === "dashboard") work.push(api.dashboard().then(commit(setDashboard)));
      if (currentPage === "products")
        work.push(
          api.skus().then(commit(setSkus)),
          api.categories(true).then(commit(setCategories)),
        );
      if (currentPage === "homepage-banners")
        work.push(
          api.homepageBanners().then(commit(setHomepageBanners)),
          api.areas().then(commit(setAreas)),
          api.campaigns().then(commit(setCampaigns)),
          api.categories(true).then(commit(setCategories)),
        );
      if (currentPage === "campaigns")
        work.push(
          api.areas().then(commit(setAreas)),
          api.points().then(commit(setPoints)),
          api.skus().then(commit(setSkus)),
          api.campaigns().then(commit(setCampaigns)),
        );
      if (currentPage === "orders")
        {
          if (canAccess("campaigns.view")) work.push(api.campaigns().then(commit(setCampaigns)));
          else commit(setCampaigns)([]);
          if (canAccess("pickup-points.view")) work.push(api.points().then(commit(setPoints)));
          else commit(setPoints)([]);
        }
      if (currentPage === "logistics")
        work.push(
          api.plans().then(commit(setPlans)),
          api.batches().then(commit(setBatches)),
          api.deliveries().then(commit(setDeliveries)),
          api.campaigns().then(commit(setCampaigns)),
        );
      if (currentPage === "pickup-points")
        work.push(api.areas().then(commit(setAreas)), api.points().then(commit(setPoints)));
      if (currentPage === "point-workbench" && currentView !== "pickup-records")
        work.push(api.deliveries().then(commit(setDeliveries)));
      if (currentPage === "settings")
        work.push(api.staff().then(commit(setStaff)), api.points().then(commit(setPoints)));
      // Paged queues own their requests. Only explicit refreshes invalidate them;
      // initial page mounting performs one request per queue.
      if (!initial && isCurrentReload()) {
        if (currentPage === "service" || currentPage === "finance") {
          setQuality(value => [...value]);
          setCancellations(value => [...value]);
          setExceptions(value => [...value]);
          setPickupWindows(value => [...value]);
        }
        if (currentPage === "governance") setNotifications(value => [...value]);
      }
      if (currentPage === "finance") {
        if (currentView === "finance-ledger") {
          work.push(api.ledger().then(commit(setLedger)));
        } else {
          const reference = currentView === "finance-records" ? refundReferenceFromUrl() : "";
          work.push(api.finance(reference ? { reference } : undefined).then(commit(setRefunds)));
        }
      }
      if (currentPage === "audit") {
        work.push(api.audits().then(commit(setAudits)));
        if (roles.includes("SUPER_ADMIN")) work.push(api.staff().then(commit(setStaff)));
      }
      await Promise.all(work);
    } catch (caught) {
      if (isCurrentReload()) setLoadError(adminLoadErrorText(caught));
      throw caught;
    } finally {
      if (isCurrentReload()) setLoading(false);
    }
  };
  useEffect(() => {
    const expired = () => {
      auth.clear();
      clearWorkspace();
      setLoginNotice("登录状态已失效，请重新登录。");
      setAuthenticated(false);
    };
    window.addEventListener("admin-auth-expired", expired);
    if (!authenticated) return () => window.removeEventListener("admin-auth-expired", expired);
    if (!hasAccess || !defaultPage) {
      return () => window.removeEventListener("admin-auth-expired", expired);
    }
    if (!isAllowedAdminPage(roles, page, permissions)) {
      setPage(defaultPage);
      return () => window.removeEventListener("admin-auth-expired", expired);
    }
    void reload(true).catch(() => undefined);
    return () => window.removeEventListener("admin-auth-expired", expired);
  }, [authenticated, page, roles.join(","), clearWorkspace, access]);
  if (!authenticated)
    return (
      <AntApp>
        <Login done={establishSession} notice={loginNotice} />
      </AntApp>
    );
  if (!hasAccess || !defaultPage) return <AntApp><div className="access-loading-shell">{accessError ? <Alert type="error" showIcon message={accessError} /> : !hasAccess ? <div className="access-loading" role="status" aria-label="正在读取岗位权限"><Spin /></div> : <Alert type="warning" showIcon message="当前角色尚未分配可用功能，请联系管理员" />}<Space style={{marginTop:16}}><Button onClick={()=>{setAccessError("");void api.access().then(setAccess).catch(error=>setAccessError(adminErrorText(error)));}}>重新加载</Button><Button onClick={()=>{void api.logout().then(()=>{clearWorkspace();setAuthenticated(false);}).catch(error=>setAccessError(adminErrorText(error)));}}>退出登录</Button></Space></div></AntApp>;
  const mainPageLoadFailed =
    Boolean(loadError) &&
    ["dashboard", "products", "homepage-banners", "campaigns", "orders", "pickup-points", "settings"].includes(
      currentPage,
    );
  const pageContent = mainPageLoadFailed ? (
    <PageLoadError page={currentPage} reload={reload} />
  ) : currentPage === "dashboard" ? (
      <Dashboard summary={dashboard} onNavigate={setPage} />
    ) : currentPage === "products" ? (
      <Products key={currentView} view={currentView} values={skus} categories={categories} reload={reload} />
    ) : currentPage === "homepage-banners" ? (
      <HomepageBannersPage values={homepageBanners} areas={areas} campaigns={campaigns} categories={categories} reload={reload} />
    ) : currentPage === "campaigns" ? (
      <Campaigns
        values={campaigns}
        {...{ areas, points, skus, reload }}
        onSaved={(saved) =>
          setCampaigns((current) => [
            saved,
            ...current.filter((campaign) => campaign.id !== saved.id),
          ])
        }
      />
    ) : currentPage === "orders" ? (
      <Orders
        campaigns={campaigns}
        points={points}
        onNavigate={setPage}
      />
    ) : currentPage === "logistics" ? (
      <Logistics view={currentView}
        {...{
          plans,
          batches,
          deliveries,
          campaigns,
          roles,
          loading,
          error: loadError,
          reload,
          onNavigate: navigatePage,
        }}
      />
    ) : currentPage === "pickup-points" ? (
      <Areas view={currentView} {...{ areas, points, reload }} />
    ) : currentPage === "point-workbench" ? (
      currentView === "pickup-records" ? (
        <PickupRecordsPage />
      ) : (
        <PointWorkbench view={currentView}
          {...{ deliveries, roles, loading, error: loadError, reload }}
        />
      )
    ) : currentPage === "consumers" ? (
      <Consumers loadPage={api.consumers} loadDetail={api.consumerDetail} loadPhone={api.consumerPhone} />
    ) : currentPage === "service" ? (
      <Service view={currentView}
        {...{
          quality,
          cancellations,
          exceptions,
          pickupWindows,
          roles,
          reload,
          loading,
          error: loadError,
        }}
      />
    ) : currentPage === "governance" ? (
      <GovernancePage
        {...{
          notifications,
          loading,
          error: loadError,
          reload,
          canViewNotifications: currentView === "governance" && canAccess("governance.view"),
          canViewInterests: currentView === "interests" && canAccess("interests.view"),
          canHandleNotifications:
            currentView === "governance" && canAccess("governance.manage"),
          canHandleInterests:
            currentView === "interests" && canAccess("interests.manage"),
        }}
      />
    ) : currentPage === "finance" ? (
      <Finance view={currentView}
        {...{
          refunds,
          ledger,
          quality,
          cancellations,
          exceptions,
          pickupWindows,
          roles,
          reload,
          onQualityRefunded: (result) =>
            setQuality((current) =>
              current.map((value) =>
                value.id === result.id
                  ? {
                      ...value,
                      status: result.status,
                      financeRefundStatus: result.financeRefundStatus,
                      financeRefundStatuses: result.financeRefundStatuses ?? [],
                    }
                  : value,
              ),
            ),
          onCancellationRefunded: (result) =>
            setCancellations((current) =>
              current.map((value) =>
                value.id === result.id || value.orderId === result.orderId
                  ? { ...value, status: result.status }
                  : value,
              ),
            ),
          loading,
          error: loadError,
        }}
      />
    ) : currentPage === "audit" ? (
      <AuditPage audits={audits} staff={staff} loading={loading} error={loadError} reload={reload} />
    ) : currentPage === "roles" || currentPage === "permissions" ? (
      <AccessManagement key={currentView} view={currentPage} />
    ) : (
      <Settings {...{ staff, points, reload }} currentUserId={auth.userId()} />
    );
  const content = (
    <Spin spinning={loading} delay={250}>
      <div className="page-content-frame">{pageContent}</div>
    </Spin>
  );
  const navigationPath = getAdminNavigationPath(roles, currentView, permissions);
  return (
    <AntApp>
      <Layout className="app-shell">
        <Sider
          className="app-sider"
          width={232}
          theme="light"
          breakpoint="md"
          collapsedWidth={0}
          collapsible
        >
          <div className="brand">
            <i className="brand-symbol" aria-hidden="true">乡</i>
            <div><strong>乡味集</strong><span>{entryBranding.loginSection}</span></div>
          </div>
          <Menu
            mode="inline"
            selectedKeys={[currentView]}
            defaultOpenKeys={navigation.map((group) => `section:${group.key}`)}
            onClick={({ key }) => navigatePage(key as AdminPage)}
            items={navigation.map((group) => group.items.length === 1 && !["products", "orders", "fulfillment", "sites", "finance", "access-audit", "point-workbench"].includes(group.key) ? ({
              key: group.items[0]!.key, icon: navigationGroupIcon(group.key), label: group.items[0]!.label,
            }) : ({
              key: `section:${group.key}`,
              icon: navigationGroupIcon(group.key),
              label: group.label,
              children: group.items.map((item) => ({
                key: item.key,
                label: item.label,
              })),
            }))}
          />
          {requiresLogin && (
            <div className="app-sider__account">
              <AccountMenu
                displayName={staff.find((value) => value.userId === auth.userId())?.displayName}
                username={auth.username()}
                role={access?.roleName ?? roles[0]}
                onLogout={() =>
                  void api.logout().finally(() => {
                    auth.clear();
                    clearWorkspace();
                    setAuthenticated(false);
                  })
                }
              />
            </div>
          )}
        </Sider>
        <Layout>
          <Header className="topbar">
            <div className="topbar__context">
              <Breadcrumb
                aria-label="当前位置"
                items={[
                  { title: navigationPath?.groupLabel ?? "运营后台" },
                  { title: navigationPath?.pageLabel ?? "当前页面" },
                ]}
              />
            </div>
            <Space className="topbar__actions" size={12}>
              <Button
                className="topbar__refresh"
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => void reload().catch(() => undefined)}
              >
                刷新
              </Button>
              {requiresLogin && (
                <div className="account-menu--mobile">
                  <AccountMenu
                    displayName={staff.find((value) => value.userId === auth.userId())?.displayName}
                    username={auth.username()}
                    role={access?.roleName ?? roles[0]}
                    onLogout={() =>
                      void api.logout().finally(() => {
                        auth.clear();
                        clearWorkspace();
                        setAuthenticated(false);
                      })
                    }
                  />
                </div>
              )}
            </Space>
          </Header>
          <Content className="content" data-page={currentPage} data-view={currentView}><AccessContext.Provider value={access}>{content}</AccessContext.Provider></Content>
        </Layout>
      </Layout>
    </AntApp>
  );
}
