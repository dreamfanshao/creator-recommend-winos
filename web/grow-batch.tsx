import {useState,type ReactNode} from 'react';
import {Button,Empty,Form,Popconfirm,Progress,Radio,Segmented,Space,Table,Tag} from 'antd';
import {ClockCircleOutlined,PauseOutlined,PlayCircleOutlined,ReloadOutlined} from '@ant-design/icons';
import {fmt} from './api';

type AccountStatus='starting'|'warming'|'collecting'|'closing'|'queued'|'waiting_batch'|'paused'|'review'|'failed'|'idle';
type Account={
 email:string;name:string;batch:number;status:AccountStatus;hold:'paused'|'review'|'failed'|null;reason:string|null;
 warmed:boolean;endsAt:string|null;collected:number;closeRetry:boolean;
};
export type BatchView={
 id:string;state:'running'|'stopping'|'stopped';startedAt:string;endedAt:string|null;batch:number;totalBatches:number;
 phase:'warm'|'collect';rotationId:string;batchStartedAt:string;batchEndsAt:string;
 concurrency:number;collected:number;usedSlots:number;turns:number;accounts:Account[];
};
export type BatchAction='pause'|'continue'|'retry';
export const batchSize=10;
const statusLabels:Record<AccountStatus,[string,string?]>={
 starting:['正在开窗','processing'],warming:['养号中','gold'],collecting:['采集中','blue'],
 closing:['正在关窗','processing'],queued:['排队中'],waiting_batch:['等待切批'],
 paused:['已暂停','orange'],review:['待人工确认','orange'],failed:['可重试','red'],idle:['未运行'],
};

const count=(value:number)=>value.toLocaleString('zh-CN');
const timeLeft=(end:number,now:number)=>{
 const minutes=Math.max(0,Math.ceil((end-now)/60_000));
 if(!minutes)return '到期';
 return minutes>=60?`${Math.floor(minutes/60)} 小时 ${minutes%60} 分钟`:`${minutes} 分钟`;
};

export function BatchOverview({plan,now,available,openWindows,legacyActive}:{
 plan:BatchView|null;now:number;available:number;openWindows:number;legacyActive:boolean;
}){
 const active=!!plan&&plan.state!=='stopped';
 const from=plan?Date.parse(plan.batchStartedAt):0;
 const until=plan?Date.parse(plan.batchEndsAt):0;
 const elapsed=plan?Math.min(100,Math.max(0,100*(now-from)/(until-from))):0;
 const holds=plan?.accounts.filter(account=>!!account.hold).length??0;
 const currentBlocked=active&&plan.accounts.filter(account=>account.batch===plan.batch).every(account=>!!account.hold);
 return <section className="batch-overview" aria-label="运行概览">
  <div className="batch-overview-main">
   <div className="batch-overview-status">
    <span className={`status-light ${active||legacyActive?'status-light-active':''}`}/>
    {active?(plan.state==='stopping'?'正在停止':currentBlocked?'本批待处理':plan.phase==='warm'?'轮动养号':'轮动采集'):legacyActive?'单次轮动中':'待启动'}
   </div>
   <h2>{active?`第 ${plan.batch} / ${plan.totalBatches} 批`:'24 小时批次'}</h2>
   {active&&<div className="batch-deadline">
    <div><span><ClockCircleOutlined aria-hidden/> {fmt(plan.batchEndsAt)} 切批</span><span>{timeLeft(until,now)}</span></div>
    <Progress percent={elapsed} showInfo={false} strokeColor="#5cdcca" trailColor="rgba(255,255,255,.19)" size={['100%',5]}/>
   </div>}
  </div>
  <dl className="batch-metrics">
   <div><dt>运行窗口</dt><dd>{active?plan.usedSlots:openWindows}{!legacyActive&&<span> / {plan?.concurrency??4}</span>}</dd></div>
   <div><dt>{plan?.state==='stopped'?'上批已采':'本批已采'}</dt><dd>{count(plan?.collected??0)}</dd></div>
   <div><dt>待处理</dt><dd>{holds}</dd></div>
   <div><dt>账号总数</dt><dd>{available}</dd></div>
  </dl>
 </section>;
}

export function BatchQueue({plan,onAction,onSetup,canSetUp}:{
 plan:BatchView|null;onAction:(email:string,action:BatchAction)=>Promise<void>;onSetup:()=>void;canSetUp:boolean;
}){
 const [filter,setFilter]=useState<'current'|'all'|'held'>('current');
 const [pending,setPending]=useState<string[]>([]);
 if(!plan)return <div className="console-panel queue-empty">
  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无批次计划">
   <Button type="primary" icon={<PlayCircleOutlined aria-hidden/>} disabled={!canSetUp} onClick={onSetup}>配置批次</Button>
  </Empty>
 </div>;
 const isRunning=plan.state==='running';
 const list=plan.accounts.filter(account=>filter==='all'||(filter==='current'?account.batch===plan.batch:!!account.hold));
 const act=async (account:Account,action:BatchAction)=>{
  setPending(values=>[...values,account.email]);
  try{await onAction(account.email,action);}
  finally{setPending(values=>values.filter(email=>email!==account.email));}
 };
 return <section className="console-panel">
  <div className="section-heading">
   <h2>账号队列</h2>
   <Segmented aria-label="筛选账号队列" value={filter} onChange={setFilter} options={[
    {label:'当前批次',value:'current'},{label:'全部账号',value:'all'},{label:'待处理',value:'held'},
   ]}/>
  </div>
  <Table<Account> rowKey="email" dataSource={list} pagination={list.length>10?{pageSize:10,showSizeChanger:false}:false}
   scroll={{x:830}} locale={{emptyText:filter==='held'?'暂无待处理账号':'暂无账号'}} columns={[
    {title:'账号',dataIndex:'name',width:164,render:(name:string,account)=><span title={account.email} className="table-primary">{name}</span>},
    {title:'批次',dataIndex:'batch',width:86,render:(batch:number)=>`第 ${batch} 批`},
    {title:'状态',width:252,render:(_,account)=>{
     const [label,color]=statusLabels[account.status];
     return <Space size={6} wrap>
      <Tag color={account.closeRetry?'volcano':color}>{account.closeRetry?'关窗重试中':label}</Tag>
      {account.reason&&<span className="queue-reason">{account.reason}</span>}
     </Space>;
    }},
    {title:'本轮采集',dataIndex:'collected',width:106,align:'right',render:(value:number)=>count(value)},
    {title:'时间',width:162,render:(_,account)=>fmt(account.endsAt)},
    {title:'操作',width:94,render:(_,account)=>{
     if(!isRunning)return '—';
     const loading=pending.includes(account.email);
     if(account.hold==='failed')return <Button type="link" loading={loading} onClick={()=>void act(account,'retry')} icon={<ReloadOutlined aria-hidden/>}>重试</Button>;
     if(account.hold)return <Button type="link" loading={loading} onClick={()=>void act(account,'continue')} icon={<PlayCircleOutlined aria-hidden/>}>继续</Button>;
     return <Popconfirm title={`暂停「${account.name}」？`} onConfirm={()=>act(account,'pause')}>
      <Button type="text" loading={loading} icon={<PauseOutlined aria-hidden/>}>暂停</Button>
     </Popconfirm>;
    }},
   ]}/>
 </section>;
}

export function BatchSetup({emails,renderQueue,onStart}:{
 emails:string[];renderQueue:()=>ReactNode;onStart:(values:{emails:string[];startBatch:number})=>Promise<void>;
}){
 const [form]=Form.useForm<{emails:string[]}>();
 const [submitting,setSubmitting]=useState(false);
 const [preferredBatch,setPreferredBatch]=useState(1);
 const selected=Form.useWatch('emails',form)??emails;
 const groups=Array.from({length:Math.ceil(selected.length/batchSize)},(_,i)=>selected.slice(i*batchSize,(i+1)*batchSize));
 const startBatch=Math.max(1,Math.min(preferredBatch,groups.length));
 return <Form form={form} layout="vertical" initialValues={{emails}} onFinish={async values=>{
  setSubmitting(true);
  try{await onStart({...values,startBatch});}finally{setSubmitting(false);}
 }}>
  <div className="batch-rules">
   <div><strong>{batchSize} 个</strong><span>每批账号</span></div>
   <div><strong>4 个</strong><span>并发窗口</span></div>
   <div><strong>24 小时</strong><span>切换批次</span></div>
  </div>
  {groups.length>0&&<Form.Item label={<span id="batch-start-label">起始批次</span>}>
   <Radio.Group aria-labelledby="batch-start-label" value={startBatch} onChange={e=>setPreferredBatch(e.target.value)}
    optionType="button" buttonStyle="solid" options={groups.map((group,i)=>({value:i+1,label:`第 ${i+1} 批 · ${group.length} 个`}))}/>
  </Form.Item>}
  <Form.Item name="emails" label="窗口与批次顺序" rules={[{required:true,message:'请至少选择一个窗口'}]}>
   {renderQueue()}
  </Form.Item>
  <div className="batch-rule-details">
   <span>单轮养号最多 4 小时</span>
   <span>关注博主 ≥ 1 万粉</span>
   <span>单轮采集最多 2 小时</span>
   <span>连续 5 页无新博主，换下一个</span>
  </div>
  <Button block htmlType="submit" type="primary" size="large" loading={submitting} icon={<PlayCircleOutlined aria-hidden/>} disabled={!groups.length}>{groups.length?`从第 ${startBatch} 批开始轮动`:'启动批次轮动'}</Button>
 </Form>;
}
