export class ApiError extends Error{constructor(public code:string,message:string,public status:number){super(message);}}
export async function api<T=any>(path:string,method='GET',body?:unknown):Promise<T>{
 const res=await fetch('/api/admin'+path,{method,credentials:'same-origin',headers:body!==undefined?{'content-type':'application/json'}:{},body:body!==undefined?JSON.stringify(body):undefined});
 const data=await res.json().catch(()=>({}));
 if(res.status===401&&path!=='/login')window.dispatchEvent(new Event('session-expired'));
 if(!res.ok)throw new ApiError(data.code??'error',data.message??`HTTP ${res.status}`,res.status);
 return data as T;
}
export const runStates:Record<string,[string,string]>={queued:['排队','default'],planning:['理解需求','processing'],acquiring:['分配账号','processing'],waiting_purchase:['等待采购','processing'],provisioning:['创建环境','processing'],logging_in:['首次登录','processing'],warming:['养号中','processing'],collecting:['获取推荐','processing'],verifying:['主页核验','processing'],needs_attention:['需处理','warning'],completed:['完成','success'],partial:['部分完成','warning'],failed:['失败','error'],cancelled:['已取消','default']};
export const accountStates:Record<string,[string,string]>={new:['待建环境','default'],provisioned:['待首登','blue'],logging_in:['登录中','processing'],warming:['养号中','gold'],ready:['可用','green'],cooling:['冷却中','orange'],ip_network_review:['待排查IP/网络','magenta'],credential_rejected:['登录被拒','red'],proxy_lost:['代理异常','red'],proxy_expired:['代理到期','volcano'],retired:['已停用','default']};
export const fmt=(v?:string|null)=>v?new Date(v).toLocaleString('zh-CN',{hour12:false}):'—';
