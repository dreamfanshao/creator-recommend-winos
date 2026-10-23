// Every Instagram web selector and visible-text pattern lives here, so a UI change is one edit.
// Accessible names are preferred over CSS classes (Instagram's class names are generated).
export const IG_ORIGIN='https://www.instagram.com';
export const IG_APP_ID='936619743392459';
export const URLS={home:`${IG_ORIGIN}/`,explore:`${IG_ORIGIN}/explore/`,people:`${IG_ORIGIN}/explore/people/`,reels:`${IG_ORIGIN}/reels/`,login:`${IG_ORIGIN}/accounts/login/`,
 keyword:(q:string)=>`${IG_ORIGIN}/explore/search/keyword/?q=${encodeURIComponent(q)}`,tag:(t:string)=>`${IG_ORIGIN}/explore/tags/${encodeURIComponent(t.replace(/[^a-zA-Z0-9_]/g,''))}/`,
 profile:(u:string)=>`${IG_ORIGIN}/${u}/`,
 /** R39: a post's own page; the code must be a plain shortcode (never taken as a path). */
 post:(code:string)=>{if(!/^[A-Za-z0-9_-]{5,40}$/.test(code))throw new Error('invalid post code');return `${IG_ORIGIN}/p/${code}/`;}};

export const LOGIN={
 // Old form: name=username/password. New form (2026-10-18, root page): name=email (autocomplete "username webauthn")
 // and name=pass, submitted by a DIV role=button aria-label "Log In". Detection-only selectors; typing goes through
 // the strict same-form check in login.ts (chooseLoginForm).
 username:'input[name="username"],input[name="email"]',password:'input[name="password"],input[name="pass"]',
 userFieldNames:['username','email'],passFieldNames:['password','pass'],
 submit:/^\s*(?:Log ?in|登录)\s*$/i,
 totpInput:'input[name="verificationCode"]',
 // R61 (real 2026-10-21, job 4d323984): the authenticator-app step was served at /accounts/login/two_step_verification
 // (with a query), not /accounts/login/two_factor. Both paths are the 2FA step.
 totpPath:/^\/accounts\/login\/(?:two_factor|two_step_verification)(?:\/|$)/,
 totpConfirm:/^(?:Confirm|Submit|确认|提交)$/i,
 // Authenticator-app 2FA page (observed 2026-10-19, R25): heading "Go to your authentication app", one nameless
 // input[type=text] (autocomplete=off) inside a form, and a role=button DIV "Continue" outside the form. Only this
 // exact wording confirms the page; a generic "Code" field with a Continue button (e.g. an email code) is NOT 2FA.
 authAppPage:/go to your authentication app|enter the 6-digit code (?:for this account )?from the (?:two-factor )?authentication app/i,
 notNow:'Not now',
 totpContinue:/^\s*(?:Continue|继续)\s*$/i,
 tryAnotherWay:/^(?:Try another way|尝试其他方式|试试其他方式)$/i,
 authApp:/authentication app|authenticator app|身份验证应用|验证器应用/i,
 incorrectPassword:/incorrect password|password (?:you entered )?(?:was|is) incorrect|sorry, your password was incorrect|密码(?:有误|错误|不正确)/i,
 noAccount:/username you entered doesn.t belong to an account|找不到.*帐户|账号不存在/i,
 // New root login form (observed 2026-10-18, job ef11b2c5): "The login information you entered is incorrect.
 // Find your account and log in." Generic: it does not say which part was wrong and its cause is unconfirmed, so it
 // is NOT a credential verdict (login_information_rejected). Both wordings retain their evidence code for IP/network triage.
 loginInfoIncorrect:/the login information you entered is incorrect/i,
 totpWrong:/(?:security|login|confirmation) code (?:isn.t|is not|was) (?:valid|correct)|incorrect code|验证码.{0,8}(?:错误|无效)/i,
 // R61: "expired" after a fresh code (≥5 s left at the press) points at the login session (e.g. a resumed 2FA page),
 // not at the secret — never a credential verdict.
 totpExpired:/(?:code|session|request).{0,20}expired|has expired|验证码.{0,8}过期|已过期/i,
 smsOrWhatsapp:/text message|SMS|WhatsApp|短信/i,
};

export const RESTRICTION_TEXT:[RegExp,import('../core/errors').RestrictionCode][]=[
 [/please wait a few minutes before you try again|请稍等几分钟再试/i,'please_wait'],
 [/try again later|稍后再试/i,'please_wait'],
 [/action blocked|we restrict certain activity|操作受限|我们限制了某些活动/i,'action_blocked'],
 [/your account has been (?:suspended|disabled)|we suspended your account|账户已被停用|帐户已被停用/i,'suspended'],
 [/confirm it.s you|help us confirm it.s you|suspicious (?:login|activity)|we detected (?:an )?unusual|请确认是你本人|可疑登录/i,'challenge'],
 [/enter the code we sent to .*@|confirm your email|check your email|输入我们发送到.*邮箱|验证邮箱/i,'email_verification'],
 [/enter the code we sent to .*\d{2}|confirm your phone|add (?:a )?phone number|输入我们发送到.*手机|验证手机号/i,'phone_verification'],
];

/** Optional dialogs that a person dismisses without thinking. Only these labels may be clicked automatically. */
export const DISMISS_LABELS=/^(?:Not now|Not Now|以后再说|暂不|Cancel|取消|Close|关闭|OK|好|Decline optional cookies|Only allow essential cookies|Allow all cookies|允许所有 Cookie|拒绝可选 Cookie)$/;

export const NAV={home:/^(?:Home|首页|主页)$/i,explore:/^(?:Explore|探索)$/i,reels:/^(?:Reels)$/i,search:/^(?:Search|搜索)$/i,profile:/^(?:Profile|个人主页)$/i};
export const POST={like:/^(?:Like|赞)$/i,unlike:/^(?:Unlike|取消赞)$/i,follow:/^(?:Follow|关注)$/i,following:/^(?:Following|Requested|已关注|已请求)(?:\s*Down chevron icon)?$/i,more:/^(?:More options|More|更多选项|更多)$/i};
export const SUGGESTED_LABEL=/^(?:Suggested for you|为你推荐|推荐)$/i;
export const ABOUT={menuItem:/^(?:About this account|关于此账户|关于此帐户)$/i,basedIn:/(?:Account based in|账户所在地|帐户所在地)\s*\n?\s*([^\n]{2,60})/i};
