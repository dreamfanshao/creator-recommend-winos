// Account state machine (docs/development-plan.md §6). Transitions are validated here so services
// cannot move an account into an impossible state.
export type AccountStatus='new'|'provisioned'|'logging_in'|'warming'|'ready'|'cooling'|'ip_network_review'|'credential_rejected'|'proxy_lost'|'proxy_expired'|'retired';

const transitions:Record<AccountStatus,AccountStatus[]>={
 new:['provisioned','retired','credential_rejected'],
 provisioned:['logging_in','new','retired','proxy_lost','proxy_expired','credential_rejected','cooling','warming','ip_network_review'],
 logging_in:['warming','credential_rejected','cooling','provisioned','proxy_lost','retired','ip_network_review'],
 warming:['ready','cooling','credential_rejected','proxy_lost','proxy_expired','retired','logging_in','ip_network_review'],
 ready:['cooling','credential_rejected','proxy_lost','proxy_expired','retired','warming','logging_in','ip_network_review'],
 cooling:['warming','ready','logging_in','provisioned','credential_rejected','proxy_lost','proxy_expired','retired','ip_network_review'],
 // Held for a human: never released by the scheduler, never logged in automatically (no repeated password submit).
 ip_network_review:['provisioned','warming','ready','credential_rejected','retired'],
 credential_rejected:['retired'],
 proxy_lost:['provisioned','warming','ready','retired'],
 proxy_expired:['provisioned','retired'],
 retired:[],
};
export function canTransition(from:AccountStatus,to:AccountStatus){return from===to||transitions[from].includes(to);}

export const ACTIVE:AccountStatus[]=['new','provisioned','logging_in','warming','ready','cooling'];
export const TERMINAL:AccountStatus[]=['credential_rejected','retired'];

/** Map a login outcome code to the persisted status_reason (fixes the old gap where rejection was never saved). */
export const REJECTION_REASONS=['incorrect_password','checkpoint','challenge','email_verification','phone_verification','totp_rejected','totp_unavailable','suspended','login_unconfirmed','totp_window_missed','totp_uncertain','totp_input_mismatch','login_information_rejected','account_not_found','totp_form_unrecognized','totp_continue_disabled','totp_continue_replaced','totp_continue_obstructed','totp_state_unreadable'] as const;
/** User's diagnostic policy: investigate IP/network first; the displayed message alone does not prove the cause. */
export const IP_REVIEW_REASONS:readonly string[]=['incorrect_password','account_not_found','login_information_rejected'];
/** Outcomes without a reliable credential verdict: cool down and keep the proxy, never "bad account". */
export const NON_VERDICT_REASONS:readonly string[]=['login_unconfirmed','totp_window_missed','totp_uncertain','totp_input_mismatch','login_information_rejected','totp_form_unrecognized','totp_continue_disabled','totp_continue_replaced','totp_continue_obstructed','totp_state_unreadable'];
/** Ended on a confirmed 2FA page WITHOUT pressing a code: the page is kept so a later login job can continue there. */
export const TOTP_PENDING_REASONS:readonly string[]=['totp_form_unrecognized','totp_window_missed','totp_continue_disabled','totp_continue_replaced','totp_continue_obstructed','totp_state_unreadable'];
export type RejectionReason=typeof REJECTION_REASONS[number];

export const statusLabels:Record<AccountStatus,string>={new:'待建环境',provisioned:'待首登',logging_in:'登录中',warming:'养号中',ready:'可用',cooling:'冷却中',ip_network_review:'待排查IP/网络',credential_rejected:'登录被拒',proxy_lost:'代理异常',proxy_expired:'代理到期',retired:'已停用'};

/** Expected spare accounts for a purchase gap (§7): 30% loss when registration country matches, else 50%. */
export function purchaseQuantity(gap:number,registrationCountry:string,proxyCountry:string){
 if(gap<=0)return 0;
 const loss=registrationCountry&&registrationCountry===proxyCountry?0.3:0.5;
 return Math.min(10,Math.ceil(gap*(1+loss)));
}
