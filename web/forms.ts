// Pure form ↔ API mappings (unit-tested in tests/web-forms.test.ts).
type Any=Record<string,any>;
const blank=(v:unknown)=>v===undefined||v===null||(typeof v==='string'&&v.trim()==='');

/** GET /procurement returns purchaseEnabled; the form field and POST body use allowPurchase. */
export function procurementFormValues(status:Any){
 return {username:status.username??'',password:'',allowPurchase:status.purchaseEnabled===true,autoPurchase:status.autoPurchase===true,
  registrationCountry:status.registrationCountry??'',maxUnitCents:status.maxUnitCents,maxOrderCents:status.maxOrderCents,maxDailyCents:status.maxDailyCents};
}
export function procurementPayload(v:Any){
 return {username:String(v.username??'').trim(),...(blank(v.password)?{}:{password:v.password}),allowPurchase:v.allowPurchase===true,autoPurchase:v.autoPurchase===true,
  registrationCountry:String(v.registrationCountry??'').trim().toUpperCase(),maxUnitCents:v.maxUnitCents,maxOrderCents:v.maxOrderCents,maxDailyCents:v.maxDailyCents};
}

export const HOST_DEFAULTS={sshPort:22,sshUser:'Administrator',bitApiPort:54345,maxOpen:3,maxConcurrent:2,dailyOpenLimit:45,openTz:'Asia/Shanghai',enabled:true};
/** Existing host row → form values. The saved BitBrowser token is never sent back to the browser. */
export function hostFormValues(row:Any|null){
 if(!row?.id)return {...HOST_DEFAULTS};
 return {name:row.name,sshHost:row.ssh_host,sshPort:row.ssh_port,sshUser:row.ssh_user,keyPath:row.key_path,knownHostsPath:row.known_hosts_path,bitApiPort:row.bit_api_port,
  publicIp:row.public_ip??'',maxOpen:row.max_open,maxConcurrent:row.max_concurrent,dailyOpenLimit:row.daily_open_limit,openTz:row.open_tz,enabled:row.enabled,
  bitTokenHeader:'',bitTokenValue:'',clearBitToken:false};
}
/** bitToken: undefined keeps the saved one, null clears it, an object replaces it. */
export function hostPayload(v:Any){
 const {bitTokenHeader,bitTokenValue,clearBitToken,publicIp,...rest}=v;
 const bitToken=clearBitToken?null:!blank(bitTokenHeader)&&!blank(bitTokenValue)?{header:String(bitTokenHeader).trim(),value:String(bitTokenValue)}:undefined;
 return {...rest,publicIp:blank(publicIp)?null:String(publicIp).trim(),...(bitToken!==undefined?{bitToken}:{})};
}

export function proxyBulkPayload(v:Any){
 return {lines:String(v.lines??''),protocol:blank(v.protocol)?null:v.protocol,country:String(v.country??'').trim().toUpperCase(),timezone:String(v.timezone??'').trim(),
  locale:String(v.locale??'').trim(),label:String(v.label??'').trim(),expiresAt:blank(v.expiresAt)?null:String(v.expiresAt).trim()};
}
