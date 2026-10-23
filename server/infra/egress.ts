import type {BrowserContext,Page} from 'playwright';
import {EgressError} from '../core/errors';

export type EgressExpectation={country:string;timezone:string;locale:string;exitIp:string|null;hostPublicIp:string|null};
export type EgressObservation={ip:string;country:string;timezone:string|null};
export type EgressResult=EgressObservation&{browserTimezone:string;browserLanguage:string;firstExitIp:boolean};

const ipv4=/^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/,ipv6=/^[0-9a-f:]{3,45}$/i;

/** Accepts ipinfo.io ({ip,country,timezone}), ip-api ({query,countryCode,timezone}) and ipapi.co ({ip,country_code,timezone}). */
export function parseProbe(text:string):EgressObservation{
 if(text.length>4000)throw new EgressError('egress_unverified','出口查询页响应异常');
 let data:any;try{data=JSON.parse(text);}catch{throw new EgressError('egress_unverified','出口查询页不是 JSON');}
 const ip=String(data?.ip??data?.query??''),country=String(data?.countryCode??data?.country_code??data?.country??'').toUpperCase();
 if(!(ipv4.test(ip)||ipv6.test(ip))||!/^[A-Z]{2}$/.test(country))throw new EgressError('egress_unverified','出口查询页缺少 IP 或国家');
 return {ip,country,timezone:typeof data?.timezone==='string'?data.timezone:null};
}

/** Pure decision, unit-tested: any mismatch is a red-line stop. */
export function judgeEgress(observed:EgressObservation,browser:{timezone:string;language:string},expected:EgressExpectation){
 if(expected.hostPublicIp&&observed.ip===expected.hostPublicIp)throw new EgressError('egress_host_ip','出口是宿主机房 IP：代理未生效，已终止');
 if(observed.country!==expected.country)throw new EgressError('egress_mismatch',`出口国家 ${observed.country} 与代理国家 ${expected.country} 不一致`);
 if(expected.exitIp&&observed.ip!==expected.exitIp)throw new EgressError('egress_mismatch','静态住宅出口 IP 发生变化，已终止');
 if(browser.timezone!==expected.timezone)throw new EgressError('fingerprint_mismatch',`浏览器时区 ${browser.timezone} 与代理时区 ${expected.timezone} 不一致`);
 const want=expected.locale.toLowerCase().split('-')[0],got=browser.language.toLowerCase().split('-')[0];
 if(want!==got)throw new EgressError('fingerprint_mismatch',`浏览器语言 ${browser.language} 与代理语言 ${expected.locale} 不一致`);
 return {...observed,browserTimezone:browser.timezone,browserLanguage:browser.language,firstExitIp:!expected.exitIp};
}

/** Runs at the start of every session, inside the profile, before any Instagram request of that session. */
export async function verifyEgress(context:BrowserContext,workPage:Page,expected:EgressExpectation,probeUrl:string):Promise<EgressResult>{
 const probe=await context.newPage();
 let observed:EgressObservation;
 try{
  const response=await probe.goto(probeUrl,{waitUntil:'domcontentloaded',timeout:20000});
  if(!response||!response.ok())throw new EgressError('egress_unverified','出口查询页无法访问：代理可能掉线');
  observed=parseProbe((await probe.locator('body').innerText({timeout:5000})).trim());
 }catch(e){if(e instanceof EgressError)throw e;throw new EgressError('egress_unverified','出口查询失败：代理可能掉线');}
 finally{await probe.close().catch(()=>{});}
 const browser=await workPage.evaluate(()=>({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,language:navigator.language}));
 return judgeEgress(observed,browser,expected);
}
