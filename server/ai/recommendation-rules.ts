// Layer 1 of recommendation filtering: deterministic rules applied to every
// extracted Home card before any AI call. Cheap, explainable and configurable.
export type RuleCandidate={username:string;recommendationLabel:string;captionTexts:string[];mediaDescriptions?:string[]};
export type RuleSettings={excludedUsernames:string[];excludedUsernameKeywords:string[]};
export type RuleDecision={pass:true}|{pass:false;code:'blocklisted'|'brand_keyword'|'sponsored';reason:string};

// Platform-owned accounts that the Home feed recommends to every new account.
export const PLATFORM_ACCOUNTS=['instagram','creators','meta','facebook','threads','whatsapp','instagramforbusiness','messenger','oculus','metaquest','mosseri','about','instagramforcreators','design','music','reels'];
// Substrings that mark stores, deal pages and official brand accounts rather than individual creators.
export const DEFAULT_EXCLUDED_USERNAME_KEYWORDS=['official','shop','store','deals','promo','coupon','outlet','mall'];

export function ruleDecision(candidate:RuleCandidate,settings:RuleSettings):RuleDecision{
 const username=candidate.username.toLowerCase();
 if(PLATFORM_ACCOUNTS.includes(username)||settings.excludedUsernames.some(name=>name.toLowerCase()===username))return {pass:false,code:'blocklisted',reason:'平台或已排除账号'};
 const keyword=settings.excludedUsernameKeywords.find(word=>username.includes(word.toLowerCase()));
 if(keyword)return {pass:false,code:'brand_keyword',reason:`用户名含“${keyword}”，判定为店铺/品牌/官方号`};
 if(candidate.recommendationLabel==='Sponsored'||[...(candidate.mediaDescriptions??[])].some(text=>/^sponsored\b/i.test(text.trim())))return {pass:false,code:'sponsored',reason:'广告/赞助内容'};
 return {pass:true};
}

// Web-version additions (docs §9.3): context the Android feed never had.
export type WebRuleContext={self:string;seeds:Set<string>;following:Set<string>;seen:Set<string>};
export type WebRuleDecision=RuleDecision|{pass:false;code:'self'|'seed'|'following'|'seen'|'paid_partnership';reason:string};
export function webRuleDecision(candidate:RuleCandidate&{paidPartnership?:boolean;following?:boolean|null},settings:RuleSettings,ctx:WebRuleContext):WebRuleDecision{
 const u=candidate.username.toLowerCase();
 if(u===ctx.self.toLowerCase())return {pass:false,code:'self',reason:'本人账号'};
 if(ctx.seeds.has(u))return {pass:false,code:'seed',reason:'参考博主'};
 if(ctx.seen.has(u))return {pass:false,code:'seen',reason:'本任务已处理'};
 if(candidate.following===true||ctx.following.has(u))return {pass:false,code:'following',reason:'本账号已关注，不属于推荐'};
 if(candidate.paidPartnership)return {pass:false,code:'paid_partnership',reason:'付费合作/广告内容'};
 return ruleDecision(candidate,settings);
}
