// Every Instagram web selector and visible-text pattern lives here, so a UI change is one edit.
// Accessible names are preferred over CSS classes (Instagram's class names are generated).
export const IG_ORIGIN='https://www.instagram.com';
export const IG_APP_ID='936619743392459';
export const URLS={home:`${IG_ORIGIN}/`,explore:`${IG_ORIGIN}/explore/`,people:`${IG_ORIGIN}/explore/people/`,reels:`${IG_ORIGIN}/reels/`,login:`${IG_ORIGIN}/accounts/login/`,
 keyword:(q:string)=>`${IG_ORIGIN}/explore/search/keyword/?q=${encodeURIComponent(q)}`,tag:(t:string)=>`${IG_ORIGIN}/explore/tags/${encodeURIComponent(t.replace(/[^a-zA-Z0-9_]/g,''))}/`,
 profile:(u:string)=>`${IG_ORIGIN}/${u}/`,
 /** R39: a post's own page; the code must be a plain shortcode (never taken as a path). */
 post:(code:string)=>{if(!/^[A-Za-z0-9_-]{5,40}$/.test(code))throw new Error('invalid post code');return `${IG_ORIGIN}/p/${code}/`;}};

// R113 (user decision 2026-10-27: "做下ins日语的适配"): every visible-text pattern also accepts the Japanese interface.
// The Japanese wording of each pattern is checked against the real pages of a Japanese window before it is relied on.
export const LOGIN={
 // Old form: name=username/password. New form (2026-10-18, root page): name=email (autocomplete "username webauthn")
 // and name=pass, submitted by a DIV role=button aria-label "Log In". Detection-only selectors; typing goes through
 // the strict same-form check in login.ts (chooseLoginForm).
 username:'input[name="username"],input[name="email"]',password:'input[name="password"],input[name="pass"]',
 userFieldNames:['username','email'],passFieldNames:['password','pass'],
 submit:/^\s*(?:Log ?in|登录|ログイン)\s*$/i,
 totpInput:'input[name="verificationCode"]',
 // R61 (real 2026-10-21, job 4d323984): the authenticator-app step was served at /accounts/login/two_step_verification
 // (with a query), not /accounts/login/two_factor. Both paths are the 2FA step.
 totpPath:/^\/accounts\/login\/(?:two_factor|two_step_verification)(?:\/|$)/,
 totpConfirm:/^(?:Confirm|Submit|确认|提交|確認|送信)$/i,
 // Authenticator-app 2FA page (observed 2026-10-19, R25): heading "Go to your authentication app", one nameless
 // input[type=text] (autocomplete=off) inside a form, and a role=button DIV "Continue" outside the form. Only this
 // exact wording confirms the page; a generic "Code" field with a Continue button (e.g. an email code) is NOT 2FA.
 authAppPage:/go to your authentication app|enter the 6-digit code (?:for this account )?from the (?:two-factor )?authentication app|認証アプリ(?:に移動|を開)|認証アプリ.{0,30}6桁のコード|6桁のコードを.{0,20}認証アプリ/i,
 notNow:/^(?:Not now|後で)$/i,
 totpContinue:/^\s*(?:Continue|继续|続行|次へ)\s*$/i,
 tryAnotherWay:/^(?:Try another way|尝试其他方式|试试其他方式|別の方法を試す)$/i,
 authApp:/authentication app|authenticator app|身份验证应用|验证器应用|認証アプリ/i,
 incorrectPassword:/incorrect password|password (?:you entered )?(?:was|is) incorrect|sorry, your password was incorrect|密码(?:有误|错误|不正确)|パスワードが(?:間違って|正しくありません)/i,
 noAccount:/username you entered doesn.t belong to an account|找不到.*帐户|账号不存在|アカウントと一致しません|アカウントが見つかりません/i,
 // New root login form (observed 2026-10-18, job ef11b2c5): "The login information you entered is incorrect.
 // Find your account and log in." Generic: it does not say which part was wrong and its cause is unconfirmed, so it
 // is NOT a credential verdict (login_information_rejected). Both wordings retain their evidence code for IP/network triage.
 loginInfoIncorrect:/the login information you entered is incorrect|ログイン情報が正しくありません|ログイン情報が間違って/i,
 totpWrong:/(?:security|login|confirmation) code (?:isn.t|is not|was) (?:valid|correct)|incorrect code|验证码.{0,8}(?:错误|无效)|(?:セキュリティ|認証|確認)?コードが(?:正しくありません|無効|間違って)/i,
 // R61: "expired" after a fresh code (≥5 s left at the press) points at the login session (e.g. a resumed 2FA page),
 // not at the secret — never a credential verdict.
 totpExpired:/(?:code|session|request).{0,20}expired|has expired|验证码.{0,8}过期|已过期|有効期限が切れ|期限切れ/i,
 smsOrWhatsapp:/text message|SMS|WhatsApp|短信|テキストメッセージ/i,
};

export const RESTRICTION_TEXT:[RegExp,import('../core/errors').RestrictionCode][]=[
 [/please wait a few minutes before you try again|请稍等几分钟再试|数分(?:間)?待ってから/i,'please_wait'],
 [/try again later|稍后再试|しばらくしてから(?:もう一度|再度)|後でもう一度(?:実行|お試し)/i,'please_wait'],
 [/action blocked|we restrict certain activity|操作受限|我们限制了某些活动|アクションがブロック|一部のアクティビティを制限/i,'action_blocked'],
 [/your account has been (?:suspended|disabled)|we suspended your account|账户已被停用|帐户已被停用|アカウントが(?:停止|無効)され/i,'suspended'],
 [/confirm it.s you|help us confirm it.s you|suspicious (?:login|activity)|we detected (?:an )?unusual|请确认是你本人|可疑登录|本人確認|不審なログイン|通常とは異なる/i,'challenge'],
 [/enter the code we sent to .*@|confirm your email|check your email|输入我们发送到.*邮箱|验证邮箱|メールアドレスを(?:確認|認証)|.*@.*に送信したコード/i,'email_verification'],
 [/enter the code we sent to .*\d{2}|confirm your phone|add (?:a )?phone number|输入我们发送到.*手机|验证手机号|電話番号を(?:確認|追加)|\d{2}.*に送信したコード/i,'phone_verification'],
];

/** Optional dialogs that a person dismisses without thinking. Only these labels may be clicked automatically. */
export const DISMISS_LABELS=/^(?:Not now|Not Now|以后再说|暂不|Cancel|取消|Close|关闭|OK|好|Decline optional cookies|Only allow essential cookies|Allow all cookies|允许所有 Cookie|拒绝可选 Cookie|後で|キャンセル|閉じる|オプションのCookieを拒否|必須Cookieのみ許可|すべてのCookieを許可)$/;
/** The declines among DISMISS_LABELS (preferred over accepts). */
export const DECLINE_LABELS=/^(?:Not now|Not Now|以后再说|暂不|Decline optional cookies|Only allow essential cookies|拒绝可选 Cookie|後で|オプションのCookieを拒否|必須Cookieのみ許可)$/;

// R116 (observed 2026-10-27 on the Japanese interface, account saf***, window 37: home, post page and dialog, profile header
// before / after a follow, the expanded similar list, like / save before / after): marked "ja unverified" where the
// Japanese wording was not seen on a real page yet.
export const NAV={home:/^(?:Home|首页|主页|ホーム)$/i,explore:/^(?:Explore|探索|発見)$/i/* 発見: ja unverified */,reels:/^(?:Reels|リール動画)$/i,search:/^(?:Search|搜索|検索)$/i,profile:/^(?:Profile|个人主页|プロフィール)$/i};
// ja: the profile header's own Follow is "フォロー", the cards of the similar list and post headers say "フォローする";
// after the follow the header shows "フォロー中" with the icon "下向きシェブロンアイコン".
export const POST={like:/^(?:Like|赞|いいね！)$/i,unlike:/^(?:Unlike|取消赞|「いいね！」を取り消す)$/i,follow:/^(?:Follow|关注|フォロー|フォローする)$/i,
 following:/^(?:Following|Requested|已关注|已请求|フォロー中|リクエスト済み)(?:\s*(?:Down chevron icon|下向きシェブロンアイコン))?$/i,more:/^(?:More options|More|更多选项|更多|その他のオプション)$/i};
export const SUGGESTED_LABEL=/^(?:Suggested for you|为你推荐|推荐|おすすめ)$/i;
export const ABOUT={menuItem:/^(?:About this account|关于此账户|关于此帐户|このアカウントについて)$/i/* ja unverified */,basedIn:/(?:Account based in|账户所在地|帐户所在地|アカウントの拠点)\s*\n?\s*([^\n]{2,60})/i};
/** R116: accessible names (svg aria-label) of the controls the automation uses, every interface language. */
export const ICON={
 like:['Like','いいね！'],unlike:['Unlike','「いいね！」を取り消す'],save:['Save','保存する'],unsave:['Remove','Unsave','削除する'],comment:['Comment','コメント'],
 // the fully loaded post page says "Share", the SPA post dialog "Share Post" (R42); ja: シェアする / 投稿をシェア
 share:['Share','Share Post','シェアする','投稿をシェア'],more:['More options','その他のオプション'],search:['Search','検索'],
 pinned:['Pinned','pinned','固定済み','固定された投稿','ピン留め']/* ja unverified */,
} as const;
/** CSS for any of these svg labels (exact attribute match). */
export const svgLabels=(names:readonly string[])=>names.map(n=>`svg[aria-label="${n}"]`).join(', ');
export const SIMILAR_BUTTON=/^(?:Similar accounts|同じようなアカウント)$/i;
/** The expanded similar list starts with its title + "See all" (textContent joins them without a space). */
export const SUGGESTED_TITLE_SRC='^\\s*(?:Suggested for you|おすすめ\\s*すべて見る)';
export const NEXT_LABEL=/^(?:Next|下一个|次へ)$/i;
export const NOT_INTERESTED=/^(?:Not interested|興味なし)$/i/* ja unverified */;
export const CLEAR_ALL=/^(?:Clear all|すべてクリア)$/i/* ja unverified */;
export const PRIVATE_TEXT_SRC='this account is private|このアカウントは非公開です'/* ja unverified */;
