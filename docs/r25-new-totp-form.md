# R25：真实登录已到 2FA，新版表单未识别

2026-10-19，腾讯云 Windows、比特窗口序号10、用户新代理140。数码测试任务 `77c48ea5-4bdf-43fd-bf03-9b814650dc48`，login job `4922c0e8-ce9e-4268-9ce2-293f8c6a1b12`。库存 pha*** 单次密码提交后，真实页面已显示验证器应用 2FA，未提交任何验证码；现代码误报 login_unconfirmed，账号被冷却。不得判为密码/IP错误。

## 脱敏页面证据

`.local-review/r25-new-totp-evidence/last-session-surface.json` 及截图。页面文字：

> Go to your authentication app
> Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).
> Code
> Trust this device and skip this step from now on
> Continue
> Try another way

控件：form 内唯一空的 input[type=text]，name=null、ariaLabel=null、autocomplete=off；另有 input[type=submit]。表单外 role=button 的 DIV 文本 Continue 和 Try another way。旧代码仅识别 input[name=verificationCode] 和 Confirm/Submit，因此没有进入 TOTP。

## 要求

兼容这个验证器应用表单，严格限定已确认的 2FA 页面与唯一验证码控件、唯一可见 Continue 按钮；不能泛化成任意文本框或任意 Continue。保留旧版表单、SMS 默认页切换验证器逻辑、焦点和输入相等检查、新鲜 TOTP、至多一次实际验证码提交、所有限制保护。额外邮箱或手机验证仍停止并换账号。

增加可从当前已确认 2FA 页面继续的路径，不要为适配重输账号密码。若会话已丢失，准确返回需要恢复登录上下文，不能清空每日密码提交计数或自动重提。

本轮完整126项已独立通过，新问题只有真实页面暴露。新增接近实际 DOM 的 Chrome 回归，并验证新版/旧版、非 2FA 普通 Code 页面、重复或非空输入、Continue 歧义、额外验证。修复后跑完整检查与构建，写入 Claude 修复结果 R25。不要访问主库、凭据或实机；Codex 在所有真实进程结束后复测。
