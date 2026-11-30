import { PageTitle, Status } from "../admin-page-support.tsx";
import { PermissionButton as Button } from "../access-context.tsx";
import { Card, Empty, Statistic } from "antd";
import dayjs from "dayjs";
import type { api } from "../api.ts";
import type { AdminPage } from "../navigation.ts";

export function Dashboard({summary,onNavigate}:{summary:Awaited<ReturnType<typeof api.dashboard>>|null;onNavigate:(page:AdminPage)=>void}) {
  return <><PageTitle title="运营工作台" subtitle="从团期到领取，查看当前运营与履约进度" />
    <div className="stats-grid">{[{title:"已开通区域",value:summary?.activeAreas},{title:"启用自提点",value:summary?.activePoints},{title:"进行中团期",value:summary?.activeCampaigns},{title:"待处理订单",value:summary?.pendingOrders}].map(item=><Card key={item.title}><Statistic title={item.title} value={item.value??0}/></Card>)}</div>
    <div className="dashboard-grid"><Card title="当前团期" extra={<Button permission="campaigns.view" type="link" onClick={()=>onNavigate("campaigns")}>查看团期</Button>}>
      {!summary?.campaigns.length?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无进行中的团期，配置商品与自提点后即可创建"/>:<div className="dashboard-campaign-list">{summary.campaigns.map(campaign=><div className="dashboard-campaign-row" key={campaign.id}><div><strong>{campaign.title}</strong><span>截单 {dayjs(campaign.cutoffAt).format("MM-DD HH:mm")}</span></div><Status value={campaign.status}/></div>)}</div>}
    </Card><Card title="订单履约概览" extra={<Button permission="orders.view" type="link" onClick={()=>onNavigate("orders")}>查看订单</Button>}><div className="dashboard-order-stages">{summary?.stages.map(stage=><div key={stage.label}><span>{stage.label}</span><strong>{stage.count}</strong></div>)}</div></Card></div></>;
}
