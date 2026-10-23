# R26：手工交接的 2FA 已通过，身份核验接口返回 429

2026-10-19 06:55 UTC，真实腾讯云 Windows 比特 7.1.5，用户明确指定库存 seh*** 并确认已手工到达验证器页面。未重新提交密码，新建账号只做审计交接：今日 logins=1 来自人工密码提交，自动密码提交=0；totp_submits 从 0 增为 1。运行生产 SessionRunner.resumeTotp + continueFromTotpPage。

## 已观察到

- 现有序号 12，SOCKS5 140.174.108.96:1337，出口核验通过。
- `/accounts/login/two_step_verification`，唯一空的 nameless text input + Continue，确认为验证器页面。
- R25 正常输入并仅按下一次 Continue，事件 submitting_totp 06:55:13 UTC。
- 跳到 `/accounts/onetap`：Save your login info? / Save info / Not now。这是已过 2FA 的证据，不是邮箱/手机额外验证。
- 随后 06:55:24Z，stage=totp_resume，GET fetch，route=api_v1/users，HTTP 429。SessionRunner 触发 rate_limited，按规则停止。
- 同时页面若干 GraphQL POST 返回 200；不能因此忽略真实用户接口 429。
- 尚未通过 verifyOwnIdentity；ever_logged_in=false；没有采集和推荐。

## 请检查和修复（先审查再实现）

1. 确认 429 是否来自 verifyOwnIdentity 的 web_profile_info 额外请求，并评估登录刚结束的 onetap 阶段是否应先完成已知对话框再做身份核验。不要把真实用户接口 429 降级成框架请求。
2. 如果已有浏览器响应或页面 hydration 能提供当前账号的强身份信息，考虑复用它，严格对比目标 username + ds_user_id；不得只凭 cookies 存在或跳转就认定身份，也不得在收到真实限制后发起 fallback 请求。
3. 用户手工到达 2FA 的显式交接现在是一次性审计脚本；检查是否需生产化明确人工交接接口，不能伪造自动密码提交，也不能重输密码。
4. 2FA 成功但身份核验限流时，检查是否能安全保留浏览器现有会话、明确显示“2FA通过，身份待核验”，同时仍保留限制记录和停止动作。不能在身份未确认时把 session 作为已核验账号备份或进入采集。
5. 增加真实 DOM/流程测试证明顺序、计数及 stop-on-429；不重置今日 logins / totp_submits / restricted，不修改冷却以强行重测该账号，不自动重放验证码。

只查看脱敏证据 `.local-review/last-job-error.json`、`.local-review/last-session-surface.json`、`.local-review/last-auth-responses.json` 和本文件；不要读取/附带 accounts.txt、.env、.data 或主库备份，不要发送凭据。无需服务器真实请求。完成后写 docs/claude-fix-results-2026-10-18.md，报告测试与构建结果，然后冻结代码等待独立复测。
