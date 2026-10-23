# R27 用户取消 429 强制隔天冷却，并要求再次实测

用户最新明确授权：取消这个保护策略再次测试。所指为“一次业务 429 就全账号锁到次日”的本系统规则。取消该强制次日时间锁，允许明确人工解除后立即重试；真实 429 仍停止当前会话，不能忽略HTTP限制或循环重试。

请做最小实现，不扩展 UI/配置系统：

1. SessionRunner.restrict 的 rate_limited 分支：保留限制证据和 restricted 记录，但不再生成 next-day cooldown_until。可以仍以 cooling + cooldown_until=null 表示人工暂停，调度器不得自动解除或重试。其他 challenge/action_blocked/please_wait 等规则不变。
2. AccountsService 的已有 clear_cooldown 操作：仅当 rate_limited 且当天 restriction=rate_limited，明确人工解除时清除该日活动限制、恢复合适状态；logins/login_attempts/totp_submits 不得减少。原始限制证据保留在 run_events，并增加此次人工解除的审计（活跃相关 run）。非429限制不得通过这个动作清除。
3. coolingMessage 对 rate_limited + cooldown_until=null 明确说明“本次接口限流已暂停，可人工解除后重试”，不显示假日期、不说必须次日。
4. 审查现有登录会话路径：SessionRunner.run 的 open_home -> dismissKnownDialogs -> identity 是否也会遇全页 onetap。如是，与首次/2FA成功后的路径一致，先用 R26 dismissSaveLoginInfo；若提示未解决，不发身份请求。不要只修 finishLogin 而漏掉现有会话复用路径。
5. 聚焦测试覆盖：429不再产生次日时间；明确人工解除仅429有效且计数不变/证据仍在；调度不自动重复；其他限制保护不变；现有已登录cookie路径也先处理onetap。测试用隔离DB，不读真实.data。

请完成聚焦测试、类型检查和构建，报告真实测试数，不要反复随机压力循环。通过后记录R27并冻结源码/dist。我将独立复测并对用户指定现有窗口做一次真实测试。不要读取 accounts.txt/.env/.data/备份，不访问服务器，不接触任何凭据。
