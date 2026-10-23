import React,{useCallback,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Alert,App as AntApp,Badge,Button,Card,Checkbox,Col,ConfigProvider,Descriptions,Drawer,Form,Input,InputNumber,Layout,Menu,message,Modal,Popconfirm,Radio,Row,Select,Space,Statistic,Switch,Table,Tag,Timeline,Typography} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {api,accountStates,fmt,runStates} from './api';
import {hostFormValues,hostPayload,procurementFormValues,procurementPayload,proxyBulkPayload} from './forms';

const {Header,Content,Sider}=Layout;const {Text,Paragraph}=Typography;
type Any=Record<string,any>;
/**
 * Loads `path` (null = nothing to load, no request). R41: the data always belongs to the CURRENT path — what was loaded
 * for another path is never returned (switching run A → B shows nothing of A), and only the latest request may set
 * data: a response that arrives after a newer request, a path change or unmount is dropped.
 */
function useLoad<T>(path:string|null,deps:unknown[]=[],every=0){
 const [state,setState]=useState<{path:string|null;data:T|null}>({path:null,data:null});const [loading,setLoading]=useState(false);
 const seq=useRef(0),current=useRef(path);current.current=path;
 const load=useCallback(async()=>{
  if(!path)return;
  const mine=++seq.current;setLoading(true);
  try{const d=await api<T>(path);if(mine===seq.current&&current.current===path)setState({path,data:d});}
  catch(e:any){if(mine===seq.current&&current.current===path)feedback.message.error(e.message);}
  finally{if(mine===seq.current)setLoading(false);}
 },[path]);
 useEffect(()=>{
  void load();
  const t=every&&path?setInterval(()=>void load(),every):null;
  return ()=>{if(t)clearInterval(t);seq.current++;};// invalidates every request of the previous path / instance
 },[load,every,...deps]);
 return {data:state.path===path?state.data:null,loading,reload:load};
}
const rows=(v:unknown):Any[]=>Array.isArray(v)?v:[];
/**
 * R58: AntD's static message/Modal render through a hook React 19 does not provide (real: "查询余额" returned 1180 cents,
 * no message appeared). Every notice goes through the <App> context instances instead (set by FeedbackBridge, which is
 * rendered inside <AntApp>); before the bridge mounts the static functions remain the fallback.
 */
type AppApi=ReturnType<typeof AntApp.useApp>;
const feedback:{message:AppApi['message'];modal:AppApi['modal']}={message:message as unknown as AppApi['message'],modal:Modal as unknown as AppApi['modal']};
function FeedbackBridge(){const app=AntApp.useApp();feedback.message=app.message;feedback.modal=app.modal;return null;}
const run=async(fn:()=>Promise<any>,ok='已完成')=>{try{const r=await fn();feedback.message.success(ok);return r;}catch(e:any){feedback.message.error(e.message);}};

function Login({onDone}:{onDone:()=>void}){
 return <Row justify="center" style={{marginTop:120}}><Card title="Creator Recommend WinOS 管理台" style={{width:360}}>
  <Form layout="vertical" onFinish={async v=>{if(await run(()=>api('/login','POST',v),'登录成功'))onDone();}}>
   <Form.Item name="username" label="用户名" initialValue="admin"><Input/></Form.Item>
   <Form.Item name="password" label="密码"><Input.Password/></Form.Item>
   <Button type="primary" htmlType="submit" block>登录</Button></Form></Card></Row>;
}

/** 一键开启全流程: the UI entry of the same Run object the external API creates. */
function OneClick({onCreated}:{onCreated:(id:string)=>void}){
 const [form]=Form.useForm();
 // The summary follows the selected mode (the card header sits outside the form, so it watches the field).
 const mode=Form.useWatch('mode',form)??'explore';
 return <Card title="一键开启全流程" extra={<Text type="secondary">{mode==='explore'
  ?'训练账号（没号自动买）→ Explore / Reels 接口获取博主（不过滤）→ 到人数或时长即停'
  :'没有账号自动买号 → 建环境 → 首登 → 养号 → 获取推荐 → 过滤核验（旧流程）'}</Text>}>
  <Form form={form} layout="vertical" initialValues={{target:20,accountsPerRun:1,skipWarmup:false,mode:'explore',quickInteractions:false,interactions:true,via:'explore'}} onFinish={async v=>{
   // R86: get recommendations needs a stop condition — a count, a time in minutes, or both (first reached wins)
   if(v.mode==='explore'&&!v.target&&!v.minutes){feedback.message.error('请至少填写“获取人数”或“获取时长（分钟）”其中一项');return;}
   const seeds=String(v.seeds??'').split(/\s+/).filter(Boolean);
   const body=v.mode==='explore'
    ?{request:v.request??'',target:v.target||null,...(v.minutes?{minutes:v.minutes}:{}),via:v.via??'explore',seeds,mode:'explore',interactions:!!v.interactions}
    :{request:v.request??'',country:v.country||undefined,target:v.target,accountsPerRun:v.accountsPerRun,seeds,skipWarmup:v.mode==='quick'?false:v.skipWarmup,mode:v.mode,quickInteractions:v.mode==='quick'&&!!v.quickInteractions,reuseSeedsFrom:v.reuseSeedsFrom?.trim()||undefined};
   const r=await run(()=>api('/runs','POST',body),'任务已创建');
   if(r){form.resetFields(['request','seeds']);onCreated(r.id);}
  }}>
   <Form.Item name="request" label="需求描述" rules={[{max:2000}]}><Input.TextArea rows={2} placeholder="例：找 20 个美国做手机和数码测评的个人博主，不要品牌官方号"/></Form.Item>
   <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=><Form.Item name="seeds" label={getFieldValue('mode')==='explore'?'参考博主主页（必填，2–10 个，空格或换行分隔）':'参考主页（可选，2–10 个，空格或换行分隔）'}
    rules={getFieldValue('mode')==='explore'?[{required:true,message:'请填写至少 2 个参考博主主页'}]:[]}><Input.TextArea rows={2} placeholder="https://www.instagram.com/xxx/"/></Form.Item>}</Form.Item>
   <Space wrap>
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=>getFieldValue('mode')!=='explore'&&<Form.Item name="country" label="国家"><Select style={{width:110}} options={['US','GB','CA','AU','DE','FR','JP','KR','SG','BR','MX'].map(c=>({value:c,label:c}))} allowClear/></Form.Item>}</Form.Item>
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=>getFieldValue('mode')==='explore'
     ?<Space wrap>
      <Form.Item name="via" label="获取来源"><Radio.Group optionType="button" options={[{value:'explore',label:'Explore 推荐'},{value:'reels',label:'Reels 推荐'}]}/></Form.Item>
      <Form.Item name="target" label="获取人数（可选）"><InputNumber min={1} max={10000} placeholder="不限"/></Form.Item>
      <Form.Item name="minutes" label="获取时长（分钟，可选）"><InputNumber min={1} max={10080} placeholder="不限"/></Form.Item>
     </Space>
     :<Form.Item name="target" label="目标人数"><InputNumber min={1} max={200}/></Form.Item>}</Form.Item>
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=>getFieldValue('mode')!=='explore'&&<Form.Item name="accountsPerRun" label="并行账号"><InputNumber min={1} max={3}/></Form.Item>}</Form.Item>
    {/* R55: the quick mode keeps its value ('quick', old runs unchanged); its first session trains once, then the run
        continues automatically (read-only) within the daily limits until the target — possibly over several days. */}
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=><Form.Item name="mode" label="模式"
     extra={getFieldValue('mode')==='explore'?`账号：优先用已有同风格训练的账号（先短训约 3 分钟）；没有就用没有其它风格记录的干净已登录账号（首次完整训练约 20 分钟）；有其它风格记录的账号不会拿来用。都没有时，只要采购设置里开启了「缺号自动下单」就直接买 1 个新号，不需要审批或采购批次，只受单价和当日预算上限限制；买不到（商家超时、预算或代理空位不够等）会等待并自动重试，首登失败会换号或再买，每个任务最多 3 单；下单结果不确定时先核对，不重复下单。账号被封会停用，之后的任务自动买新号重新训练；空闲账号不冷却、不后台养号，只等任务。训练后在同一个窗口里通过 Instagram 的 Explore 或 Reels 接口翻页获取推荐里的博主，不过滤、不打分（只去掉重复、本号和种子）；到获取人数或获取时长（从第一次开始获取时计时）即停止，时间线会记录开始时间、已用时间和获取人数。`
      :getFieldValue('mode')==='quick'?`首轮定向会话（约 50 分钟，只训练一次）；之后自动只读续采（核验、补判、全新 Explore 采集），受每日采集会话、主页核验与宿主打开次数等既有额度限制，按额度持续到目标，可能需要多天`:undefined}>
     <Select style={{width:340}} options={[{value:'explore',label:'获取推荐：训练 + 接口获取（推荐）'},{value:'long',label:'长周期养号（7 天，旧流程）'},{value:'quick',label:'快速定向+自动续采（旧流程）'}]}/></Form.Item>}</Form.Item>
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=>getFieldValue('mode')==='explore'
     ?<Form.Item name="interactions" label="训练时允许关注/收藏/点赞（按每日上限：关注≤5、收藏≤4、点赞≤3）" valuePropName="checked"><Switch/></Form.Item>
     :getFieldValue('mode')==='quick'
     ?<Form.Item name="quickInteractions" label="授权互动：仅参考博主关注≤5、点赞≤3、收藏≤4" valuePropName="checked"><Switch/></Form.Item>
     :<Form.Item name="skipWarmup" label="跳过养号（仅测试）" valuePropName="checked"><Switch/></Form.Item>}</Form.Item>
    <Form.Item noStyle shouldUpdate={(a,b)=>a.mode!==b.mode}>{({getFieldValue})=>getFieldValue('mode')!=='explore'&&<Form.Item name="reuseSeedsFrom" label="复用任务的参考主页证据（可选，任务 ID）"><Input style={{width:300}} placeholder="同一组参考主页的已完成任务 ID"/></Form.Item>}</Form.Item>
   </Space>
   <Button type="primary" htmlType="submit" size="large">开启全流程</Button>
  </Form></Card>;
}

/**
 * R46 explicit admin account replacement for a run: choose the run's (never-logged-in) account and a never-logged-in
 * inventory account, see the server's checks and consequences, then confirm. The server re-checks everything.
 */
function ReplaceAccount({runId,accounts,onDone}:{runId:string;accounts:Any[];onDone:()=>void}){
 const [open,setOpen]=useState(false);const [from,setFrom]=useState<string>();const [to,setTo]=useState<string>();const [preview,setPreview]=useState<Any|null>(null);
 // R52: explicit mode — default (never-logged-in source, R46) or pausing a logged-in test account of this run.
 const [mode,setMode]=useState<'never_logged_in'|'pause_logged_in_source'>('never_logged_in');const pause=mode==='pause_logged_in_source';
 // R46 review: the run's account list may already be empty (the rejected account was moved out by prepare); the server
 // offers the sources it has positive evidence for (listed, or a job of this run) and checks them again on apply.
 const sources=useLoad<Any[]>(open?`/runs/${runId}/replace-account/sources`:null,[open]);
 const inventory=useLoad<Any[]>(open?'/accounts':null,[open]);
 const targets=rows(inventory.data).filter(a=>!a.ever_logged_in&&!accounts.some(r=>r.id===a.id)&&a.id!==from);
 const check=async()=>{setPreview(null);if(from&&to)setPreview(await run(()=>api(`/runs/${runId}/replace-account/preview`,'POST',{fromAccountId:from,toAccountId:to,mode}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);setPreview(null);}}>换号重试</Button>
  <Modal open={open} title={pause?'暂停已登录测试号并顺序转移代理（管理员显式模式）':'换号重试（只限从未成功登录的账号）'} onCancel={()=>setOpen(false)} width={760}
   okText="确认换号" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/replace-account`,'POST',{fromAccountId:from,toAccountId:to,mode,confirm:true}),pause?'已暂停源账号并转移代理，等待创建环境后人工登录':'已换号，等待创建环境后人工登录')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Select value={mode} onChange={v=>{setMode(v);setFrom(undefined);setPreview(null);}} style={{width:'100%'}} options={[
     {value:'never_logged_in',label:'默认：源账号从未成功登录（R46）'},
     {value:'pause_logged_in_source',label:'显式：暂停本任务中已登录的测试号，关闭并确认其环境退出后，把同一代理顺序转给未训练库存号'}]}/>
    <Select placeholder="源账号（与本任务有关联证据）" value={from} onChange={v=>{setFrom(v);setPreview(null);}} style={{width:'100%'}}
     options={rows(sources.data).map(a=>{const ok=pause?a.eligiblePause:a.eligible;return {value:a.id,disabled:!ok,label:`${a.username} · ${accountStates[a.status]?.[0]??a.status} · ${a.evidence}${ok?'':pause?(!a.everLoggedIn?' · 从未登录（用默认模式）':!a.hasProxy?' · 无代理':' · 不在任务账号列表'):a.everLoggedIn?' · 已登录过':' · 无代理'}`};})}/>
    <Select placeholder="目标账号（从未成功登录的库存）" value={to} onChange={v=>{setTo(v);setPreview(null);}} style={{width:'100%'}} showSearch optionFilterProp="label"
     options={targets.map(a=>({value:a.id,label:`${a.username} · ${accountStates[a.status]?.[0]??a.status} · ${a.timezone??'—'}${a.topic?` · ${a.topic}`:''}`}))}/>
    <Button disabled={!from||!to} onClick={check}>预检</Button>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会执行"/>:<Alert type="error" showIcon message="不能换号" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'源账号',children:preview.mode==='pause_logged_in_source'?`${preview.source.username}（${preview.source.status} → ${preview.source.newStatus}；${preview.source.everLoggedIn?'已登录':'未登录'}${preview.source.trained?'、已养号':''}${preview.source.sessionSaved?'、有加密会话（保留）':''}；环境 ${preview.source.profile??'—'} 保留）`:`${preview.source.username}（${preview.source.status}，保持该状态）`},
      {label:'目标账号',children:`${preview.target.username}（${preview.target.status}，旧时区 ${preview.target.oldTimezone??'—'}，旧主题 ${preview.target.oldTopic??'未绑定'}）`},
      {label:'代理',children:preview.proxy?`${preview.proxy.label??'—'} · ${preview.proxy.country} · ${preview.proxy.timezone} · ${preview.proxy.locale} · ${preview.proxy.status}${preview.proxy.exitVerified?' · 出口已核验':' · 出口未核验'}`:'—'},
      {label:'新主题',children:preview.newTopic??'—'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

/**
 * R47 page action: proceed straight to a FRESH empty-query Explore collection + strict verification, based on an earlier
 * quick job's validated directed observation (all seeds visited). No seed visits, follows, likes, saves or training.
 */
function FreshExplore({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [from,setFrom]=useState<string>();const [preview,setPreview]=useState<Any|null>(null);
 const sources=useLoad<Any[]>(open?`/runs/${runId}/fresh-explore/sources`:null,[open]);
 const check=async(v:string)=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/fresh-explore/preview`,'POST',{fromJobId:v}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);setPreview(null);setFrom(undefined);}}>基于定向证据直接采集</Button>
  <Modal open={open} title="基于已核验的定向观看，直接进入全新 Explore 采集" onCancel={()=>setOpen(false)} width={760}
   okText="确认直接采集" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/fresh-explore`,'POST',{fromJobId:from,confirm:true}),'已排队：全新 Explore 采集与核验')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Select placeholder="来源快速任务（2 小时内结束）" value={from} onChange={v=>{setFrom(v);void check(v);}} style={{width:'100%'}}
     options={rows(sources.data).map(j=>({value:j.jobId,label:`${j.jobId.slice(0,8)} · ${j.account} · ${j.state}${j.errorCode?`（${j.errorCode}）`:''} · ${fmt(j.finishedAt)}`}))}/>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会排队"/>:<Alert type="error" showIcon message="不能直接采集" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'来源任务',children:preview.source?`${preview.source.jobId.slice(0,8)} · ${preview.source.state}${preview.source.errorCode?`（${preview.source.errorCode}）`:''} · 结束 ${fmt(preview.source.finishedAt)} · 有效至 ${fmt(preview.source.expiresAt)}`:'—'},
      {label:'账号',children:preview.account?`${preview.account.username}（${preview.account.status}）`:'—'},
      {label:'定向证据',children:preview.proof?<>参考主页 {preview.proof.seedsVisited} 位、帖子 {preview.proof.posts}、每位≥{preview.proof.minDwellSeconds} 秒、关注 {preview.proof.follows}
       <ul style={{margin:0,paddingLeft:18}}>{preview.proof.seeds.map((s:Any)=><li key={s.username}>@{s.username}：{s.posts} 帖 / {s.dwellSeconds} 秒 / 关注 {s.follow??'—'}</li>)}</ul></>:'—'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

/**
 * R48 page action: supplementary directed training (keywords ×2 + the /explore/ grid; AI-matched likes/saves within
 * today's caps; no seed pages, no follows), then a fresh empty-query Explore collection and strict verification.
 */
function TrainExplore({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [preview,setPreview]=useState<Any|null>(null);
 const load=async()=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/train-explore/preview`,'POST'),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);void load();}}>补充定向训练后重新采集</Button>
  <Modal open={open} title="补充定向训练，然后全新 Explore 采集" onCancel={()=>setOpen(false)} width={760}
   okText="确认执行" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/train-explore`,'POST',{confirm:true}),'已排队：补充训练后重新采集')){setOpen(false);onDone();}}}>
   {preview&&<Space direction="vertical" style={{width:'100%'}}>
    {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会排队"/>:<Alert type="error" showIcon message="不能执行" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
    <Descriptions size="small" column={1} bordered items={[
     {label:'账号',children:preview.account?`${preview.account.username}（${preview.account.status}）`:'—'},
     {label:'今天剩余',children:preview.today?`${preview.today.day}：点赞 ${preview.today.likesLeft}、收藏 ${preview.today.savesLeft}、关注 0（本操作不关注）`:'—'},
     {label:'训练',children:<>{preview.training.minutes} 分钟 · {preview.training.basis}{preview.training.interactionsAuthorised?'':' · 未授权互动（只浏览）'}<ol style={{margin:0,paddingLeft:18}}>{preview.training.parts.map((x:string)=><li key={x}>{x}</li>)}</ol></>},
     {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
    ]}/>
   </Space>}
  </Modal>
 </>;
}

/**
 * R49 page entry for the existing explicit resume start=collect: re-judge and verify the source quick job's own saved
 * Explore records — no training, no likes/saves, no new grid scroll.
 */
function CollectResume({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [from,setFrom]=useState<string>();const [preview,setPreview]=useState<Any|null>(null);
 const sources=useLoad<Any[]>(open?`/runs/${runId}/fresh-explore/sources`:null,[open]);
 const check=async(v:string)=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/collect-resume/preview`,'POST',{fromJobId:v}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);setPreview(null);setFrom(undefined);}}>从采集断点恢复</Button>
  <Modal open={open} title="复用来源任务已保存的 Explore 记录，从送判/核验恢复" onCancel={()=>setOpen(false)} width={760}
   okText="确认恢复" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/quick-resume`,'POST',{fromJobId:from,start:'collect'}),'已排队：从采集断点恢复')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Select placeholder="来源快速任务（2 小时内结束）" value={from} onChange={v=>{setFrom(v);void check(v);}} style={{width:'100%'}}
     options={rows(sources.data).map(j=>({value:j.jobId,label:`${j.jobId.slice(0,8)} · ${j.account} · ${j.state}${j.errorCode?`（${j.errorCode}）`:''} · ${fmt(j.finishedAt)}`}))}/>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会排队"/>:<Alert type="error" showIcon message="不能恢复" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'来源任务',children:preview.source?`${preview.source.jobId.slice(0,8)} · ${preview.source.state}${preview.source.errorCode?`（${preview.source.errorCode}）`:''} · 结束 ${fmt(preview.source.finishedAt)} · 有效至 ${fmt(preview.source.expiresAt)}`:'—'},
      {label:'账号',children:preview.account?`${preview.account.username}（${preview.account.status}）`:'—'},
      {label:'已保存记录',children:preview.observations?`Explore 原生记录 ${preview.observations.records}，未读网格帖 ${preview.observations.pending}，无记录 ${preview.observations.noRecord}`:'—'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

/** R50: preview, then confirm, the existing re-judgement of this run's quota-skipped Explore candidates (one batch). */
function RejudgeFeed({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [preview,setPreview]=useState<Any|null>(null);
 const check=async()=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/rejudge-feed/preview`,'POST',{}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);void check();}}>补判超额未判断候选</Button>
  <Modal open={open} title="用已保存的封面和文案补判因 AI 判图额度未判断的 Explore 候选" onCancel={()=>setOpen(false)} width={760}
   okText="确认补判" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/rejudge-feed`,'POST',{confirm:true}),'已排队：补判一批')){setOpen(false);onDone();}}}>
   {preview&&<Space direction="vertical" style={{width:'100%'}}>
    {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会排队"/>:<Alert type="error" showIcon message="不能补判" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
    <Descriptions size="small" column={1} bordered items={[
     {label:'账号',children:preview.account?`${preview.account.username}（${preview.account.status}）`:'—'},
     {label:'候选',children:`因额度未判断 ${preview.candidates.quotaSkipped}，本批最多 ${preview.candidates.thisBatch}，之后剩余 ${preview.candidates.remainingAfter}；封面链接已过期 ${preview.candidates.coverLinksExpired}；其它原因未判断（不处理）${preview.candidates.otherUnknown}`},
     {label:'今日主页读取',children:preview.verify?`${preview.verify.profileReadsToday}/${preview.verify.dailyLimit}`:'—'},
     {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
    ]}/>
   </Space>}
  </Modal>
 </>;
}

/** R54: restore this run's manually paused account (its own profile/session and the same proxy). Preview, then confirm. */
function RestorePaused({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [acc,setAcc]=useState<string>();const [preview,setPreview]=useState<Any|null>(null);
 const sources=useLoad<Any[]>(open?`/runs/${runId}/restore-paused/sources`:null,[open]);
 const check=async(v:string)=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/restore-paused/preview`,'POST',{accountId:v}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);setPreview(null);setAcc(undefined);}}>恢复人工暂停账号</Button>
  <Modal open={open} title="恢复本任务人工暂停账号的原环境、原会话与同一代理" onCancel={()=>setOpen(false)} width={800}
   okText="确认恢复" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/restore-paused`,'POST',{accountId:acc,confirm:true}),'已恢复，等待人工重采样')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Select placeholder="本任务人工暂停过的账号" value={acc} onChange={v=>{setAcc(v);void check(v);}} style={{width:'100%'}}
     options={rows(sources.data).map(a=>({value:a.id,disabled:!a.eligible,label:`${a.username} · ${a.status}（${a.statusReason||'—'}）· 暂停于 ${fmt(a.pausedAt)}`}))}/>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会执行"/>:<Alert type="error" showIcon message="不能恢复" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'恢复账号',children:`${preview.account.username}（${preview.account.status} → ${preview.account.restoresTo??'—'}；环境 ${preview.account.profile??'—'} · ${preview.account.timezone??'—'} / ${preview.account.locale??'—'}；主题 ${preview.account.topic??'—'}；原会话${preview.account.sessionSaved?'存在':'缺失'}；暂停于 ${fmt(preview.pausedAt)}）`},
      {label:'同一代理',children:preview.proxy?`${preview.proxy.label??'—'} · ${preview.proxy.country} · ${preview.proxy.timezone} · ${preview.proxy.locale} · ${preview.proxy.status}${preview.proxy.exitVerified?' · 出口已核验':' · 出口未核验'}`:'—'},
      {label:'当前持有者',children:preview.holder?`${preview.holder.username}（${preview.holder.status} / ${preview.holder.statusReason||'—'}；${preview.holder.everLoggedIn?'曾登录':'从未登录'}）`:'无'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

/** R54: explicit delayed re-sample with the original session (no password, no training, no interaction). */
function ExploreResample({runId,onDone}:{runId:string;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [preview,setPreview]=useState<Any|null>(null);
 const check=async()=>{setPreview(null);setPreview(await run(()=>api(`/runs/${runId}/explore-resample/preview`,'POST',{}),'预检完成')??null);};
 return <>
  <Button onClick={()=>{setOpen(true);void check();}}>恢复原会话并重采样 Explore</Button>
  <Modal open={open} title="恢复原会话并重采样 Explore（延时样本，不训练、不互动）" onCancel={()=>setOpen(false)} width={780}
   okText="确认重采样" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/runs/${runId}/explore-resample`,'POST',{confirm:true}),'已排队：延时重采样')){setOpen(false);onDone();}}}>
   {preview&&<Space direction="vertical" style={{width:'100%'}}>
    {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会排队"/>:<Alert type="error" showIcon message="不能重采样" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
    <Descriptions size="small" column={1} bordered items={[
     {label:'账号',children:preview.account?`${preview.account.username}（${preview.account.status}）`:'—'},
     {label:'最后定向训练',children:preview.evidence?`${fmt(preview.evidence.lastDirectedAt)}（距今约 ${preview.evidence.hoursSince} 小时；任务 ${preview.evidence.fromJob.slice(0,8)}；参考主页完整记录 ${preview.evidence.seedsComplete?'有':'无'}）`:'—'},
     {label:'今日',children:preview.today?`采集会话 ${preview.today.collectSessions}，主页读取 ${preview.today.profileReads}/${preview.today.profileReadLimit}，点赞 ${preview.today.likes}，收藏 ${preview.today.saves}，关注 ${preview.today.follows}`:'—'},
     {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
    ]}/>
   </Space>}
  </Modal>
 </>;
}

function RunDetail({id,onClose}:{id:string|null;onClose:()=>void}){
 // R41: no placeholder request without a run (it returned another object shape and crashed the detail).
 const {data,reload}=useLoad<Any>(id?`/runs/${id}`:null,[id],id?8000:0);
 const [verdict,setVerdict]=useState('accepted');
 const results=useLoad<Any[]>(id?`/runs/${id}/results${verdict?`?verdict=${verdict}`:''}`:null,[id,verdict],id?15000:0);
 // R58: AI usage refreshes while the detail is open (same 15 s as the results, slower than the 8 s progress); useLoad
 // clears the interval and drops late answers when the run changes or the drawer closes.
 const usage=useLoad<Any[]>(id?`/runs/${id}/usage`:null,[id],id?15000:0);
 // Only this run's own detail is shown (never the previous run's while the new one loads).
 if(!id||data?.id!==id)return <Drawer open={!!id} onClose={onClose} width="min(1000px, 100vw)"/>;
 const [label,status]=runStates[data.state]??[data.state,'default'];
 // R54b: the header holds only the close button and the title (status on its own line, the message wrapping below it);
 // the operations are a wrapping toolbar at the top of the body, so no button can cover or squeeze the header, and the
 // drawer never gets wider than the viewport (the close button stays on screen on narrow windows).
 return <Drawer open onClose={onClose} width="min(1100px, 100vw)"
  title={<div data-testid="run-title" style={{minWidth:0}}><Badge status={status as any} text={label}/><div><Text style={{whiteSpace:'normal',wordBreak:'break-word',fontWeight:'normal'}}>{data.message}</Text></div></div>}>
  <div data-testid="run-ops" style={{display:'flex',flexWrap:'wrap',gap:8,marginBottom:12,maxWidth:'100%'}}>
   {data.attention?.startsWith('confirm_purchase')&&<Popconfirm title="确认真实购买账号？" onConfirm={async()=>{await run(()=>api(`/runs/${id}/confirm-purchase`,'POST'),'已提交采购');reload();}}><Button type="primary" danger>确认采购</Button></Popconfirm>}
   <Button onClick={async()=>{await run(()=>api(`/runs/${id}/advance`,'POST'),'已推进');reload();}}>立即推进</Button>
   {data.request?.mode==='quick'&&/^自动续采已停止/.test(data.message??'')&&<Popconfirm title="确认已处理停止原因，继续自动续采？（只做只读的核验/补判/Explore 采集，额度与限制不变）" onConfirm={async()=>{await run(()=>api(`/runs/${id}/auto-continue/resume`,'POST',{confirm:true}),'已继续自动续采');reload();}}><Button type="primary">继续自动续采</Button></Popconfirm>}
   {!['completed','partial','failed','cancelled'].includes(data.state)&&<ReplaceAccount runId={id} accounts={data.accounts??[]} onDone={reload}/>}
   {data.request?.mode==='quick'&&!['completed','partial','failed','cancelled'].includes(data.state)&&<FreshExplore runId={id} onDone={reload}/>}
   {data.request?.mode==='quick'&&!['completed','partial','failed','cancelled'].includes(data.state)&&<TrainExplore runId={id} onDone={reload}/>}
   {data.request?.mode==='quick'&&!['completed','partial','failed','cancelled'].includes(data.state)&&<CollectResume runId={id} onDone={reload}/>}
   {!['completed','partial','failed','cancelled'].includes(data.state)&&<RejudgeFeed runId={id} onDone={reload}/>}
   {data.request?.mode==='quick'&&!['completed','partial','failed','cancelled'].includes(data.state)&&<RestorePaused runId={id} onDone={reload}/>}
   {data.request?.mode==='quick'&&!['completed','partial','failed','cancelled'].includes(data.state)&&<ExploreResample runId={id} onDone={reload}/>}
   {!['completed','partial','failed','cancelled'].includes(data.state)&&<Popconfirm title="取消任务？" onConfirm={async()=>{await run(()=>api(`/runs/${id}/cancel`,'POST'),'已取消');reload();}}><Button danger>取消</Button></Popconfirm>}
  </div>
  <Descriptions size="small" column={3} bordered items={[
   {label:'进度',children:`${data.accepted}/${data.target}`},{label:'国家',children:data.request?.country??'—'},{label:'主题',children:data.profile?.themeLabel??'—'},
   {label:'关键词',children:(data.profile?.keywords??[]).join('、')||'—',span:2},{label:'截止',children:fmt(data.deadline_at)},
   {label:'账号',children:<Space wrap>{(data.accounts??[]).map((a:Any)=><Tag key={a.id} color={accountStates[a.status]?.[1]}>{a.username} · {accountStates[a.status]?.[0]}</Tag>)}</Space>,span:3},
   {label:'AI 用量',children:rows(usage.data).map((u:Any)=>`${u.stage}: ${u.calls} 次/${u.tokens} tokens${u.failed?`（失败 ${u.failed}）`:''}`).join('；')||'—',span:3},
  ]}/>
  {/* R54b: side by side on wide screens, stacked on narrow ones; the results table scrolls inside itself. */}
  <Row gutter={[16,16]} style={{marginTop:16}}>
   <Col xs={24} lg={16}>
    <Card size="small" title="候选与结果" extra={<Space><Button size="small" href={`/api/admin/runs/${id}/export.csv`}>导出全部</Button><Select size="small" value={verdict} onChange={setVerdict} style={{width:120}} options={[{value:'accepted',label:'合格'},{value:'rejected',label:'不合格'},{value:'unknown',label:'证据不足'},{value:'',label:'全部'}]}/></Space>}>
     <Table size="small" rowKey="id" dataSource={rows(results.data)} pagination={{pageSize:20}} scroll={{x:'max-content'}} columns={[
      {title:'博主',dataIndex:'username',render:(u:string,r:Any)=><a href={r.profile_url} target="_blank" rel="noreferrer">@{u}</a>},
      // R91: the post the creator was collected from
      {title:'帖子',dataIndex:'post_url',width:70,render:(u:string|null)=>u?<a href={u} target="_blank" rel="noreferrer">打开</a>:<Text type="secondary">—</Text>},
      {title:'来源',dataIndex:'source',width:110,render:(src:string,r:Any)=><>{src}{r.in_scope===false&&<Tag style={{marginLeft:4}}>历史，不计入</Tag>}</>},{title:'国家',dataIndex:'country',width:60},{title:'粉丝',dataIndex:'followers',width:80},
      {title:'阶段',render:(_:any,r:Any)=>r.verdict?<Tag color={r.verdict==='accepted'?'green':r.verdict==='rejected'?'red':'default'}>{r.verdict}</Tag>:<Tag>{r.stage}</Tag>,width:100},
      // Score 0–100 of the post the author came from (60 and above accepted); historical rows without one say so.
      {title:'匹配分',dataIndex:'score',width:110,sorter:(a:Any,b:Any)=>(a.score??-1)-(b.score??-1),defaultSortOrder:'descend',
       render:(sc:number|null,r:Any)=>sc===null||sc===undefined?<Text type="secondary">{r.score_evidence?'未判断':'历史结果无分数'}</Text>
        :<Tag color={sc>=60?'green':'default'}>{sc}</Tag>},
      {title:'理由',dataIndex:'reason',ellipsis:true,render:(t:string,r:Any)=>r.score_evidence?.imageEvidence?<span title={`画面：${r.score_evidence.imageEvidence}${r.score_evidence.captionEvidence?`；文案：${r.score_evidence.captionEvidence}`:''}`}>{t}</span>:t},
      {title:'标注',width:150,render:(_:any,r:Any)=><Space size={4}>
       <Button size="small" onClick={()=>run(()=>api('/feedback','POST',{candidateId:r.id,expected:'correct'}),'已标注')}>对</Button>
       <Button size="small" onClick={()=>run(()=>api('/feedback','POST',{candidateId:r.id,expected:'accepted'}),'已标注')}>应收</Button>
       <Button size="small" onClick={()=>run(()=>api('/feedback','POST',{candidateId:r.id,expected:'rejected'}),'已标注')}>应拒</Button></Space>},
     ]}/>
    </Card>
   </Col>
   <Col xs={24} lg={8}><Card size="small" title="时间线"><Timeline items={(data.events??[]).map((e:Any)=>({color:e.level==='warn'?'orange':e.level==='error'?'red':'blue',children:<><Text type="secondary" style={{fontSize:12}}>{fmt(e.at)}</Text><br/>{e.message}</>}))}/></Card></Col>
  </Row>
 </Drawer>;
}

function Runs(){
 const {data,reload}=useLoad<Any[]>('/runs',[],10000);const [open,setOpen]=useState<string|null>(null);
 const dash=useLoad<Any>('/dashboard',[],15000);
 const count=(rows:Any[]|undefined,key:string,val:string)=>(rows??[]).filter(r=>r[key]===val).reduce((n,r)=>n+r.n,0);
 return <Space direction="vertical" style={{width:'100%'}} size="large">
  <Row gutter={16}>
   <Col span={6}><Card><Statistic title="可用账号" value={count(dash.data?.accounts,'status','ready')}/></Card></Col>
   <Col span={6}><Card><Statistic title="养号中" value={count(dash.data?.accounts,'status','warming')}/></Card></Col>
   <Col span={6}><Card><Statistic title="空闲代理" value={count(dash.data?.proxies,'status','available')}/></Card></Col>
   <Col span={6}><Card><Statistic title="进行中任务" value={(dash.data?.runs??[]).filter((r:Any)=>!['completed','partial','failed','cancelled'].includes(r.state)).reduce((n:number,r:Any)=>n+r.n,0)}/></Card></Col>
  </Row>
  <OneClick onCreated={id=>{reload();setOpen(id);}}/>
  <Card title="推荐任务"><Table size="small" rowKey="id" dataSource={data??[]} onRow={r=>({onClick:()=>setOpen(r.id),style:{cursor:'pointer'}})} columns={[
   {title:'创建',dataIndex:'created_at',render:fmt,width:170},{title:'来源',dataIndex:'source',width:60},
   {title:'状态',dataIndex:'state',width:110,render:(s:string)=>{const [l,st]=runStates[s]??[s,'default'];return <Badge status={st as any} text={l}/>;}},
   {title:'进度',render:(_:any,r:Any)=>`${r.accepted}/${r.target}`,width:80},{title:'说明',dataIndex:'message',ellipsis:true}]}/></Card>
  <RunDetail id={open} onClose={()=>{setOpen(null);reload();}}/>
 </Space>;
}

/** R59: explicit exit recheck (measured from the host through the proxy) of an account stopped by a failed probe. */
function EgressRecheck({account,onDone}:{account:Any;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [preview,setPreview]=useState<Any|null>(null);
 const check=async()=>{setPreview(null);setPreview(await run(()=>api(`/accounts/${account.id}/egress-recheck/preview`,'POST',{}),'预检完成')??null);};
 return <>
  <Button size="small" onClick={()=>{setOpen(true);void check();}}>重检出口</Button>
  <Modal open={open} title="重检出口（只在实测通过时恢复原账号到原任务）" onCancel={()=>setOpen(false)} width={720}
   okText="实测并恢复" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/accounts/${account.id}/egress-recheck/confirm`,'POST',{confirm:true}),'出口已重新核验，账号已恢复')){setOpen(false);onDone();}}}>
   {preview&&<Space direction="vertical" style={{width:'100%'}}>
    {preview.ok?<Alert type="info" showIcon message="预检通过：确认后才会实测出口"/>:<Alert type="error" showIcon message="不能重检" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
    <Descriptions size="small" column={1} bordered items={[
     {label:'账号',children:`${preview.account.username}（${preview.account.status} / ${preview.account.statusReason||'—'} → ${preview.account.restoresTo}）`},
     {label:'代理',children:preview.proxy?`${preview.proxy.label||preview.proxy.exitIp||String(preview.proxy.id).slice(0,8)} · ${preview.proxy.country} · ${preview.proxy.timezone} · ${preview.proxy.status}`:'—'},
     {label:'原任务',children:preview.run?`${String(preview.run.id).slice(0,8)}（${preview.run.state}${preview.run.listed?'':'，将放回'}）`:'—'},
     {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
    ]}/>
   </Space>}
  </Modal>
 </>;
}

function Accounts(){
 const {data,reload}=useLoad<Any[]>('/accounts',[],15000);const [importing,setImporting]=useState(false);const [days,setDays]=useState<Any|null>(null);
 const act=(id:string,a:string,ok:string)=>run(()=>api(`/accounts/${id}/${a}`,'POST'),ok).then(reload);
 return <Card title="Instagram 账号" extra={<Button onClick={()=>setImporting(true)}>手动导入</Button>}>
  <Table size="small" rowKey="id" dataSource={data??[]} columns={[
   // R77 (user decision 2026-10-22): style + only "in a task (unavailable)" / "available"; nothing else is shown.
   {title:'账号',dataIndex:'username'},
   {title:'风格',render:(_:any,r:Any)=>r.style?<Space size={4}><Text>{r.style.label}</Text>{r.style.source==='run'&&<Text type="secondary" style={{fontSize:12}}>（{r.style.runMode}任务种子，未训练）</Text>}{r.style.source==='manual'&&<Text type="secondary" style={{fontSize:12}}>（人工记录，未训练）</Text>}</Space>:<Text type="secondary">无风格（可用于任何风格）</Text>},
   {title:'状态',render:(_:any,r:Any)=>r.available?<Tag color="green">可用</Tag>:<Tag color="processing">任务中（不可用）{r.task?.runId?` · ${String(r.task.runId).slice(0,8)}`:''}</Tag>},
   {title:'代理',render:(_:any,r:Any)=>r.proxy_ref?`${r.proxy_label||r.proxy_exit_ip||`代理 ${String(r.proxy_ref).slice(0,8)}`}`:'—'},
   {title:'操作',render:(_:any,r:Any)=><Space wrap size={4}>
    <Button size="small" onClick={async()=>setDays(await api(`/accounts/${r.id}/activity`))}>日志</Button>
    {r.status==='new'&&<Button size="small" onClick={()=>act(r.id,'provision','已排队建环境')}>建环境</Button>}
    {['provisioned','warming','ready'].includes(r.status)&&<Button size="small" onClick={()=>act(r.id,'login','已排队登录')}>登录</Button>}
    {r.status==='logging_in'&&!r.ever_logged_in&&<Popconfirm title="仅当从未提交过密码/验证码、无待续 2FA、无进行中任务、今天未受限时恢复为“待首登”；不会提交密码" onConfirm={()=>act(r.id,'recover_first_login','已恢复为待首登')}><Button size="small">恢复待首登</Button></Popconfirm>}
    {r.status==='cooling'&&<Button size="small" onClick={()=>act(r.id,'clear_cooldown','已解除冷却')}>解除冷却</Button>}
    {r.status==='ip_network_review'&&<Button size="small" onClick={()=>act(r.id,'release_review','已结束排查')}>排查完成</Button>}
    {r.status==='proxy_lost'&&r.status_reason!=='egress_unverified'&&<Popconfirm title="确认代理出口已恢复？" onConfirm={()=>act(r.id,'restore_proxy','已恢复')}><Button size="small">恢复</Button></Popconfirm>}
    {r.status==='proxy_lost'&&r.status_reason==='egress_unverified'&&<EgressRecheck account={r} onDone={reload}/>}
    {/* R56: close this account's BitBrowser window (needed before an explicit proxy reuse; refused while a job uses it). */}
    {r.has_profile&&<Popconfirm title="关闭该账号的比特浏览器窗口？（有任务正在使用时会被拒绝；不会删除环境）" onConfirm={()=>act(r.id,'close_profile','已发送关闭')}><Button size="small">关闭窗口</Button></Popconfirm>}
    {r.status!=='retired'&&<Popconfirm title="停用后不可恢复；有进行中的任务时不能停用；其代理只能在「代理」页经显式复用操作再使用" onConfirm={()=>act(r.id,'retire','已停用')}><Button size="small" danger>停用</Button></Popconfirm>}
   </Space>}]}/>
  <Modal open={importing} title="手动导入账号" footer={null} onCancel={()=>setImporting(false)} destroyOnHidden>
   <Alert type="info" showIcon style={{marginBottom:12}} message="每行 用户名:密码:2FA密钥。不接受 sessionid / Cookie（旧网页架构遗留的会话不导入）。"/>
   <Form layout="vertical" onFinish={async v=>{const r=await run(()=>api('/accounts/import','POST',{lines:v.lines,...(v.registrationCountry?{registrationCountry:v.registrationCountry}:{})}),'已导入');if(r){feedback.message.info(`新增 ${r.added}，跳过 ${r.skipped}`);setImporting(false);reload();}}}>
    <Form.Item name="lines" rules={[{required:true}]}><Input.TextArea rows={6}/></Form.Item>
    <Form.Item name="registrationCountry" label="注册国家（商家确认，可空）"><Input placeholder="US"/></Form.Item>
    <Button type="primary" htmlType="submit">导入</Button></Form></Modal>
  <Modal open={!!days} title="账号活动（只读）" footer={null} onCancel={()=>setDays(null)} width={1000}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Text strong>最近任务（当前阶段为固定代码）</Text>
    <Table size="small" rowKey="id" dataSource={days?.jobs??[]} pagination={false} columns={[
     {title:'任务',dataIndex:'kind'},{title:'状态',dataIndex:'state'},{title:'阶段',render:(_:any,j:Any)=>j.stage?`${j.stage}（${fmt(j.stage_at)}）`:'—'},
     {title:'所属推荐任务',dataIndex:'run_id',render:(v:string)=>v?v.slice(0,8):'—（无唯一归属）'},{title:'开始',dataIndex:'started_at',render:fmt},{title:'结束',dataIndex:'finished_at',render:fmt},
     {title:'结果',render:(_:any,j:Any)=>j.error_code?`${j.error_code}${j.message?`：${j.message}`:''}`:'—'}]}/>
    <Text strong>本账号的任务时间线事件</Text>
    <Table size="small" rowKey={(e:Any)=>`${e.at}-${e.message}`} dataSource={days?.events??[]} pagination={false} columns={[
     {title:'时间',dataIndex:'at',render:fmt},{title:'阶段',dataIndex:'stage'},{title:'内容',dataIndex:'message'}]}/>
    <Text strong>近 30 天计数</Text>
    <Table size="small" rowKey="day" dataSource={days?.days??[]} pagination={false} columns={['day','sessions','warmup_sessions','collect_sessions','likes','follows','profile_reads','logins','restriction'].map(k=>({title:k,dataIndex:k}))}/>
   </Space></Modal>
 </Card>;
}

/** R56: explicit, audited re-qualification of ONE proxy (all its old accounts retired, idle, windows closed). */
function ProxyReuse({proxy,onDone}:{proxy:Any;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [share,setShare]=useState(1);const [preview,setPreview]=useState<Any|null>(null);
 const check=async(n:number)=>{setPreview(null);setPreview(await run(()=>api(`/proxies/${proxy.id}/reuse/preview`,'POST',{shareLimit:n}),'预检完成')??null);};
 return <>
  <Button size="small" onClick={()=>{setOpen(true);void check(share);}}>复用</Button>
  <Modal open={open} title={`复用代理 ${proxy.label||proxy.id.slice(0,8)}（管理员显式操作）`} onCancel={()=>setOpen(false)} width={760}
   okText="确认复用" okButtonProps={{danger:true,disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/proxies/${proxy.id}/reuse`,'POST',{shareLimit:share,confirm:true}),'已复用')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Space><Text>最多服务账号数</Text><InputNumber min={1} max={5} value={share} onChange={v=>{const n=Number(v??1);setShare(n);void check(n);}}/><Text type="secondary">（大于 1 时共用此出口的账号会话严格串行）</Text></Space>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过：确认时还会向比特浏览器核对旧窗口与使用该代理的环境"/>:<Alert type="error" showIcon message="不能复用" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'代理',children:`${preview.proxy.country} · ${preview.proxy.timezone} · ${preview.proxy.locale} · ${preview.proxy.status}${preview.proxy.burned?'（已烧毁）':''}`},
      {label:'曾用账号',children:preview.users.length?preview.users.map((u:Any)=>`${u.username}（${u.status}）`).join('、'):'数据库中没有记录（确认时由比特浏览器配置核对）'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

/** R60: explicit capacity (1–5) and parallel-session policy of ONE proxy still in use (nothing retired or closed). */
function ProxySharing({proxy,onDone}:{proxy:Any;onDone:()=>void}){
 const [open,setOpen]=useState(false);const [share,setShare]=useState<number>(proxy.share_limit??1);const [parallel,setParallel]=useState<boolean>(!!proxy.parallel_sessions);const [preview,setPreview]=useState<Any|null>(null);
 const check=async(n:number,p:boolean)=>{setPreview(null);setPreview(await run(()=>api(`/proxies/${proxy.id}/sharing/preview`,'POST',{shareLimit:n,parallel:p&&n>1}),'预检完成')??null);};
 return <>
  <Button size="small" onClick={()=>{setOpen(true);void check(share,parallel);}}>容量/并行</Button>
  <Modal open={open} title={`代理容量与会话策略 ${proxy.label||proxy.id.slice(0,8)}`} onCancel={()=>setOpen(false)} width={760}
   okText="确认配置" okButtonProps={{disabled:!preview?.ok}}
   onOk={async()=>{if(await run(()=>api(`/proxies/${proxy.id}/sharing`,'POST',{shareLimit:share,parallel:parallel&&share>1,confirm:true}),'已配置')){setOpen(false);onDone();}}}>
   <Space direction="vertical" style={{width:'100%'}}>
    <Space><Text>最多服务账号数</Text><InputNumber min={1} max={5} value={share} onChange={v=>{const n=Number(v??1);setShare(n);void check(n,parallel);}}/>
     <Checkbox checked={parallel} disabled={share<2} onChange={e=>{setParallel(e.target.checked);void check(share,e.target.checked);}}>允许不同账号并行会话</Checkbox></Space>
    {preview&&<>
     {preview.ok?<Alert type="info" showIcon message="预检通过"/>:<Alert type="error" showIcon message="不能配置" description={<ul>{preview.failures.map((f:string)=><li key={f}>{f}</li>)}</ul>}/>}
     <Descriptions size="small" column={1} bordered items={[
      {label:'当前',children:`${preview.proxy.country} · ${preview.proxy.status} · 出口 ${preview.proxy.exitIp??'—'} · 容量 ${preview.proxy.shareLimit} · ${preview.proxy.parallel?'并行':'串行'}`},
      {label:'现有账号',children:preview.accounts.length?preview.accounts.map((u:Any)=>`${u.username}（${u.status}）`).join('、'):'无'},
      {label:'宿主容量',children:preview.hosts.map((h:Any)=>`${h.name}：同时打开 ${h.maxOpen}，并发 ${h.maxConcurrent}，每日打开 ${h.dailyOpenLimit}`).join('；')||'—'},
      {label:'后果',children:<ul style={{margin:0,paddingLeft:18}}>{preview.consequences.map((c:string)=><li key={c}>{c}</li>)}</ul>},
     ]}/>
    </>}
   </Space>
  </Modal>
 </>;
}

function Proxies(){
 const {data,reload}=useLoad<Any[]>('/proxies');const [open,setOpen]=useState(false);
 return <Card title="住宅代理（一号一 IP，不轮换）" extra={<Button onClick={()=>setOpen(true)}>批量添加</Button>}>
  <Table size="small" rowKey="id" dataSource={data??[]} columns={[{title:'标签',dataIndex:'label'},{title:'协议',dataIndex:'protocol'},{title:'国家',dataIndex:'country'},{title:'时区',dataIndex:'timezone'},{title:'语言',dataIndex:'locale'},
   {title:'出口 IP',dataIndex:'exit_ip'},{title:'状态',render:(_:any,r:Any)=><Space direction="vertical" size={0}><Tag color={r.status==='available'?'green':r.status==='bound'?'blue':'red'}>{r.status}</Tag><Text type="secondary" style={{fontSize:12}}>{r.status_message}</Text></Space>},
   {title:'绑定账号',dataIndex:'username',render:(u:string)=>u?u.slice(0,3)+'***':'—'},{title:'使用/上限',render:(_:any,r:Any)=><Space size={4}>{`${r.accounts_bound??0}/${r.share_limit??1}`}{r.parallel_sessions&&<Tag color="purple">并行</Tag>}</Space>},{title:'到期',dataIndex:'expires_at',render:fmt},
   {title:'',render:(_:any,r:Any)=><Space size={4}>{r.status==='available'&&<Popconfirm title="停用该代理？" onConfirm={()=>run(()=>api(`/proxies/${r.id}`,'PUT',{status:'retired'})).then(reload)}><Button size="small" danger>停用</Button></Popconfirm>}
    {(r.status==='retired'||r.burned)&&<ProxyReuse proxy={r} onDone={reload}/>}
    {!r.burned&&['available','bound'].includes(r.status)&&<ProxySharing proxy={r} onDone={reload}/>}</Space>}]}/>
  <Modal open={open} title="批量添加代理" footer={null} onCancel={()=>setOpen(false)} destroyOnHidden>
   <Form layout="vertical" initialValues={{country:'US',timezone:'America/New_York',locale:'en-US',protocol:'http'}} onFinish={async v=>{const r=await run(()=>api('/proxies/bulk','POST',proxyBulkPayload(v)),'已处理');if(r){feedback.modal.info({title:'结果',content:r.map((x:Any)=>`第 ${x.line} 行：${x.ok?'成功':x.message}`).join('\n')});setOpen(false);reload();}}}>
    <Form.Item name="lines" label="每行 scheme://用户:密码@主机:端口，或 主机:端口:用户:密码" rules={[{required:true}]}><Input.TextArea rows={5}/></Form.Item>
    <Form.Item name="protocol" label="无前缀行的协议（按代理商订单填写，不按端口猜测）"><Select style={{width:160}} options={[{value:'http',label:'HTTP'},{value:'https',label:'HTTPS'},{value:'socks5',label:'SOCKS5'}]}/></Form.Item>
    <Space><Form.Item name="country" label="国家"><Input style={{width:80}}/></Form.Item><Form.Item name="timezone" label="时区（与代理所在地一致）"><Input/></Form.Item><Form.Item name="locale" label="语言"><Input style={{width:90}}/></Form.Item></Space>
    <Form.Item name="expiresAt" label="到期时间（ISO，可空）"><Input placeholder="2026-11-18T00:00:00+08:00"/></Form.Item>
    <Button type="primary" htmlType="submit">添加</Button></Form></Modal>
 </Card>;
}

function Hosts(){
 const {data,reload}=useLoad<Any[]>('/hosts');const [edit,setEdit]=useState<Any|null>(null);
 return <Card title="Windows 宿主（比特浏览器）" extra={<Button onClick={()=>setEdit({})}>添加宿主</Button>}>
  <Table size="small" rowKey="id" dataSource={data??[]} columns={[{title:'名称',dataIndex:'name'},{title:'SSH',render:(_:any,r:Any)=>`${r.ssh_user}@${r.ssh_host}:${r.ssh_port}`},{title:'公网 IP',dataIndex:'public_ip'},
   {title:'同时打开/并发',render:(_:any,r:Any)=>`${r.max_open}/${r.max_concurrent}`},{title:'今日打开',render:(_:any,r:Any)=>`${r.opens_today}/${r.daily_open_limit}`},
   {title:'时区',render:(_:any,r:Any)=>r.tz_valid===false?<Tag color="red">{r.open_tz}（无效）</Tag>:r.open_tz},{title:'比特鉴权',render:(_:any,r:Any)=>r.has_token?<Tag color="blue">已配置</Tag>:'—'},
   {title:'状态',render:(_:any,r:Any)=><Space direction="vertical" size={0}><Tag color={r.status==='ok'?'green':r.status==='error'?'red':'default'}>{r.status}</Tag><Text type="secondary" style={{fontSize:12}}>{r.status_message}</Text></Space>},
   {title:'',render:(_:any,r:Any)=><Space size={4}><Button size="small" onClick={()=>setEdit(r)}>编辑</Button><Button size="small" onClick={async()=>{const x=await run(()=>api(`/hosts/${r.id}/test`,'POST'),'测试完成');if(x&&!x.ok)feedback.message.error(x.message);reload();}}>连通性测试</Button></Space>}]}/>
  <Modal open={!!edit} title={edit?.id?`编辑宿主 ${edit.name}`:'添加宿主'} footer={null} onCancel={()=>setEdit(null)} destroyOnHidden>
   <Form layout="vertical" initialValues={hostFormValues(edit)} onFinish={async v=>{const id=edit?.id;if(await run(()=>api(id?`/hosts/${id}`:'/hosts',id?'PUT':'POST',hostPayload(v)),'已保存')){setEdit(null);reload();}}}>
    <Form.Item name="name" label="名称" rules={[{required:true}]}><Input placeholder="hk-1"/></Form.Item>
    <Space><Form.Item name="sshHost" label="SSH 地址" rules={[{required:true}]}><Input/></Form.Item><Form.Item name="sshPort" label="端口"><InputNumber/></Form.Item><Form.Item name="sshUser" label="用户"><Input/></Form.Item></Space>
    <Form.Item name="keyPath" label="私钥路径（控制面本机）" rules={[{required:true}]}><Input placeholder="/Users/me/.ssh/igcloud"/></Form.Item>
    <Form.Item name="knownHostsPath" label="known_hosts 路径（已固定宿主公钥）" rules={[{required:true}]}><Input placeholder="/Users/me/.ssh/igcloud_known_hosts"/></Form.Item>
    <Form.Item name="publicIp" label="宿主公网 IP（用于识别代理掉线后直连）"><Input/></Form.Item>
    <Space><Form.Item name="maxOpen" label="同时打开"><InputNumber min={1} max={10}/></Form.Item><Form.Item name="maxConcurrent" label="并发任务"><InputNumber min={1} max={5}/></Form.Item><Form.Item name="dailyOpenLimit" label="每日打开上限"><InputNumber min={1} max={500}/></Form.Item></Space>
    <Form.Item name="openTz" label="打开次数按哪个时区计日（IANA）"><Input placeholder="Asia/Shanghai"/></Form.Item>
    <Text type="secondary">比特本地 API 鉴权（未设置密钥可不填；{edit?.has_token?'已配置，留空保持不变':'当前未配置'}）</Text>
    <Space style={{marginTop:8}}><Form.Item name="bitTokenHeader" label="请求头名"><Input placeholder="x-api-key" autoComplete="off"/></Form.Item><Form.Item name="bitTokenValue" label="密钥"><Input.Password autoComplete="new-password"/></Form.Item>
     {edit?.has_token&&<Form.Item name="clearBitToken" label="清除已保存的鉴权" valuePropName="checked"><Switch/></Form.Item>}</Space>
    <div><Button type="primary" htmlType="submit">保存</Button></div></Form></Modal>
 </Card>;
}

function Procurement(){
 const {data,reload}=useLoad<Any>('/procurement');const orders=useLoad<Any[]>('/procurement/orders',[],30000);
 if(!data)return null;
 return <Space direction="vertical" style={{width:'100%'}}>
  <Card title="账号鸭采购（货号 2836 优先）">
   <Alert type={data.purchaseEnabled?'warning':'info'} showIcon style={{marginBottom:12}} message={data.purchaseEnabled?(data.autoPurchase?'真实采购已开启，任务缺号时会在预算内自动下单':'真实采购已开启，任务缺号时需在任务中点击「确认采购」'):'真实采购已关闭：不会发送任何下单请求'}/>
   <Form key={`${data.username}:${data.purchaseEnabled}:${data.autoPurchase}`} layout="vertical" initialValues={procurementFormValues(data)} onFinish={async v=>{if(await run(()=>api('/procurement','POST',procurementPayload(v)),'已保存'))reload();}}>
    <Space wrap><Form.Item name="username" label="会员账号" rules={[{required:true}]}><Input/></Form.Item><Form.Item name="password" label="密码（不改留空）"><Input.Password/></Form.Item>
     <Form.Item name="registrationCountry" label="商家确认的注册国家"><Input style={{width:90}} placeholder="空=未知"/></Form.Item></Space>
    <Space wrap><Form.Item name="maxUnitCents" label="单价上限（分）"><InputNumber/></Form.Item><Form.Item name="maxOrderCents" label="单笔上限（分）"><InputNumber/></Form.Item><Form.Item name="maxDailyCents" label="每日上限（分）"><InputNumber/></Form.Item>
     <Form.Item name="allowPurchase" label="真实采购" valuePropName="checked"><Switch/></Form.Item><Form.Item name="autoPurchase" label="缺号自动下单" valuePropName="checked"><Switch/></Form.Item></Space>
    <Space><Button type="primary" htmlType="submit">保存</Button><Button onClick={async()=>{const r=await run(()=>api('/procurement/balance','POST'),'已查询');if(r)feedback.message.info(`余额 ¥${(r.balanceCents/100).toFixed(2)}`);}}>查询余额</Button></Space>
   </Form></Card>
  <PurchaseBatch/>
  <Card title="订单"><Table size="small" rowKey="id" dataSource={orders.data??[]} columns={[{title:'时间',dataIndex:'created_at',render:fmt},{title:'数量',dataIndex:'quantity'},{title:'金额',dataIndex:'total_cents',render:(c:number)=>`¥${(c/100).toFixed(2)}`},{title:'状态',dataIndex:'state'},{title:'说明',dataIndex:'message',ellipsis:true},
   {title:'',render:(_:any,r:Any)=>!['fulfilled','rejected','refunded'].includes(r.state)&&<Button size="small" onClick={()=>run(()=>api(`/procurement/orders/${r.id}/reconcile`,'POST'),'已核对').then(orders.reload)}>核对</Button>}]}/></Card>
 </Space>;
}

/** R56: the hard limits of THIS purchase batch (accounts in total, per run, amount) — persisted, checked again at the order. */
function PurchaseBatch(){
 const {data,reload}=useLoad<Any>('/procurement/batch');const [form]=Form.useForm();
 const b=data?.batch;
 return <Card title="本次采购上限（硬限制，跨任务和重启有效）">
  {b?<Alert type="info" showIcon style={{marginBottom:12}} message={`当前：总计最多 ${b.maxAccounts} 个账号（已用 ${data.used.accounts}），每个任务最多 ${b.maxPerRun} 个，总金额最多 ¥${(b.maxTotalCents/100).toFixed(2)}（已用 ¥${(data.used.cents/100).toFixed(2)}）；起始 ${fmt(b.startedAt)}`}/>
   :<Alert type="warning" showIcon style={{marginBottom:12}} message="未设置本次采购上限：不会下任何订单"/>}
  <Form form={form} layout="inline" initialValues={{maxAccounts:b?.maxAccounts??1,maxPerRun:b?.maxPerRun??1,maxTotalCents:b?.maxTotalCents??168}} key={b?.startedAt??'none'}>
   <Form.Item name="maxAccounts" label="总数量"><InputNumber min={1} max={10}/></Form.Item>
   <Form.Item name="maxPerRun" label="每个任务"><InputNumber min={1} max={10}/></Form.Item>
   <Form.Item name="maxTotalCents" label="总金额（分）"><InputNumber min={1}/></Form.Item>
   <Popconfirm title="按这些上限开始本次采购？（以后订单都按此累计；有未结束订单时不能设置）" onConfirm={async()=>{const v=form.getFieldsValue();if(await run(()=>api('/procurement/batch','POST',{maxAccounts:Number(v.maxAccounts),maxPerRun:Number(v.maxPerRun),maxTotalCents:Number(v.maxTotalCents),confirm:true}),'已设置'))reload();}}>
    <Button type="primary">设置本次上限</Button></Popconfirm>
  </Form>
 </Card>;
}

function Jobs(){
 const {data,reload}=useLoad<Any[]>('/jobs',[],8000);
 return <Card title="浏览器任务队列"><Table size="small" rowKey="id" dataSource={data??[]} columns={[{title:'类型',dataIndex:'kind'},{title:'账号',dataIndex:'username',render:(u:string)=>u.slice(0,3)+'***'},{title:'状态',dataIndex:'state'},{title:'计划',dataIndex:'scheduled_at',render:fmt},{title:'结束',dataIndex:'finished_at',render:fmt},
  {title:'结果',render:(_:any,r:Any)=>r.error_code?<Text type="danger">{r.error_code}：{r.message}</Text>:<Text type="secondary" style={{fontSize:12}}>{r.result?JSON.stringify(r.result).slice(0,160):''}</Text>},
  {title:'',render:(_:any,r:Any)=>['queued','running'].includes(r.state)&&<Button size="small" onClick={()=>run(()=>api(`/jobs/${r.id}/cancel`,'POST'),'已取消').then(reload)}>取消</Button>}]}/></Card>;
}

function AiAndKeys(){
 const ai=useLoad<Any>('/ai');const keys=useLoad<Any[]>('/keys');const fb=useLoad<Any[]>('/feedback');
 return <Space direction="vertical" style={{width:'100%'}}>
  <Card title="AI（DashScope Qwen）">{ai.data&&<Form layout="inline" initialValues={ai.data} onFinish={async v=>{if(await run(()=>api('/ai','POST',{...v,apiKey:v.apiKey||undefined}),'已保存'))ai.reload();}}>
   <Form.Item name="model" label="模型"><Input/></Form.Item><Form.Item name="apiKey" label={`API Key${ai.data.configured?'（已配置）':''}`}><Input.Password/></Form.Item>
   <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch/></Form.Item><Form.Item name="requireCaption" label="严格模式（封面+文案）" valuePropName="checked"><Switch/></Form.Item>
   <Button type="primary" htmlType="submit">保存</Button></Form>}</Card>
  <Card title="技能（skills/）"><Table size="small" rowKey="name" pagination={false} dataSource={ai.data?.skills??[]} columns={[{title:'技能',dataIndex:'name'},{title:'版本',dataIndex:'version'},{title:'阶段',dataIndex:'stages',render:(s:string[])=>s.join(', ')},{title:'示例',dataIndex:'examples'},{title:'字数',dataIndex:'chars'}]}/>
   <Paragraph type="secondary" style={{marginTop:8}}>迭代方法：在结果页标注 → <Text code>pnpm skills:export-feedback</Text> 导出评测用例 → 修改 SKILL.md / examples.json → <Text code>pnpm eval</Text> 对比指标后提交。</Paragraph></Card>
  <Card title={`人工标注（${fb.data?.length??0}）`}><Table size="small" rowKey="id" dataSource={fb.data??[]} columns={[{title:'时间',dataIndex:'created_at',render:fmt},{title:'阶段',dataIndex:'stage'},{title:'博主',dataIndex:'username'},{title:'AI',dataIndex:'verdict'},{title:'人工',dataIndex:'expected'}]}/></Card>
  <Card title="外部接口 API Key" extra={<Button onClick={async()=>{const r=await run(()=>api('/keys','POST',{name:'default'}),'已创建');if(r){feedback.modal.success({title:'请立即保存（只显示一次）',width:640,content:<><Paragraph copyable>{r.token}</Paragraph><Paragraph>Webhook 签名密钥：</Paragraph><Paragraph copyable>{r.webhookSecret}</Paragraph></>});keys.reload();}}}>新建 Key</Button>}>
   <Table size="small" rowKey="id" dataSource={keys.data??[]} columns={[{title:'名称',dataIndex:'name'},{title:'前缀',dataIndex:'prefix'},{title:'权限',dataIndex:'scopes',render:(s:string[])=>s.join(', ')},{title:'最近使用',dataIndex:'last_used_at',render:fmt},{title:'状态',render:(_:any,r:Any)=>r.revoked_at?<Tag>已吊销</Tag>:<Tag color="green">有效</Tag>},
    {title:'',render:(_:any,r:Any)=>!r.revoked_at&&<Popconfirm title="吊销？" onConfirm={()=>run(()=>api(`/keys/${r.id}`,'DELETE'),'已吊销').then(keys.reload)}><Button size="small" danger>吊销</Button></Popconfirm>}]}/></Card>
 </Space>;
}

const pages:Record<string,[string,()=>React.ReactElement|null]>={runs:['全流程',Runs],accounts:['账号',Accounts],proxies:['代理',Proxies],hosts:['宿主',Hosts],procurement:['采购',Procurement],jobs:['任务队列',Jobs],ai:['AI 与接口',AiAndKeys]};
function Shell(){
 const [authed,setAuthed]=useState<boolean|null>(null);const [page,setPage]=useState('runs');
 useEffect(()=>{api('/me').then(()=>setAuthed(true)).catch(()=>setAuthed(false));const f=()=>setAuthed(false);window.addEventListener('session-expired',f);return ()=>window.removeEventListener('session-expired',f);},[]);
 if(authed===null)return null;if(!authed)return <Login onDone={()=>setAuthed(true)}/>;
 const Page=pages[page][1];
 return <Layout style={{minHeight:'100vh'}}>
  <Sider theme="light" width={170}><div style={{padding:16,fontWeight:600}}>Creator WinOS</div>
   <Menu selectedKeys={[page]} onClick={e=>setPage(e.key)} items={Object.entries(pages).map(([k,[l]])=>({key:k,label:l}))}/></Sider>
  <Layout><Header style={{background:'#fff',display:'flex',justifyContent:'flex-end',alignItems:'center'}}><Button onClick={()=>api('/logout','POST').then(()=>setAuthed(false))}>退出</Button></Header>
   <Content style={{padding:24}}><Page/></Content></Layout></Layout>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider locale={zhCN}><AntApp><FeedbackBridge/><Shell/></AntApp></ConfigProvider>);
